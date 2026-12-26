/**
 * Measures, report and eval for the mistty-memory soak. Node builtins only.
 * The TypeScript twin of plugins/python/mistty-memory/lib/measures.py.
 *
 * measures.jsonl lives under the memory root, one JSON object per line,
 * append-only, 0600 and written under the memory-root directory lock. No prompt
 * text or secrets are logged: only dates, repo hashes, session ids, counts and
 * verdict/action tallies.
 *
 * Events:
 *   capture      {"event":"capture","date":"YYYY-MM-DD","repo":"<hash>",
 *                 "session_id":"s1","count":2,"auto_write":true,
 *                 "verdicts":{"new":1,"resighting":1},
 *                 "actions":{"stored":1,"resighted":1}}
 *   recall       {"event":"recall","date":"...","repo":"...","session_id":"...",
 *                 "count":3}
 *   rule_denial  {"event":"rule_denial","date":"...","repo":"...",
 *                 "session_id":"...","count":1,"rules":["rule/repo/subject"]}
 *   model_call   {"event":"model_call","date":"...","repo":"...",
 *                 "session_id":"...","task":"triage","model":"mistral-5-nano",
 *                 "prompt_version":"v1","status":"ok","latency_ms":40,
 *                 "prompt_tokens":12,"completion_tokens":7,
 *                 "cost_eur":0.000003,"cache_hit":false,"attempts":1}
 *                 An error row carries status "error" plus "error":"<code>"
 *                 and keeps the token counts and cost at 0. No prompt text,
 *                 messages, schema, response content or API key is logged.
 *   curator      {"event":"curator","date":"...","repo":"...",
 *                 "session_id":"curator","mode":"shadow|active",
 *                 "status":"ok|error","model":"ministral-8b-latest",
 *                 "prompt_version":"curator-v1","model_called":true,
 *                 "cost_eur":0.000006,"latency_ms":12,
 *                 "deterministic":{"merge":1,"expire":0},
 *                 "model_proposals":{"merge":1,"supersede":0,"expire":0,"keep":0},
 *                 "applied":{"merge":0,"supersede":0,"expire":0},
 *                 "unresolved_contested":0}
 *                 One row per curator pass; no statement text.
 *
 * Label JSONL files for `eval` (blank and corrupt lines are skipped):
 *   capture labels    {"id":"<candidate id>","keep":true}
 *                     or {"statement":"...","keep":false}
 *                     Aliases for keep: capture, worthy, expected, positive, label.
 *                     Predicted positive means a candidates.jsonl entry with that
 *                     id, or with the same redacted normalised statement.
 *   duplicate labels  {"id":"...","duplicate":true}
 *                     duplicate_rate = duplicate rows / labelled rows. Without this
 *                     file, duplicate_rate is the share of logged candidates whose
 *                     verdict is resighting, contested or closed.
 *   rule labels       {"rule":"rule/repo/subject","adhered":true}
 *                     Aliases for adhered: followed, complied, ok, pass, label.
 *                     rule_adherence = adhered rows / labelled rows.
 *   prose labels      {"rule_key":"rule/repo/subject","turn_id":"t1",
 *                     "violated":true,"how_to_apply":"..."}
 *                     rule_key aliases: rule, key. Matches shadow_prose entries
 *                     by rule key and turn id; false_blocks count violated=true
 *                     where confirmed violated=false; retries count predicted
 *                     violated=true.
 *
 * Eval JSON has duplicate_rate, capture_precision, capture_recall,
 * shadow_capture_precision, shadow_capture_recall, dedup_judge_agreement,
 * prose_judge_agreement and rule_adherence (null when a denominator is zero)
 * plus the raw counts. Shadow capture scores the Stage 3A shadow log against
 * the same capture labels; dedup judge agreement scores Stage 3B shadow_dedup
 * entries against residue labels; prose judge agreement scores Stage 3C
 * shadow_prose entries against prose labels.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pyJson, pyJsonIndent } from '../_shared/py-json.ts';
import { CLOSED, CONTESTED, CURRENT, RESIGHTING, SUPERSEDED } from '../constants/record.ts';
import { readLog, redact } from './capture.ts';
import { Store, repoHash, today, withDirectoryLock } from './memory-store.ts';
import { readShadow } from './shadow.ts';
import { normalize } from '../utils/text.ts';

/** The measures log name under the memory root. */
export const MEASURES_FILE = 'measures.jsonl';

const RATE_SCALE = 10000;
const FILE_MODE = 0o600;
const HALF = 0.5;
const DECIMALS = 4;
const RESIDUE_EVENT = 'shadow_dedup';
const RESIDUE_VERDICTS = new Set([ 'same', 'different', 'contradicts', 'unsure' ]);
const PROSE_EVENT = 'shadow_prose';
const PROSE_BOOL_KEYS = [ 'violated' ] as const;
const CAPTURE_BOOL_KEYS = [ 'keep', 'capture', 'worthy', 'expected', 'positive', 'label' ] as const;
const RULE_BOOL_KEYS = [ 'adhered', 'followed', 'complied', 'ok', 'pass', 'label' ] as const;
const TRUE_WORDS = new Set([ 'true', 'yes', '1', 'keep', 'positive', 'good', 'adhered', 'followed', 'pass' ]);
const FALSE_WORDS = new Set([ 'false', 'no', '0', 'drop', 'negative', 'bad', 'violated', 'failed', 'fail' ]);
const DUPLICATE_VERDICTS = new Set<string>([ RESIGHTING, CONTESTED, CLOSED ]);
const DUPLICATE_ACTIONS = new Set<string>([ 'resighted', 'contested', 'closed' ]);

/** One parsed JSON object row. */
type Row = Record<string, unknown>;

/** One store count row. */
interface StoreCounts {
  total: number;
  current: number;
  contested: number;
  superseded: number;
  live: number;
}

/** True when the value is a plain JSON object. */
const isRecord = (value: unknown): value is Row => 'object' === typeof value && null !== value && !Array.isArray(value);

/** True when the value is a real integer, not a boolean. */
const isCount = (value: unknown): value is number => 'number' === typeof value && Number.isInteger(value);

/** The measures log path under a memory root. */
export const measuresPath = (root: string): string => path.join(root, MEASURES_FILE);

/** Append one event line under the memory-root lock, keeping the file 0600. */
export const appendMeasure = (row: Row, root: string): void => {
  const file = measuresPath(root);

  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  withDirectoryLock(path.dirname(file), () => {
    fs.appendFileSync(file, `${pyJson(row)}\n`, { encoding: 'utf8', mode: FILE_MODE });
    fs.chmodSync(file, FILE_MODE);
  });
};

/** Every parseable event line; a corrupt line is skipped. */
export const readMeasures = (root: string): Row[] => {
  let text: string;

  try {
    text = fs.readFileSync(measuresPath(root), 'utf8');
  } catch {
    return [];
  }

  const out: Row[] = [];

  for (const line of text.split('\n')) {
    if ('' === line.trim()) {
      continue;
    }

    try {
      const row: unknown = JSON.parse(line);

      if (isRecord(row)) {
        out.push(row);
      }
    } catch {
      // A corrupt line never breaks a read.
    }
  }

  return out;
};

/** A session id as a string, or the empty string. */
const sessionText = (value: unknown): string => 'string' === typeof value ? value : '';

/** Counts of one string field across candidate entries, sorted by name. */
const tally = (entries: Row[], key: string): Row => {
  const counts = new Map<string, number>();

  for (const entry of entries) {
    const value = entry[key];

    if ('string' === typeof value && '' !== value) {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }

  const out: Row = {};

  for (const name of [ ...counts.keys() ].sort()) {
    out[name] = counts.get(name) ?? 0;
  }

  return out;
};

/** Log one capture event: counts of candidate verdicts and actions only. */
export const recordCapture = (
  cwd: string,
  sessionId: unknown,
  entries: Row[],
  autoWrite: boolean,
  root: string,
  at?: string,
): void => {
  appendMeasure({
    event: 'capture',
    date: at ?? today(),
    repo: repoHash(cwd),
    session_id: sessionText(sessionId),
    count: entries.length,
    auto_write: autoWrite,
    verdicts: tally(entries, 'verdict'),
    actions: tally(entries, 'action'),
  }, root);
};

/** Log one recall block: how many records it added, never their text. */
export const recordRecall = (
  cwd: string,
  sessionId: unknown,
  count: number,
  root: string,
  at?: string,
): void => {
  appendMeasure({
    event: 'recall',
    date: at ?? today(),
    repo: repoHash(cwd),
    session_id: sessionText(sessionId),
    count: Math.max(0, Math.trunc(count)),
  }, root);
};

/** Log one rule denial: count and rule subjects, never the prompt or reply. */
export const recordRuleDenial = (
  cwd: string,
  sessionId: unknown,
  rules: string[] | number,
  root: string,
  at?: string,
): void => {
  const subjects = 'number' === typeof rules ? [] : [ ...rules ].map(String).sort();
  const count = 'number' === typeof rules ? Math.max(0, Math.trunc(rules)) : subjects.length;

  appendMeasure({
    event: 'rule_denial',
    date: at ?? today(),
    repo: repoHash(cwd),
    session_id: sessionText(sessionId),
    count,
    rules: subjects,
  }, root);
};

/** The details of one model call, camelCase on the way in, snake_case in the row. */
export interface ModelCallDetails {
  task: string;
  model: string;
  promptVersion: string;
  status: string;
  latencyMs: number;
  promptTokens?: number;
  completionTokens?: number;
  costEur?: number;
  cacheHit?: boolean;
  attempts?: number;
  error?: string;
  at?: string;
}

/** A non-negative int from an unknown value, else 0. */
const nonNegInt = (value: unknown): number =>
  'number' === typeof value && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;

/** Log one model call: status, tokens, cost and attempts, never prompt text. */
export const recordModelCall = (
  cwd: string,
  sessionId: unknown,
  root: string,
  details: ModelCallDetails,
): void => {
  const row: Row = {
    event: 'model_call',
    date: details.at || today(),
    repo: repoHash(cwd),
    session_id: sessionText(sessionId),
    task: details.task,
    model: details.model,
    prompt_version: details.promptVersion,
    status: details.status,
    latency_ms: nonNegInt(details.latencyMs),
    prompt_tokens: nonNegInt(details.promptTokens),
    completion_tokens: nonNegInt(details.completionTokens),
    cost_eur: 'number' === typeof details.costEur && Number.isFinite(details.costEur) ? details.costEur : 0,
    cache_hit: true === details.cacheHit,
    attempts: nonNegInt(details.attempts),
  };

  if ('error' === details.status && 'string' === typeof details.error && '' !== details.error) {
    row.error = details.error;
  }

  appendMeasure(row, root);
};

/** The store of one scope under the memory root. */
const storeFor = (scope: string, cwd: string, root: string): Store => Store.forScope(scope, cwd, root);

/** Counts by status for one store's folded records. */
const storeCounts = (records: Row[]): StoreCounts => {
  const counts: StoreCounts = { total: records.length, current: 0, contested: 0, superseded: 0, live: 0 };

  for (const record of records) {
    const status = record.status;

    if (CURRENT === status) {
      counts.current += 1;
    } else if (CONTESTED === status) {
      counts.contested += 1;
    } else if (SUPERSEDED === status) {
      counts.superseded += 1;
    }

    if (SUPERSEDED !== status) {
      counts.live += 1;
    }
  }

  return counts;
};

/** Adds one store count row into another. */
const addCounts = (target: StoreCounts, source: StoreCounts): void => {
  target.total += source.total;
  target.current += source.current;
  target.contested += source.contested;
  target.superseded += source.superseded;
  target.live += source.live;
};

/** Adds one measure tally object into a mutable map. */
const mergeTally = (target: Map<string, number>, source: unknown): void => {
  if (!isRecord(source)) {
    return;
  }

  for (const [ key, value ] of Object.entries(source)) {
    if (isCount(value)) {
      target.set(key, (target.get(key) ?? 0) + value);
    }
  }
};

/** A sorted plain object from a tally map. */
const sortedTally = (map: Map<string, number>): Row => {
  const out: Row = {};

  for (const key of [ ...map.keys() ].sort()) {
    out[key] = map.get(key) ?? 0;
  }

  return out;
};

/** Store counts plus capture, recall and rule-denial tallies from measures. */
export const buildReport = (cwd: string, root: string): Row => {
  const repoCounts = storeCounts(storeFor('repo', cwd, root).records() as unknown as Row[]);
  const globalCounts = storeCounts(storeFor('global', cwd, root).records() as unknown as Row[]);
  const totalCounts: StoreCounts = { total: 0, current: 0, contested: 0, superseded: 0, live: 0 };

  addCounts(totalCounts, repoCounts);
  addCounts(totalCounts, globalCounts);
  let captureEvents = 0;
  let captureCandidates = 0;
  const actions = new Map<string, number>();
  const verdicts = new Map<string, number>();
  let recallEvents = 0;
  let recallRecords = 0;
  let denialEvents = 0;
  let denialCount = 0;

  for (const row of readMeasures(root)) {
    const event = row.event;

    if ('capture' === event) {
      captureEvents += 1;

      if (isCount(row.count)) {
        captureCandidates += row.count;
      }

      mergeTally(actions, row.actions);
      mergeTally(verdicts, row.verdicts);
    } else if ('recall' === event) {
      recallEvents += 1;

      if (isCount(row.count)) {
        recallRecords += row.count;
      }
    } else if ('rule_denial' === event) {
      denialEvents += 1;

      if (isCount(row.count)) {
        denialCount += row.count;
      } else if (Array.isArray(row.rules)) {
        denialCount += row.rules.length;
      }
    }
  }

  return {
    store: { repo: { ...repoCounts }, global: { ...globalCounts }, total: { ...totalCounts } },
    capture: {
      events: captureEvents,
      candidates: captureCandidates,
      actions: sortedTally(actions),
      verdicts: sortedTally(verdicts),
    },
    recalls: { events: recallEvents, records: recallRecords },
    rule_denials: { events: denialEvents, count: denialCount },
  };
};

/** A tally object as "key n, key n" or "none". */
const tallyText = (source: unknown): string => {
  if (!isRecord(source)) {
    return 'none';
  }

  const keys = Object.keys(source).sort();

  return 0 === keys.length ? 'none' : keys.map(key => `${key} ${String(source[key])}`).join(', ');
};

/** Human report text, identical to the Python twin. */
export const formatReport = (report: Row): string => {
  const store = report.store as Record<string, StoreCounts>;
  const capture = report.capture as Row;
  const recalls = report.recalls as Record<string, number>;
  const denials = report.rule_denials as Record<string, number>;
  const lines = [ 'store counts:' ];

  for (const name of [ 'repo', 'global', 'total' ]) {
    const counts = store[name] as StoreCounts;
    const label = 'total' === name ? 'all' : name;

    lines.push(
      `  ${label}: total ${counts.total}, live ${counts.live}, current ${counts.current}, `
      + `contested ${counts.contested}, superseded ${counts.superseded}`,
    );
  }

  lines.push(
    'capture:',
    `  events ${String(capture.events)}, candidates ${String(capture.candidates)}`,
    `  actions: ${tallyText(capture.actions)}`,
    `  verdicts: ${tallyText(capture.verdicts)}`,
    'recalls:',
    `  events ${String(recalls.events)}, records ${String(recalls.records)}`,
    'rule denials:',
    `  events ${String(denials.events)}, count ${String(denials.count)}`,
  );

  return `${lines.join('\n')}\n`;
};

/** Every parseable JSON object line of a label file; missing file throws ValueError. */
const readJsonl = (file: string): Row[] => {
  let text: string;

  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    throw new Error(`cannot read ${file}: ${message}`);
  }

  const rows: Row[] = [];

  for (const line of text.split('\n')) {
    if ('' === line.trim()) {
      continue;
    }

    try {
      const row: unknown = JSON.parse(line);

      if (isRecord(row)) {
        rows.push(row);
      }
    } catch {
      // A corrupt line never breaks a label read.
    }
  }

  return rows;
};

/** Reads the boolean label from the first matching key, or null. */
const labelBool = (row: Row, keys: readonly string[]): boolean | null => {
  for (const key of keys) {
    if (!(key in row)) {
      continue;
    }

    const value = row[key];

    if ('boolean' === typeof value) {
      return value;
    }

    if ('string' === typeof value) {
      const low = value.trim().toLowerCase();

      if (TRUE_WORDS.has(low)) {
        return true;
      }

      if (FALSE_WORDS.has(low)) {
        return false;
      }
    }
  }

  return null;
};

/** A rounded 4-decimal ratio, or null when the denominator is zero. */
const ratio = (numerator: number, denominator: number): number | null => {
  if (0 >= denominator) {
    return null;
  }

  const scaled = Math.floor((numerator * RATE_SCALE) / denominator + HALF);

  return scaled / RATE_SCALE;
};

/** Candidate log lines that are scored candidates, not accept events. */
const candidateRows = (cwd: string, root: string): Row[] =>
  (readLog(cwd, root) as Row[]).filter(entry => 'accepted' !== entry.event && 'verdict' in entry);

/** Capture labels against logged candidates. */
const evalCapture = (cwd: string, root: string, labels: string | null): Row => {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;

  if (null !== labels) {
    const candidates = candidateRows(cwd, root);
    const ids = new Set<string>();
    const statements = new Set<string>();

    for (const entry of candidates) {
      if ('string' === typeof entry.id) {
        ids.add(entry.id);
      }

      if ('string' === typeof entry.statement) {
        statements.add(normalize(entry.statement));
      }
    }

    for (const row of readJsonl(labels)) {
      const actual = labelBool(row, CAPTURE_BOOL_KEYS);

      if (null === actual) {
        continue;
      }

      const ref = row.id;
      const statement = row.statement;
      const predicted = ('string' === typeof ref && ids.has(ref))
        || ('string' === typeof statement && statements.has(normalize(redact(statement))));

      if (actual && predicted) {
        tp += 1;
      } else if (actual) {
        fn += 1;
      } else if (predicted) {
        fp += 1;
      } else {
        tn += 1;
      }
    }
  }

  return {
    true_positive: tp,
    false_positive: fp,
    false_negative: fn,
    true_negative: tn,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
  };
};

/** Capture labels against Stage 3A shadow predictions. */
const evalCaptureShadow = (cwd: string, root: string, labels: string | null): Row => {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;

  if (null !== labels) {
    const ids = new Set<string>();
    const statements = new Set<string>();

    for (const entry of readShadow(cwd, root)) {
      if ('ok' !== entry.status || !Array.isArray(entry.candidates)) {
        continue;
      }

      for (const candidate of entry.candidates) {
        if ('object' !== typeof candidate || null === candidate || Array.isArray(candidate)) {
          continue;
        }

        const row = candidate as Row;

        if ('string' === typeof row.id) {
          ids.add(row.id);
        }

        if ('string' === typeof row.statement) {
          statements.add(normalize(row.statement));
        }
      }
    }

    for (const row of readJsonl(labels)) {
      const actual = labelBool(row, CAPTURE_BOOL_KEYS);

      if (null === actual) {
        continue;
      }

      const ref = row.id;
      const statement = row.statement;
      const predicted = ('string' === typeof ref && ids.has(ref))
        || ('string' === typeof statement && statements.has(normalize(redact(statement))));

      if (actual && predicted) {
        tp += 1;
      } else if (actual) {
        fn += 1;
      } else if (predicted) {
        fp += 1;
      } else {
        tn += 1;
      }
    }
  }

  return {
    true_positive: tp,
    false_positive: fp,
    false_negative: fn,
    true_negative: tn,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
  };
};

/** Order-independent normalized statement key for residue label matching. */
const residueStatementKey = (left: string, right: string): string =>
  [ normalize(redact(left)), normalize(redact(right)) ].sort().join('\n');

/** Stage 3B shadow verdicts against confirmed residue labels. */
const evalDedupShadow = (cwd: string, root: string, labels: string | null): Row => {
  let total = 0;
  let agreed = 0;
  let falseSupersedes = 0;

  if (null !== labels) {
    const byPair = new Map<string, string>();
    const byStatement = new Map<string, string>();

    for (const entry of readShadow(cwd, root)) {
      if (RESIDUE_EVENT !== entry.event || 'ok' !== entry.status) {
        continue;
      }

      const verdict = entry.verdict;

      if ('string' !== typeof verdict || !RESIDUE_VERDICTS.has(verdict)) {
        continue;
      }

      if ('string' === typeof entry.pair_id) {
        byPair.set(entry.pair_id, verdict);
      }

      if ('string' === typeof entry.candidate_statement && 'string' === typeof entry.record_statement) {
        byStatement.set(residueStatementKey(entry.candidate_statement, entry.record_statement), verdict);
      }
    }

    for (const row of readJsonl(labels)) {
      const rawVerdict = row.verdict;

      if ('string' !== typeof rawVerdict) {
        continue;
      }

      const actual = rawVerdict.trim().toLowerCase();

      if (!RESIDUE_VERDICTS.has(actual)) {
        continue;
      }

      let prediction: string | undefined;

      if ('string' === typeof row.pair_id) {
        prediction = byPair.get(row.pair_id);
      }

      if (undefined === prediction) {
        const left = row.left ?? row.left_statement ?? row.candidate_statement;
        const right = row.right ?? row.right_statement ?? row.record_statement;

        if ('string' === typeof left && 'string' === typeof right) {
          prediction = byStatement.get(residueStatementKey(left, right));
        }
      }

      total += 1;
      agreed += prediction === actual ? 1 : 0;
      falseSupersedes += 'contradicts' === prediction && 'contradicts' !== actual ? 1 : 0;
    }
  }

  return { total, agreed, false_supersedes: falseSupersedes, agreement: ratio(agreed, total) };
};

/** Duplicate rate from labels, or from the capture log when no labels are given. */
const evalDuplicates = (cwd: string, root: string, labels: string | null): Row => {
  let total = 0;
  let duplicates = 0;
  let source: string;

  if (null !== labels) {
    source = 'labels';

    for (const row of readJsonl(labels)) {
      const flag = labelBool(row, [ 'duplicate' ]);

      if (null === flag) {
        continue;
      }

      total += 1;
      duplicates += flag ? 1 : 0;
    }
  } else {
    source = 'candidates';

    for (const entry of candidateRows(cwd, root)) {
      total += 1;

      if (DUPLICATE_VERDICTS.has(String(entry.verdict)) || DUPLICATE_ACTIONS.has(String(entry.action))) {
        duplicates += 1;
      }
    }
  }

  return { source, total, duplicates, rate: ratio(duplicates, total) };
};

/** Rule adherence from labels. */
const evalRules = (labels: string | null): Row => {
  let total = 0;
  let adhered = 0;

  if (null !== labels) {
    for (const row of readJsonl(labels)) {
      const flag = labelBool(row, RULE_BOOL_KEYS);

      if (null === flag) {
        continue;
      }

      total += 1;
      adhered += flag ? 1 : 0;
    }
  }

  return { total, adhered, violated: total - adhered, rate: ratio(adhered, total) };
};

const evalProseShadow = (cwd: string, root: string, labels: string | null): Row => {
  let total = 0;
  let agreed = 0;
  let falseBlocks = 0;
  let retries = 0;

  if (null !== labels) {
    const byPair = new Map<string, boolean>();

    for (const entry of readShadow(cwd, root)) {
      if (PROSE_EVENT !== entry.event || 'ok' !== entry.status) {
        continue;
      }

      const violated = entry.violated;
      const ruleKey = entry.rule_key;
      const turnId = entry.turn_id;

      if ('boolean' !== typeof violated || 'string' !== typeof ruleKey || 'string' !== typeof turnId) {
        continue;
      }

      byPair.set(`${ruleKey}\n${turnId}`, violated);
    }

    for (const row of readJsonl(labels)) {
      const ruleKey = row.rule_key ?? row.rule ?? row.key;
      const turnId = row.turn_id;
      const actual = labelBool(row, PROSE_BOOL_KEYS);

      if ('string' !== typeof ruleKey || 'string' !== typeof turnId || null === actual) {
        continue;
      }

      total += 1;
      const predicted = byPair.get(`${ruleKey}\n${turnId}`);

      if (undefined === predicted) {
        continue;
      }

      if (predicted === actual) {
        agreed += 1;
      }

      if (predicted && !actual) {
        falseBlocks += 1;
      }

      if (predicted) {
        retries += 1;
      }
    }
  }

  return { total, agreed, false_blocks: falseBlocks, retries, agreement: ratio(agreed, total) };
};

/** Compute duplicate rate, capture precision/recall and rule adherence. */
export const evaluate = (
  cwd: string,
  root: string,
  labels: {
    capture?: string | null;
    duplicates?: string | null;
    rules?: string | null;
    dedup?: string | null;
    prose?: string | null;
  } = {},
): Row => {
  const duplicateResult = evalDuplicates(cwd, root, labels.duplicates ?? null);
  const capture = evalCapture(cwd, root, labels.capture ?? null);
  const shadowCapture = evalCaptureShadow(cwd, root, labels.capture ?? null);
  const dedup = evalDedupShadow(cwd, root, labels.dedup ?? null);
  const prose = evalProseShadow(cwd, root, labels.prose ?? null);
  const rules = evalRules(labels.rules ?? null);

  return {
    duplicate_rate: duplicateResult.rate,
    capture_precision: capture.precision,
    capture_recall: capture.recall,
    shadow_capture_precision: shadowCapture.precision,
    shadow_capture_recall: shadowCapture.recall,
    dedup_judge_agreement: dedup.agreement,
    prose_judge_agreement: prose.agreement,
    rule_adherence: rules.rate,
    duplicates: {
      source: duplicateResult.source,
      total: duplicateResult.total,
      duplicates: duplicateResult.duplicates,
    },
    capture: {
      true_positive: capture.true_positive,
      false_positive: capture.false_positive,
      false_negative: capture.false_negative,
      true_negative: capture.true_negative,
    },
    capture_shadow: {
      true_positive: shadowCapture.true_positive,
      false_positive: shadowCapture.false_positive,
      false_negative: shadowCapture.false_negative,
      true_negative: shadowCapture.true_negative,
    },
    dedup_judge: {
      total: dedup.total,
      agreed: dedup.agreed,
      false_supersedes: dedup.false_supersedes,
    },
    prose_judge: {
      total: prose.total,
      agreed: prose.agreed,
      false_blocks: prose.false_blocks,
      retries: prose.retries,
    },
    rules: { total: rules.total, adhered: rules.adhered, violated: rules.violated },
  };
};

/** A rate as four decimals or "n/a". */
const rateText = (value: unknown): string => isCount(value) || ('number' === typeof value && Number.isFinite(value))
  ? Number(value).toFixed(DECIMALS)
  : 'n/a';

/** Human eval text, identical to the Python twin. */
export const formatEval = (result: Row): string => {
  const duplicates = result.duplicates as Row;
  const capture = result.capture as Row;
  const captureShadow = result.capture_shadow as Row;
  const dedup = result.dedup_judge as Row;
  const prose = result.prose_judge as Row;
  const rules = result.rules as Row;
  const lines = [
    `duplicate rate: ${rateText(result.duplicate_rate)} `
    + `(${String(duplicates.duplicates)}/${String(duplicates.total)}, ${String(duplicates.source)})`,
    `capture precision: ${rateText(result.capture_precision)} `
    + `(tp ${String(capture.true_positive)}, fp ${String(capture.false_positive)})`,
    `capture recall: ${rateText(result.capture_recall)} `
    + `(tp ${String(capture.true_positive)}, fn ${String(capture.false_negative)})`,
    `shadow capture precision: ${rateText(result.shadow_capture_precision)} `
    + `(tp ${String(captureShadow.true_positive)}, fp ${String(captureShadow.false_positive)})`,
    `shadow capture recall: ${rateText(result.shadow_capture_recall)} `
    + `(tp ${String(captureShadow.true_positive)}, fn ${String(captureShadow.false_negative)})`,
    `dedup judge agreement: ${rateText(result.dedup_judge_agreement)} `
    + `(agreed ${String(dedup.agreed)}/${String(dedup.total)})`,
    `dedup judge false supersedes: ${String(dedup.false_supersedes)}`,
    `prose judge agreement: ${rateText(result.prose_judge_agreement)} `
    + `(agreed ${String(prose.agreed)}/${String(prose.total)})`,
    `prose judge false blocks: ${String(prose.false_blocks)}`,
    `prose judge retries: ${String(prose.retries)}`,
    `rule adherence: ${rateText(result.rule_adherence)} `
    + `(${String(rules.adhered)}/${String(rules.total)})`,
  ];

  return `${lines.join('\n')}\n`;
};

/** JSON with Python's indent=2 layout, exported for the CLI. */
export const reportJson = (value: unknown): string => pyJsonIndent(value);
