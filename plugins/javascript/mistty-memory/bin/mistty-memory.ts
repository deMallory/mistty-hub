#!/usr/bin/env node
/**
 * Add, list and forget Mistty memory records. Node builtins only. The
 * TypeScript twin of plugins/python/mistty-memory/bin/mistty-memory.py.
 *
 *     node bin/mistty-memory.ts [--cwd <folder>] add --type rule --subject no-full-suite \
 *         --statement "Run only the targeted tests." [--why ...] [--how ...] [--scope repo|global] \
 *         [--check-reply REGEX | --check-tool REGEX | --check-path GLOB]
 *     node bin/mistty-memory.ts [--cwd <folder>] list [--all] [--json]
 *     node bin/mistty-memory.ts [--cwd <folder>] forget <key-or-hash>
 *     node bin/mistty-memory.ts [--cwd <folder>] import <index.md> [--type rule] [--scope repo|global] [--apply]
 *     node bin/mistty-memory.ts [--cwd <folder>] candidates
 *     node bin/mistty-memory.ts [--cwd <folder>] accept <id> [--type rule]
 *     node bin/mistty-memory.ts [--cwd <folder>] report [--json]
 *     node bin/mistty-memory.ts [--cwd <folder>] eval [--capture-labels FILE] \
 *         [--duplicate-labels FILE] [--rule-labels FILE] [--dedup-labels FILE] \
 *         [--prose-labels FILE] [--json]
 *     node bin/mistty-memory.ts [--cwd <folder>] curate [--json]
 *
 * The repo is the one holding the working directory, or --cwd. A forgotten
 * record is closed with no successor, and the same key or statement is refused
 * on a later add. Import reads one record per top-level `- ` line of a markdown
 * index and only prints what it would do until --apply is given. Candidates
 * lists what the capture hook logged and accept never wrote; accept sends one
 * legacy candidate through the add path, so the dedup ladder still decides.
 * Report shows store counts plus capture, recall and rule-denial measures.
 * Eval computes duplicate rate, capture precision/recall, dedup and prose judge
 * agreement and rule adherence from label JSONL files (formats in lib/measures.ts). A rule that carries a
 * check is enforced, not just recalled: the rule-check hooks deny a matching
 * tool call or send the matching reply back.
 */

import fs from 'node:fs';
import { pyJson } from '../_shared/py-json.ts';
import { CLOSED, CONTESTED, RESIGHTING, SCOPES } from '../constants/record.ts';
import { findCandidate, markAccepted, proposed } from '../lib/capture.ts';
import { curatorRun, formatCurator } from '../lib/curator.ts';
import { buildReport, evaluate, formatEval, formatReport, reportJson } from '../lib/measures.ts';
import {
  RecordError,
  Store,
  indexLines,
  makeRecord,
  memoryRoot,
  preview,
  subjectFor,
} from '../lib/memory-store.ts';
import type { MemoryRecord } from '../types/record.ts';

/** The usage line, the way argparse prints it. */
const USAGE = 'usage: mistty-memory [-h] [--cwd CWD] {add,list,forget,import,candidates,accept,report,eval,curate} ...';

/** The column widths of the list rows, the way the f-string pads them. */
const STATUS_WIDTH = 10;
const COUNT_WIDTH = 3;

/** Orders verdicts by name, the way sorted(counts.items()) does. */
const byVerdict = (a: [string, number], b: [string, number]): number => {
  if (a[0] < b[0]) {
    return -1;
  }

  if (a[0] > b[0]) {
    return 1;
  }

  return 0;
};

/** One parsed command line: the cwd and the command with its flags. */
interface Args {
  cwd: string;
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

/** Parses argv the way the Python twin's argparse does: --cwd first, then the verb. */
const parseArgs = (argv: string[]): Args | null => {
  const rest = [ ...argv ];
  let cwd = process.cwd();

  if ('--cwd' === rest[0]) {
    const value = rest[1];

    if (undefined === value) {
      return null;
    }

    cwd = value;
    rest.splice(0, 2);
  }

  const command = rest.shift();

  if (undefined === command) {
    return null;
  }

  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let index = 0;

  while (index < rest.length) {
    const word = rest[index] ?? '';

    if (word.startsWith('--')) {
      const name = word.slice(2);

      if ('all' === name || 'json' === name || 'apply' === name || 'h' === name) {
        flags[name] = true;
        index += 1;
      } else {
        const value = rest[index + 1];

        if (undefined === value || value.startsWith('--')) {
          return null;
        }

        flags[name] = value;
        index += 2;
      }
    } else {
      positional.push(word);
      index += 1;
    }
  }

  return { cwd, command, positional, flags };
};

/** The store of one scope under the memory root. */
const storeFor = (scope: string, cwd: string, root: string): Store => Store.forScope(scope, cwd, root);

/** Admit through the ladder, print the one-line answer, return the code and verdict. */
const admitRecord = (scope: string, cwd: string, root: string, record: MemoryRecord): [number, string] => {
  const [ verdict, match ] = storeFor(scope, cwd, root).admit(record);

  if (CLOSED === verdict) {
    process.stdout.write(`refused: ${match ? match.key : record.key} was forgotten\n`);

    return [ 1, verdict ];
  }

  if (RESIGHTING === verdict && match) {
    process.stdout.write(`seen again: ${match.key} (${match.seen_count ?? 1} times)\n`);
  } else if (CONTESTED === verdict && match) {
    process.stdout.write(`contested: ${record.key} reads close to ${match.key}; both kept, neither recalled as one\n`);
  } else {
    process.stdout.write(`stored: ${record.key} ${record.content_hash}\n`);
  }

  return [ 0, verdict ];
};

/** The add check flags: the CLI flag name and the check kind it builds. */
const CHECK_FLAGS: [string, string][] = [
  [ 'check-reply', 'reply_regex' ],
  [ 'check-tool', 'tool_pattern' ],
  [ 'check-path', 'path_glob' ],
];

/** The one check flag given, as a check object, or null. */
const checkFromArgs = (args: Args): { kind: string; value: string } | null => {
  for (const [ flag, kind ] of CHECK_FLAGS) {
    const value = args.flags[flag];

    if ('string' === typeof value && '' !== value) {
      return { kind, value };
    }
  }

  return null;
};

/** How many check flags the add command carries; the Python twin's group is mutually exclusive. */
const checkFlagCount = (args: Args): number =>
  CHECK_FLAGS.filter(([ flag ]) => undefined !== args.flags[flag]).length;

/** add: store one record through the ladder. */
const runAdd = (args: Args, root: string): number => {
  const check = checkFromArgs(args);
  const type = String(args.flags.type ?? '');

  if (null !== check && 'rule' !== type) {
    process.stderr.write('refused: a check only rides on --type rule\n');

    return 2;
  }

  let record: MemoryRecord;

  try {
    record = makeRecord({
      type_: type,
      scope: String(args.flags.scope ?? 'repo'),
      subject: String(args.flags.subject ?? ''),
      statement: String(args.flags.statement ?? ''),
      why: String(args.flags.why ?? ''),
      how_to_apply: String(args.flags.how ?? ''),
      check,
    });
  } catch (error) {
    if (error instanceof RecordError) {
      process.stderr.write(`refused: ${error.message}\n`);

      return 2;
    }

    throw error;
  }

  const scope = String(args.flags.scope ?? 'repo');
  const [ code ] = admitRecord(scope, args.cwd, root, record);

  return code;
};

/** candidates: list what the capture hook logged and accept never wrote. */
const runCandidates = (args: Args, root: string): number => {
  const entries = proposed(args.cwd, root);

  for (const entry of entries) {
    process.stdout.write(`${entry.id}  score ${entry.score ?? 0}  ${entry.subject ?? ''}\n`);
    process.stdout.write(`    ${entry.statement ?? ''}\n`);
  }

  if (0 === entries.length) {
    process.stdout.write('no proposed candidates\n');
  }

  return 0;
};

/** accept: send one proposed candidate through the add path. */
const runAccept = (args: Args, root: string): number => {
  const ref = args.positional[0] ?? '';
  const entry = findCandidate(args.cwd, root, ref);

  if (null === entry) {
    process.stdout.write(`no proposed candidate ${ref}\n`);

    return 1;
  }

  let record: MemoryRecord;

  try {
    record = makeRecord({
      type_: String(args.flags.type ?? 'rule'),
      scope: 'repo',
      subject: String(entry.subject),
      statement: String(entry.statement),
      origin: 'capture',
    });
  } catch (error) {
    if (error instanceof RecordError) {
      process.stderr.write(`refused: ${error.message}\n`);

      return 2;
    }

    throw error;
  }

  const [ code, verdict ] = admitRecord('repo', args.cwd, root, record);

  if (0 === code) {
    markAccepted(args.cwd, root, String(entry.id), verdict);
  }

  return code;
};

/** list: show live records, or every record with --all. */
const runList = (args: Args, root: string): number => {
  const records: MemoryRecord[] = [];

  for (const scope of SCOPES) {
    const store = storeFor(scope, args.cwd, root);

    records.push(...(args.flags.all ? store.records() : store.live()));
  }

  if (args.flags.json) {
    for (const record of records) {
      process.stdout.write(`${pyJson(record)}\n`);
    }

    return 0;
  }

  for (const record of records) {
    const count = String(record.seen_count ?? 1).padEnd(COUNT_WIDTH);

    process.stdout.write(`${record.content_hash}  ${record.status.padEnd(STATUS_WIDTH)} x${count} ${record.key}\n`);
    process.stdout.write(`    ${record.statement}\n`);

    const check = record.check;

    if ('object' === typeof check && null !== check && !Array.isArray(check)) {
      const pair = check as Record<string, unknown>;

      process.stdout.write(`    check: ${String(pair.kind)} ${String(pair.value)}\n`);
    }
  }

  if (0 === records.length) {
    process.stdout.write('no records\n');
  }

  return 0;
};

/** forget: close a record by key or hash. */
const runForget = (args: Args, root: string): number => {
  const ref = args.positional[0] ?? '';
  const closed: MemoryRecord[] = [];

  for (const scope of SCOPES) {
    closed.push(...storeFor(scope, args.cwd, root).forget(ref));
  }

  if (0 === closed.length) {
    process.stdout.write(`no live record has key or hash ${ref}\n`);

    return 1;
  }

  for (const record of closed) {
    process.stdout.write(`forgotten: ${record.key} ${record.content_hash}\n`);
  }

  return 0;
};

/** import: one record per `- ` line of a markdown index, a dry run until --apply. */
const runImport = (args: Args, root: string): number => {
  const file = args.positional[0] ?? '';
  let text: string;

  try {
    text = fs.readFileSync(file, { encoding: 'utf8', flag: 'r' });
  } catch (error) {
    process.stderr.write(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}\n`);

    return 2;
  }

  const type = String(args.flags.type ?? 'rule');
  const scope = String(args.flags.scope ?? 'repo');
  let candidates: MemoryRecord[];

  try {
    candidates = indexLines(text).map(statement =>
      makeRecord({ type_: type, scope, subject: subjectFor(statement), statement, origin: 'import' }));
  } catch (error) {
    if (error instanceof RecordError) {
      process.stderr.write(`refused: ${error.message}\n`);

      return 2;
    }

    throw error;
  }

  const store = storeFor(scope, args.cwd, root);
  const rows: [string, MemoryRecord, MemoryRecord | null][] = args.flags.apply
    ? candidates.map(candidate => {
      const [ verdict, match ] = store.admit(candidate);

      return [ verdict, candidate, match ];
    })
    : preview(candidates, store.records());

  const counts: Record<string, number> = {};

  for (const [ verdict, candidate, match ] of rows) {
    counts[verdict] = (counts[verdict] ?? 0) + 1;
    const against = match && 'new' !== verdict ? ` (matches ${match.key})` : '';

    process.stdout.write(`${verdict.padEnd(STATUS_WIDTH)} ${candidate.key}${against}\n`);
  }

  const summary = Object.entries(counts).sort(byVerdict)
    .map(([ verdict, n ]) => `${n} ${verdict}`).join(', ') || 'no `- ` lines';

  process.stdout.write(`${args.flags.apply ? 'imported' : 'dry run, nothing written'}: ${summary}\n`);

  return 0;
};

/** The first string flag present under any of its aliases. */
const flagString = (args: Args, names: string[]): string | null => {
  for (const name of names) {
    const value = args.flags[name];

    if ('string' === typeof value && '' !== value) {
      return value;
    }
  }

  return null;
};

/** report: store counts and capture, recall and rule-denial measures. */
const runReport = (args: Args, root: string): number => {
  const report = buildReport(args.cwd, root);

  if (args.flags.json) {
    process.stdout.write(`${reportJson(report)}\n`);
  } else {
    process.stdout.write(formatReport(report));
  }

  return 0;
};

/** eval: duplicate rate, capture precision/recall and rule adherence from labels. */
const runEval = (args: Args, root: string): number => {
  const captureLabels = flagString(args, [ 'capture-labels', 'captures', 'capture' ]);
  const duplicateLabels = flagString(args, [ 'duplicate-labels', 'duplicates', 'duplicate' ]);
  const ruleLabels = flagString(args, [ 'rule-labels', 'rules', 'rule' ]);
  const dedupLabels = flagString(args, [ 'dedup-labels', 'dedup', 'residue-labels' ]);
  const proseLabels = flagString(args, [ 'prose-labels', 'prose' ]);
  let result: ReturnType<typeof evaluate>;

  try {
    result = evaluate(args.cwd, root, {
      capture: captureLabels,
      duplicates: duplicateLabels,
      rules: ruleLabels,
      dedup: dedupLabels,
      prose: proseLabels,
    });
  } catch (error) {
    process.stderr.write(`refused: ${error instanceof Error ? error.message : String(error)}\n`);

    return 2;
  }

  if (args.flags.json) {
    process.stdout.write(`${reportJson(result)}\n`);
  } else {
    process.stdout.write(formatEval(result));
  }

  return 0;
};

/** curate: run one curator pass from config. */
const runCurate = async (args: Args, root: string): Promise<number> => {
  const result = await curatorRun(args.cwd, { root });

  if (args.flags.json) {
    process.stdout.write(`${reportJson(result)}\n`);
  } else {
    process.stdout.write(formatCurator(result));
  }

  return 0;
};

/** Whether the add command misses a required flag or carries two check flags. */
const addIncomplete = (args: Args): boolean =>
  undefined === args.flags.type || undefined === args.flags.subject || undefined === args.flags.statement || 1 < checkFlagCount(args);

/** One run of the CLI; the exit code goes to process.exitCode, never process.exit(). */
const main = async (argv: string[]): Promise<number> => {
  const args = parseArgs(argv);

  if (null === args) {
    process.stderr.write(`${USAGE}\n`);

    return 2;
  }

  if ('add' === args.command && addIncomplete(args)) {
    process.stderr.write(`${USAGE}\n`);

    return 2;
  }

  if ('forget' === args.command && 0 === args.positional.length) {
    process.stderr.write(`${USAGE}\n`);

    return 2;
  }

  if ('import' === args.command && 0 === args.positional.length) {
    process.stderr.write(`${USAGE}\n`);

    return 2;
  }

  if ('accept' === args.command && 0 === args.positional.length) {
    process.stderr.write(`${USAGE}\n`);

    return 2;
  }

  const root = memoryRoot(process.env.VIBE_HOME);

  switch (args.command) {
  case 'add':
    return runAdd(args, root);
  case 'list':
    return runList(args, root);
  case 'import':
    return runImport(args, root);
  case 'candidates':
    return runCandidates(args, root);
  case 'accept':
    return runAccept(args, root);
  case 'report':
    return runReport(args, root);
  case 'eval':
    return runEval(args, root);
  case 'curate':
    return runCurate(args, root);
  case 'forget':
    return runForget(args, root);
  default:
    process.stderr.write(`${USAGE}\n`);

    return 2;
  }
};

main(process.argv.slice(2)).then(
  code => {
    process.exitCode = code;
  },
  error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
