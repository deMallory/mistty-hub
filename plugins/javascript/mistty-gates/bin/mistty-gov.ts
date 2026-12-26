#!/usr/bin/env node
/**
 * mistty-gov: set the mode and open the gates for one project folder.
 *
 * Run it in your own terminal, never through the agent: the gate refuses any
 * tool call that names it. The folder is the one Vibe was started in, by
 * default the current directory.
 *
 *     mistty-gov mode <name>        set the mode and close its gates
 *     mistty-gov approve [gate...]  open one or more gates, or every gate of the mode
 *     mistty-gov yes <class>        release one shared class for one call, 120 seconds
 *     mistty-gov plan               show the project's plan.md and the plan gate
 *     mistty-gov root-cause <text>  record the root cause (debug mode)
 *     mistty-gov status             show the mode and the gates
 *     mistty-gov off                remove the state: the gate stops refusing
 */

import { basename, join } from 'node:path';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { SHARED_CLASSES } from '../_shared/edit-detect.ts';
import { CLI } from '../constants/cli.ts';
import { GATES, MODES, MODE_GATES } from '../constants/modes.ts';
import { sanitizeText, statusText } from '../lib/gates.ts';
import {
  approvedOf,
  decodeGate,
  LEASE_SECONDS,
  parseMode,
  rootCauseOf,
  StateStore,
  stateHome,
} from '../lib/state.ts';
import type { GateState } from '../types/gate-state.ts';

/** The parsed command line: an optional project folder and one verb with its words. */
interface Args {
  project: string;
  command: string;
  words: string[];
}

const USAGE = `usage: ${CLI} [--project <folder>] <mode <name> | approve [gate...] | yes <class>`
  + ' | plan | root-cause <text...> | status | off>';

/** The plan file names the plan verb reads, in the order it tries them. */
const PLAN_FILES = [ 'plan.md', 'PLAN.md' ];

/** The project's plan file, or null: plan.md at the root, then the same in plans/. */
const planFile = (project: string): string | null => {
  for (const base of [ project, join(project, 'plans') ]) {
    for (const name of PLAN_FILES) {
      const file = join(base, name);

      if (existsSync(file) && statSync(file).isFile()) {
        return file;
      }
    }
  }

  return null;
};

/** One status line naming the plan, or an empty string when there is none. */
const planLine = (project: string): string => {
  const file = planFile(project);

  if (null === file) {
    return '';
  }

  const lines = readFileSync(file, 'utf8').replace(/\s+$/, '').split('\n');
  const open = lines.filter(line => line.trimStart().startsWith('- [ ]')).length;
  const total = lines.filter(line => line.trimStart().startsWith('- [')).length;
  const title = sanitizeText(lines.find(line => line.startsWith('# '))?.slice(2).trim() ?? basename(file));

  return sanitizeText(`\nPlan: ${title} (${open} of ${total} open)`);
};

/** The plan verb's text: the file's lines under one header naming the plan gate. */
const planText = (project: string, state: GateState | null): string => {
  const file = planFile(project);

  if (null === file) {
    return `No plan yet: write plan.md in the project, then check it with \`${CLI} plan\`.`;
  }

  const lines = readFileSync(file, 'utf8').replace(/\s+$/, '').split('\n');
  const open = lines.filter(line => line.trimStart().startsWith('- [ ]')).length;
  const total = lines.filter(line => line.trimStart().startsWith('- [')).length;
  let gate = 'closed';

  if (null !== state && approvedOf(state).includes('plan')) {
    gate = 'open';
  }

  return sanitizeText(`Plan (${basename(file)}, gate plan: ${gate})\n\n${lines.join('\n')}\n\n${open} of ${total} boxes open.`);
};

/** Parses argv: --project <folder> anywhere, then the verb and its words. */
const parseArgs = (argv: string[]): Args | null => {
  const rest = [ ...argv ];
  let project = process.cwd();
  const flag = rest.indexOf('--project');

  if (0 <= flag) {
    const value = rest[flag + 1];

    if (undefined === value) {
      return null;
    }

    project = value;
    rest.splice(flag, 2);
  }

  const command = rest.shift();

  if (undefined === command) {
    return null;
  }

  return { project, command, words: rest };
};

/** Reports a usage error on stderr; the caller exits 2 like argparse does. */
const fail = (): null => {
  process.stderr.write(`${USAGE}\n`);

  return null;
};

/** The state the mode command sets, or null when the name is unknown. */
const modeState = (args: Args, store: StateStore): GateState | null => {
  const name = args.words[0];

  if (undefined === name || 1 < args.words.length) {
    return fail();
  }

  const mode = parseMode(name);

  if (null === mode) {
    process.stdout.write(`Unknown mode '${name}'. Modes: ${MODES.join(', ')}.\n`);

    return null;
  }

  return { project: store.projectKey(args.project), gate: decodeGate(mode, [], '') };
};

/** The state after the approve command, or null when the gate is off or the input is invalid. */
const approvedState = (args: Args, state: GateState | null): GateState | null => {
  if (args.words.some(word => !GATES.includes(word))) {
    return fail();
  }

  if (null === state) {
    process.stdout.write(`Gate off: set a mode first, for example \`${CLI} mode work\`.\n`);

    return null;
  }

  const wanted = 0 < args.words.length ? args.words : [ ...MODE_GATES[state.gate.mode] ];

  if (wanted.includes('root-cause') && '' === rootCauseOf(state).trim()) {
    process.stdout.write(`Record the root cause instead: \`${CLI} root-cause "<text>"\`.\n`);

    return null;
  }

  const approved = [ ...approvedOf(state) ];

  for (const one of wanted) {
    if (!approved.includes(one)) {
      approved.push(one);
    }
  }

  return { project: state.project, gate: decodeGate(state.gate.mode, approved, rootCauseOf(state)) };
};

/** The state after the root-cause command; debug mode when none was set. */
const recordedState = (args: Args, state: GateState | null, store: StateStore): GateState | null => {
  if (0 === args.words.length) {
    return fail();
  }

  const base = null === state
    ? { project: store.projectKey(args.project), gate: decodeGate('debug', [], '') }
    : state;
  const approved = [ ...approvedOf(base) ];

  if (!approved.includes('root-cause')) {
    approved.push('root-cause');
  }

  return { project: base.project, gate: decodeGate(base.gate.mode, approved, args.words.join(' ')) };
};

/** The yes verb: writes the lease for one class and says what it releases. */
const leaseLine = (args: Args, store: StateStore): string | null => {
  const cls = args.words[0];

  if (undefined === cls || 1 < args.words.length || !SHARED_CLASSES.includes(cls)) {
    return fail();
  }

  store.grantLease(store.projectKey(args.project), cls);

  return `One ${cls} call is released within ${LEASE_SECONDS} seconds, then the gate asks again.`;
};

/** Runs one command against the project's state. VIBE_HOME is read here, once, and nowhere else. */
const main = (argv: string[]): number => {
  const args = parseArgs(argv);

  if (null === args) {
    process.stderr.write(`${USAGE}\n`);

    return 2;
  }

  const store = new StateStore({ home: stateHome(process.env.VIBE_HOME) });
  const state = store.load(args.project);

  if ('status' === args.command) {
    process.stdout.write(`${statusText(state)}${planLine(args.project)}\n`);

    return 0;
  }

  if ('plan' === args.command) {
    process.stdout.write(`${planText(args.project, state)}\n`);

    return 0;
  }

  if ('off' === args.command) {
    process.stdout.write(`${store.remove(args.project) ? 'Gate off.' : 'Gate was already off.'}\n`);

    return 0;
  }

  if ('yes' === args.command) {
    const line = leaseLine(args, store);

    if (null === line) {
      return 2;
    }

    process.stdout.write(`${line}\n`);

    return 0;
  }

  let next: GateState | null;

  if ('mode' === args.command) {
    next = modeState(args, store);
  } else if ('approve' === args.command) {
    next = approvedState(args, state);
  } else if ('root-cause' === args.command) {
    next = recordedState(args, state, store);
  } else {
    process.stderr.write(`${USAGE}\n`);

    return 2;
  }

  if (null === next) {
    return 2;
  }

  store.save(next);
  process.stdout.write(`${statusText(next)}\n`);

  return 0;
};

process.exitCode = main(process.argv.slice(2));
