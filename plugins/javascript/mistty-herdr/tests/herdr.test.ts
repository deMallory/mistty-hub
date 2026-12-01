import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { handle } from '../lib/herdr.ts';
import type { PaneState } from '../types/state.ts';
import { parseEvent } from '../utils/event.ts';
import { dumpState, loadState, nextSeq, stateFilePath } from '../utils/state.ts';

const NOW = 1000;
const LATER = 2000;
const BIN = 'bin';
const PANE = 'p1';

/** The report-agent argv prefix every report shares. */
const reportPrefix = [ BIN, 'pane', 'report-agent', PANE, '--source', 'mistty', '--agent', 'vibe' ];

test('dumpState writes the Python json.dumps form byte for byte', () => {
  assert.equal('{"seq": 5, "status": "working"}', dumpState({ seq: 5, status: 'working' }));
  assert.equal('{"status": "caf\\u00e9"}', dumpState({ status: 'café' }));
  assert.equal('{"a": [1, "x"], "b": {}}', dumpState({ a: [ 1, 'x' ], b: {} }));
  assert.equal('{}', dumpState({}));
});

test('loadState degrades unreadable or non-object content to {}', () => {
  assert.deepEqual({}, loadState('{not json'));
  assert.deepEqual({}, loadState('[1, 2]'));
  assert.deepEqual({ seq: 3 }, loadState('{"seq": 3}'));
});

test('stateFilePath sanitizes the pane id under VIBE_HOME', () => {
  assert.equal('/home/u/.vibe/mistty-hub/herdr/p_1.json', stateFilePath('/home/u/.vibe', 'p/1'));
  assert.equal(join(homedir(), '.vibe', 'mistty-hub', 'herdr', 'pane-1.json'), stateFilePath(undefined, 'pane-1'));
});

test('nextSeq rises with time and with the past seq', () => {
  const state: PaneState = {};

  assert.equal(NOW, nextSeq(state, NOW));
  assert.equal(NOW, state.seq);
  assert.equal(LATER + 1, nextSeq({ seq: LATER }, NOW));
  assert.equal(NOW + 1, nextSeq({ seq: NOW }, NOW));
});

test('parseEvent narrows once and counts any truthy parent as a subagent', () => {
  const event = parseEvent({ hook_event_name: 'pre_agent', session_id: 's1', parent_session_id: 5, message: 7 });

  assert.equal('pre_agent', event.name);
  assert.equal('s1', event.sessionId);
  assert.equal(false, event.isRoot);
  assert.equal(null, event.message);
});

test('handle plans a working report with resume argv for the root', () => {
  const state: PaneState = {};
  const argv = handle(parseEvent({ hook_event_name: 'pre_agent', session_id: 's1', parent_session_id: '' }), BIN, PANE, state, NOW);

  assert.deepEqual(
    [ ...reportPrefix, '--state', 'working', '--seq', String(NOW), '--agent-session-id', 's1', '--', 'vibe', '--resume', 's1' ],
    argv,
  );
  assert.deepEqual({ seq: NOW, resume_session_id: 's1', status: 'working' }, state);
});

test('handle ignores a subagent pre_agent and an unsafe session id', () => {
  assert.equal(null, handle(parseEvent({ hook_event_name: 'pre_agent', parent_session_id: 'p' }), BIN, PANE, {}, NOW));

  const state: PaneState = {};
  const argv = handle(parseEvent({ hook_event_name: 'pre_agent', session_id: 's\'1' }), BIN, PANE, state, NOW);

  assert.deepEqual([ ...reportPrefix, '--state', 'working', '--seq', String(NOW) ], argv);
  assert.deepEqual({ seq: NOW, status: 'working' }, state);
});

test('handle reports working only when the pane was blocked', () => {
  assert.equal(null, handle(parseEvent({ hook_event_name: 'post_tool' }), BIN, PANE, { status: 'working' }, NOW));

  const argv = handle(parseEvent({ hook_event_name: 'post_tool' }), BIN, PANE, { seq: 5, status: 'blocked' }, NOW);

  assert.deepEqual([ ...reportPrefix, '--state', 'working', '--seq', String(NOW) ], argv);
});

test('handle blocks on an ask and idles on a root turn end', () => {
  const asked = parseEvent({ hook_event_name: 'notification', notification_type: 'approval_requested', message: 'Allow?' });
  const blocked = handle(asked, BIN, PANE, {}, NOW);

  assert.deepEqual([ ...reportPrefix, '--state', 'blocked', '--seq', String(NOW), '--message', 'Allow?' ], blocked);
  const subagentTurn = parseEvent({ hook_event_name: 'notification', notification_type: 'turn_completed', parent_session_id: 'p' });

  assert.equal(null, handle(subagentTurn, BIN, PANE, {}, NOW));
  assert.deepEqual(
    [ ...reportPrefix, '--state', 'idle', '--seq', String(NOW) ],
    handle(parseEvent({ hook_event_name: 'notification', notification_type: 'turn_failed' }), BIN, PANE, {}, NOW),
  );
});

test('handle releases the pane on a root exit and skips other reasons', () => {
  assert.equal(null, handle(parseEvent({ hook_event_name: 'session_end', reason: 'timeout' }), BIN, PANE, {}, NOW));

  const state: PaneState = { seq: 5, resume_session_id: 's1', status: 'working' };
  const argv = handle(parseEvent({ hook_event_name: 'session_end', reason: 'exit' }), BIN, PANE, state, NOW);

  assert.deepEqual([ BIN, 'pane', 'release-agent', PANE, '--source', 'mistty', '--agent', 'vibe', '--seq', String(NOW) ], argv);
  assert.deepEqual({ seq: NOW }, state);
});

test('handle answers an unknown or missing event name with nothing', () => {
  assert.equal(null, handle(parseEvent({ hook_event_name: 'pre_llm' }), BIN, PANE, {}, NOW));
  assert.equal(null, handle(parseEvent({}), BIN, PANE, {}, NOW));
});
