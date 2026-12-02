/**
 * The mode contract: what each gate mode refuses, and the text of each
 * refusal. Pure decisions: detection comes in through GatesDeps, state
 * through GateState, and nothing here reads files, env or stdin.
 */

import { join } from 'node:path';
import { rootCauseOf } from './state.ts';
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

  return lines.join('\n');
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

/** Whether every path is the plan file or under a plan dir of the project. */
const allPlanPaths = (call: ToolCall, state: GateState, deps: GatesDeps): boolean => {
  if (0 === call.paths.length) {
    return false;
  }

  const project = state.project;
  const planFiles = PLAN_FILES.map(name => deps.store.projectKey(join(project, name)));

  return call.paths.every(
    path => planFiles.includes(deps.store.projectKey(path))
      || PLAN_DIRS.some(dir => deps.allUnder([ path ], join(project, dir))),
  );
};

/** Whether the call names the CLI or writes under the state folder. The
 *  approve shim forwards to this CLI, so its name guards the same way. */
const namesGuardedState = (call: ToolCall, deps: GatesDeps): boolean => {
  if (null !== call.command && GUARDED_WORDS.some(word => call.command?.includes(word))) {
    return true;
  }

  if (null !== call.command && 'approve' === call.command.trim().split(/\s+/)[0]) {
    return true;
  }

  return call.paths.some(path => deps.allUnder([ path ], deps.store.home));
};
