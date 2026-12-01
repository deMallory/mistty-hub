import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ToolCall } from '../../../../shared/javascript/call.ts';
import { banner, decide, refused, refusalText, statusText } from '../lib/gates.ts';
import { decodeGate, StateStore } from '../lib/state.ts';
import type { GatesDeps } from '../types/gates-deps.ts';
import type { GateState, Mode } from '../types/gate-state.ts';
import type { Refusal } from '../types/refusal.ts';

const STORE_HOME = '/home/test/mistty-hub/gates';

/** A store on an empty in-memory disk; detection flags flip per test. */
const fakeDetection = (overrides: Partial<Omit<GatesDeps, 'store'>> = {}): GatesDeps => ({
  store: new StateStore({
    home: STORE_HOME,
    deps: {
      readFile: () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) },
      writeFileAtomic: () => undefined,
      remove: () => undefined,
      realpath: path => path,
      exists: () => false,
    },
  }),
  isMutation: () => true,
  touchesSecret: () => false,
  commitMarkerRefusal: () => null,
  isTestPath: path => path.includes('test'),
  allUnder: (paths, root) => null !== root && paths.every(path => path === root || path.startsWith(`${root}/`)),
  ...overrides,
});

const call = (paths: string[], command: string | null = null): ToolCall => ({
  tool: 'edit',
  paths,
  command,
  cwd: '/proj',
  shellCwd: '/proj',
  overridden: false,
});

const state = (mode: Mode, approved: string[] = [], rootCause = ''): GateState => ({
  project: '/proj',
  gate: decodeGate(mode, approved, rootCause),
});

test('off allows any call, but still refuses the guarded CLI command and state writes', () => {
  assert.equal(decide(null, call([ '/proj/src/a.ts' ]), fakeDetection()), null);

  const reason = decide(null, call([], 'mistty-gov approve'), fakeDetection());

  assert.ok(null !== reason && reason.includes('only the user changes the gates'));

  const stateWrite = decide(null, call([ `${STORE_HOME}/abc.json` ]), fakeDetection());

  assert.ok(null !== stateWrite && stateWrite.includes('only the user changes the gates'));
});

test('dev refuses nothing but the guarded state', () => {
  assert.equal(decide(state('dev'), call([ '/proj/.env' ]), fakeDetection({ touchesSecret: () => true })), null);
});

test('work asks for the plan, then the tests; test files pass', () => {
  const deps = fakeDetection();

  assert.ok((decide(state('work'), call([ '/proj/src/a.ts' ]), deps) ?? '').includes('approves the plan'));
  assert.ok((decide(state('work', [ 'plan' ]), call([ '/proj/src/a.ts' ]), deps) ?? '').includes('only test files'));
  assert.equal(decide(state('work', [ 'plan' ]), call([ '/proj/src/a.test.ts' ]), deps), null);
  assert.equal(decide(state('work', [ 'plan', 'tests' ]), call([ '/proj/src/a.ts' ]), deps), null);
});

test('work allows plan-file writes before the plan gate opens', () => {
  assert.equal(decide(state('work'), call([ '/proj/plan.md' ]), fakeDetection()), null);
});

test('debug waits on a root cause, then allows plan writes', () => {
  const deps = fakeDetection();

  assert.ok((decide(state('debug'), call([ '/proj/src/a.ts' ]), deps) ?? '').includes('root cause is recorded'));
  assert.equal(decide(state('debug', [ 'root-cause' ], 'race in loader'), call([ '/proj/plan.md' ]), deps), null);
  assert.ok(0 < (decide(state('debug', [ 'root-cause' ]), call([ '/proj/src/a.ts' ]), deps) ?? '').length);
});

test('investigate waits on the write gate', () => {
  const deps = fakeDetection();
  const reason = decide(state('investigate'), call([ '/proj/src/a.ts' ]), deps);

  assert.ok(null !== reason && reason.includes('until the user approves'));
  assert.equal(decide(state('investigate', [ 'write' ]), call([ '/proj/src/a.ts' ]), deps), null);
});

test('review and conversation refuse every edit with the mode named', () => {
  for (const mode of [ 'review', 'conversation' ] as const) {
    const reason = decide(state(mode), call([ '/proj/src/a.ts' ]), fakeDetection());

    assert.ok(null !== reason && reason.includes(`${mode} mode allows no edit`));
  }
});

test('every on mode refuses a secret first', () => {
  const reason = decide(state('patch'), call([ '/proj/.env' ]), fakeDetection({ touchesSecret: () => true }));

  assert.ok(null !== reason && reason.includes('secret files are off limits in patch mode'));
});

test('a staged conflict marker refusal passes its text through', () => {
  const marker = 'Refused: staged conflict marker in conflicted.ts';
  const found = refused(state('patch'), call([ '/proj/conflicted.ts' ]), fakeDetection({ commitMarkerRefusal: () => marker }));

  assert.ok(null !== found);
  assert.equal(found.reason, 'marker');
  assert.equal(refusalText(found as Refusal), marker);
});

test('a non-mutating call is never refused by the mode', () => {
  assert.equal(decide(state('review'), call([ '/proj/src/a.ts' ]), fakeDetection({ isMutation: () => false })), null);
});

test('banner names the mode, the phase and the open gate command', () => {
  const text = banner(state('work'));

  assert.ok(text.includes('mode work'));
  assert.ok(text.includes('phase planning'));
  assert.ok(text.includes('mistty-gov approve plan'));
});

test('statusText prints off, and per-gate lines for an on state', () => {
  assert.equal(statusText(null), 'Gate: off (no mode set for this folder)');

  const text = statusText(state('work', [ 'plan' ]));

  assert.ok(text.includes('Gate plan: open'));
  assert.ok(text.includes('Gate tests: closed'));
  assert.ok(text.includes('Refuses: source edits'));
});
