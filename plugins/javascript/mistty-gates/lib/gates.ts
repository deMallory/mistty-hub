/**
 * The mode contract: what each gate mode refuses, and the text of each
 * refusal. Pure decisions: detection comes in through GatesDeps, state
 * through GateState, and nothing here reads files, env or stdin.
 */

import { join, sep } from 'node:path';
import { rootCauseOf } from './state.ts';
import { shellWords, splitShell } from '../_shared/edit-detect.ts';
import { approveCommand, CLI } from '../constants/cli.ts';
import { MODE_GATES } from '../constants/modes.ts';
import { WORDINGS } from '../constants/wordings.ts';
import type { ToolCall } from '../_shared/call.ts';
import type { GateState, GateVariant } from '../types/gate-state.ts';
import type { Reason, Refusal } from '../types/refusal.ts';
import type { GatesDeps } from '../types/gates-deps.ts';

const GUARDED_WORDS = [ CLI, 'mistty-hub/gates' ];

// Where a gated mode may write before its gate opens: the plan itself.
const PLAN_FILES = [ 'plan.md', 'PLAN.md' ];
const PLAN_DIRS = [ 'plans' ];

const refusal = (reason: Reason, mode = '', text = ''): Refusal => ({ reason, mode, text });

/** Whether the named gate stands open on this variant. */
export const gateOpen = (gate: GateVariant, wanted: string): boolean => {
  if ('work' === gate.mode || 'investigate' === gate.mode) {
    return gate.approved.includes(wanted);
  }

  if ('debug' === gate.mode) {
    return gate.approved.includes(wanted) && ('root-cause' !== wanted || '' !== gate.rootCause.trim());
  }

  return false;
};

/** The first gate of the mode that is not open yet, or null. */
export const waitingGate = (state: GateState): string | null =>
  MODE_GATES[state.gate.mode].find(gate => !gateOpen(state.gate, gate)) ?? null;

/** The work mode's phase name, or null in every other mode. */
export const phase = (state: GateState): string | null => {
  const gate = state.gate;

  if ('work' !== gate.mode) {
    return null;
  }

  if (!gate.approved.includes('plan')) {
    return 'planning';
  }

  if (!gate.approved.includes('tests')) {
    return 'tests';
  }

  return 'implementation';
};

/** What the mode currently refuses in prose, or null when nothing. */
export const blocks = (state: GateState): string | null => {
  const gate = state.gate;

  if ('review' === gate.mode || 'conversation' === gate.mode) {
    return 'every edit';
  }

  if ('debug' === gate.mode) {
    return gateOpen(gate, 'root-cause') ? null : 'every edit but the plan, until a root cause is recorded';
  }

  if ('investigate' === gate.mode) {
    return gate.approved.includes('write') ? null : 'every edit but the plan, until the write gate opens';
  }

  if ('work' === gate.mode) {
    if (!gate.approved.includes('plan')) {
      return 'every edit but the plan, until the plan gate opens';
    }

    if (!gate.approved.includes('tests')) {
      return 'source edits (test files are allowed), until the tests gate opens';
    }
  }

  return null;
};

const ANSI_ESCAPE =
  /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[@-_])/g;

/** Strip terminal escape sequences and control characters, keeping newlines and tabs. */
export const sanitizeText = (text: string): string => {
  let cleaned = text.replace(ANSI_ESCAPE, '');
  let out = '';

  for (const character of cleaned) {
    const code = character.codePointAt(0) ?? 0;

    if ('\n' === character || '\t' === character || (32 <= code && 127 !== code)) {
      out += character;
    }
  }
  cleaned = out;

  return cleaned;
};

/** The status text the CLI prints: project, mode, gates, root cause, refusals. */
export const statusText = (state: GateState | null): string => {
  if (null === state) {
    return 'Gate: off (no mode set for this folder)';
  }

  const lines = [ `Project: ${state.project}`, `Mode: ${state.gate.mode}` ];

  for (const gate of MODE_GATES[state.gate.mode]) {
    lines.push(`Gate ${gate}: ${gateOpen(state.gate, gate) ? 'open' : 'closed'}`);
  }

  const rootCause = rootCauseOf(state);

  if (rootCause) {
    lines.push(`Root cause: ${rootCause}`);
  }

  lines.push(`Refuses: ${blocks(state) ?? 'nothing'}`);

  return sanitizeText(lines.join('\n'));
};

/**
 * Why the call is refused, as a value, or null when it may run. The off case
 * is named: a null state is the off variant, and off and dev refuse nothing
 * but calls that touch the guarded state.
 */
export const refused = (state: GateState | null, call: ToolCall, deps: GatesDeps): Refusal | null => {
  if (namesGuardedState(call, deps)) {
    return refusal('guarded');
  }

  if (null === state) {
    return null;
  }

  const gate = state.gate;

  if ('dev' === gate.mode) {
    return null;
  }

  const common = commonRefusal(gate, call, deps);

  if (null !== common || !deps.isMutation(call)) {
    return common;
  }

  const planOnly = 'work' === gate.mode || 'debug' === gate.mode || 'investigate' === gate.mode;

  if (planOnly && allPlanPaths(call, state, deps)) {
    return null;
  }

  return modeRefusal(state, call, deps);
};

/** The refusal reason for a call rendered as text, or null when it may run. */
export const decide = (state: GateState | null, call: ToolCall, deps: GatesDeps): string | null => {
  const found = refused(state, call, deps);

  return null === found ? null : refusalText(found);
};

/** The refusal's wording, kept apart from the decision that produced it. */
export const refusalText = (found: Refusal): string => WORDINGS[found.reason](found);

/** The banner the session-start hook prints: mode, phase, what is refused. */
export const banner = (state: GateState): string => {
  let head = `Gates (mistty-gates): mode ${state.gate.mode}`;
  const current = phase(state);

  if (null !== current) {
    head += `, phase ${current}`;
  }

  const blocked = blocks(state);

  if (null === blocked) {
    return `${head}. No edit is refused.`;
  }

  const gate = waitingGate(state);
  const hint = null !== gate ? ` The user opens it with \`${approveCommand(gate)}\`.` : '';

  return `${head}. Refused now: ${blocked}.${hint} Never run ${CLI} yourself.`;
};

/** What the mode refuses an editing call, or null when the mode allows it. */
const modeRefusal = (state: GateState, call: ToolCall, deps: GatesDeps): Refusal | null => {
  const gate = state.gate;

  if ('review' === gate.mode || 'conversation' === gate.mode) {
    return refusal('no edit', gate.mode);
  }

  if ('work' === gate.mode) {
    return workRefusal(gate, call, deps);
  }

  if ('debug' === gate.mode || 'investigate' === gate.mode) {
    return waitingRefusal(state);
  }

  return null;
};

/** Work asks for the plan first, then for the tests; test files always pass. */
const workRefusal = (gate: Extract<GateVariant, { mode: 'work' }>, call: ToolCall, deps: GatesDeps): Refusal | null => {
  if (!gate.approved.includes('plan')) {
    return refusal('plan');
  }

  if (!gate.approved.includes('tests') && !onlyTestPaths(call, deps)) {
    return refusal('tests');
  }

  return null;
};

/** Debug asks for a root cause; investigate asks for the write gate. */
const waitingRefusal = (state: GateState): Refusal | null => {
  const gate = state.gate;

  if ('debug' === gate.mode && !gateOpen(gate, 'root-cause')) {
    return refusal('root cause');
  }

  if ('investigate' === gate.mode && !gate.approved.includes('write')) {
    return refusal('write gate');
  }

  return null;
};

/** What every on mode refuses first: secrets, then staged conflict markers. */
const commonRefusal = (gate: GateVariant, call: ToolCall, deps: GatesDeps): Refusal | null => {
  if (deps.touchesSecret(call)) {
    return refusal('secret', gate.mode);
  }

  const marker = deps.commitMarkerRefusal(call);

  if (null !== marker) {
    return refusal('marker', '', marker);
  }

  return null;
};

/** Whether every path in the call is a test file path. */
const onlyTestPaths = (call: ToolCall, deps: GatesDeps): boolean =>
  0 < call.paths.length && call.paths.every(path => deps.isTestPath(path));

/** Whether every resolved path is the plan file or under a plan dir of the project. */
const allPlanPaths = (call: ToolCall, state: GateState, deps: GatesDeps): boolean => {
  if (0 === call.paths.length) {
    return false;
  }

  const project = deps.store.projectKey(state.project);
  const planFiles = PLAN_FILES.map(name => join(project, name));
  const planDirs = PLAN_DIRS.map(dir => join(project, dir));

  return call.paths.every(path => {
    const resolved = deps.store.projectKey(path);

    return planFiles.includes(resolved)
      || planDirs.some(dir => dir === resolved || resolved.startsWith(`${dir}${sep}`));
  });
};

const GUARDED_NAMES = new Set([ CLI, 'approve', `${CLI}.py`, `${CLI}.ts` ]);
// Any word naming the CLI or shim fails closed, so wrappers such as timeout,
// nice, setsid, busybox and find -exec cannot hide it.
const GUARDED_WORD = /(?<![A-Za-z0-9_.-])(?:mistty-gov(?:\.py|\.ts)?|approve)(?![A-Za-z0-9_.-])/;
const WRAPPERS = new Set([ 'env', 'command', 'exec', 'nohup', 'sudo', 'time', 'xargs' ]);
const OPTION_VALUES = new Set([ 'u', 'unset', 'g', 'group', 'p', 'prompt', 'C', 'chdir', 'I', 'n' ]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const INNER_COMMAND_PROGRAMS = new Set([
  'sed', 'sh', 'bash', 'zsh', 'dash', 'ksh', 'node', 'python', 'python3',
]);

const basenameOf = (word: string): string => word.replaceAll('\\', '/').split('/').at(-1) ?? '';

const guardedBasename = (name: string): boolean => {
  const base = name.toLowerCase();

  if (GUARDED_NAMES.has(base) || base.startsWith(CLI)) {return true}

  return base.startsWith('mistty-g') && [ '*', '?', '[' ].some(mark => base.includes(mark));
};

const expandGuardedWord = (word: string, home: string, cwd: string): string => {
  const gatesHome = home.replace(/\/+$/, '');
  const suffix = '/mistty-hub/gates';
  const vibe = gatesHome.endsWith(suffix)
    ? gatesHome.slice(0, -suffix.length)
    : (process.env.VIBE_HOME ?? join(process.env.HOME ?? cwd, '.vibe'));
  const userHome = process.env.HOME ?? cwd;
  let expanded = word
    .replace(/\$\{VIBE_HOME\}/g, vibe)
    .replaceAll('$VIBE_HOME', vibe)
    .replace(/\$\{HOME\}/g, userHome)
    .replaceAll('$HOME', userHome);

  if (expanded.startsWith('~')) {expanded = join(userHome, expanded.slice(1))}

  return expanded;
};

const executableIsGuarded = (tokens: readonly string[]): boolean => {
  let rest = [ ...tokens ];

  while (0 < rest.length) {
    while (0 < rest.length && ASSIGNMENT.test(rest[0] as string)) {rest = rest.slice(1)}

    if (0 === rest.length) {return false}
    const name = basenameOf(rest[0] as string);

    if (guardedBasename(name)) {return true}

    if (!WRAPPERS.has(name.toLowerCase())) {return false}
    rest = rest.slice(1);

    while (0 < rest.length && (rest[0] as string).startsWith('-')) {
      const option = (rest[0] as string).replace(/^-+/, '');

      rest = rest.slice(1);

      if (OPTION_VALUES.has(option) && 0 < rest.length) {rest = rest.slice(1)}
    }
  }

  return false;
};

const innerWords = (command: string, word: string): string[] => {
  if (!/[ \t\n]/.test(word)) {return []}
  const { parts } = splitShell(command);

  if (null === parts) {return word.split(/\s+/)}
  const programs = new Set<string>();

  for (const part of parts) {
    const first = shellWords(part)[0];

    if (undefined !== first) {programs.add(basenameOf(first).toLowerCase())}
  }

  if ([ ...programs ].some(program => INNER_COMMAND_PROGRAMS.has(program))) {
    return word.split(/\s+/);
  }

  return [];
};

const commandMentionsStatePath = (command: string, call: ToolCall, deps: GatesDeps): boolean => {
  const stateHome = deps.store.home;
  const possibleCwds = new Set([ call.shellCwd, call.cwd ]);
  const expandedWords = shellWords(command).map(word => expandGuardedWord(word, stateHome, call.cwd));
  const { parts } = splitShell(command);

  if (null !== parts) {
    for (const part of parts) {
      const tokens = shellWords(part);
      let index = 0;

      while (index < tokens.length && ASSIGNMENT.test(tokens[index] as string)) {index += 1}

      if (index >= tokens.length) {continue}
      const program = basenameOf(tokens[index] as string).toLowerCase();

      if ('cd' === program || 'pushd' === program || 'chdir' === program) {
        for (const token of tokens.slice(index + 1)) {
          if (token.startsWith('-')) {continue}
          const expanded = expandGuardedWord(token, stateHome, call.cwd);
          const nextCwds = [ ...possibleCwds ].map(base =>
            expanded.startsWith('/') ? expanded : join(base, expanded),
          );

          for (const cwd of nextCwds) {possibleCwds.add(cwd)}
          break;
        }
      }
    }
  }

  for (const word of expandedWords) {
    if (word.replaceAll('\\', '/').includes('mistty-hub/gates')) {return true}

    for (const candidate of [ word, ...innerWords(command, word) ]) {
      const expanded = expandGuardedWord(candidate, stateHome, call.cwd);
      const hasPath = expanded.includes('/') || expanded.includes('\\') || expanded.startsWith('.');

      if (hasPath && guardedBasename(basenameOf(expanded))) {return true}

      if ('' === expanded || expanded.startsWith('-')) {continue}

      for (const base of possibleCwds) {
        const path = expanded.startsWith('/') ? expanded : join(base, expanded);

        if (deps.allUnder([ path ], stateHome)) {return true}
      }
    }
  }

  return false;
};

/** Whether the call names the CLI, its approve shim, or the state folder. */
const namesGuardedState = (call: ToolCall, deps: GatesDeps): boolean => {
  if (null !== call.command) {
    const command = call.command;

    if (GUARDED_WORDS.some(word => command.includes(word))) {return true}

    if (GUARDED_WORD.test(command)) {return true}

    if (commandMentionsStatePath(command, call, deps)) {return true}
    const { parts } = splitShell(command);

    for (const part of null === parts ? [ command ] : parts) {
      if (executableIsGuarded(shellWords(part))) {return true}
    }

    for (const word of shellWords(command)) {
      const expanded = expandGuardedWord(word, deps.store.home, call.cwd);

      if (guardedBasename(basenameOf(expanded))) {return true}

      if (innerWords(command, word).some(inner => guardedBasename(basenameOf(inner)))) {
        return true;
      }
    }
  }

  return call.paths.some(path => deps.allUnder([ path ], deps.store.home));
};
