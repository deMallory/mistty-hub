/**
 * Entry: read the event, answer it, print the reply. Nothing else lives here.
 */

import { readEvent, writeReply, type RawEvent } from '../_shared/vibe-hook.ts';
import { Gate } from '../lib/gate.ts';
import { stateHome } from '../lib/state.ts';
import { assertNever, type HookEvent } from '../types/hook-event.ts';
import type { DenyReply } from '../types/deny-reply.ts';

/** The oldest Node the gate runs on; below it the entry denies, never fails open. */
const NODE_FLOOR = '26.13.1';

/** Whether a Node version meets the floor, compared field by field as numbers. */
const nodeFloorMet = (version: string): boolean => {
  const fields = (v: string): number[] => v.replace(/^v/, '').split('.').map(Number);
  const want = fields(NODE_FLOOR);
  const got = fields(version);

  for (let index = 0; index < want.length; index += 1) {
    const expected = want[index] ?? 0;
    const actual = got[index] ?? 0;

    if (actual !== expected) {
      return actual > expected;
    }
  }

  return true;
};

/** Narrows the raw event to the union; an unknown name is answered as pre_tool, the gate's subject. */
const asHookEvent = (raw: RawEvent): HookEvent => {
  const name = raw.hook_event_name;

  if ('pre_agent' === name) {
    return { ...raw, hook_event_name: 'pre_agent' };
  }

  return { ...raw, hook_event_name: 'pre_tool' };
};

/** Answers one event: every known name goes through the gate; the default is closed by assertNever. */
const answer = (event: HookEvent, home: string): DenyReply | null => {
  const gate = new Gate({ home });

  switch (event.hook_event_name) {
  case 'pre_tool':
  case 'pre_agent':
    return gate.answer(event);
  default:
    return assertNever(event);
  }
};

/**
 * Reads one event, answers it, prints the reply when there is one. Below the
 * Node floor it prints a deny reply and exits 0, so an old Node fails closed.
 * VIBE_HOME is read here, once, and nowhere else.
 */
const main = async (): Promise<void> => {
  const version = process.versions.node;

  if (!nodeFloorMet(version)) {
    writeReply({ decision: 'deny', reason: `Refused: the gate needs Node ${NODE_FLOOR} or newer (found v${version}).` });

    return;
  }

  const reply = answer(asHookEvent(await readEvent()), stateHome(process.env.VIBE_HOME));

  if (null !== reply) {
    writeReply(reply);
  }
};

await main();
