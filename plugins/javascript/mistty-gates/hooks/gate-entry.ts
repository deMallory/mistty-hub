/**
 * Entry: read the event, answer it, print the reply. Nothing else lives here.
 */

import { NODE_FLOOR, nodeFloorMet } from '../_shared/node-floor.ts';
import { readEvent, writeReply, type RawEvent } from '../_shared/vibe-hook.ts';
import { Gate } from '../lib/gate.ts';
import { stateHome } from '../lib/state.ts';
import { assertNever, type HookEvent } from '../types/hook-event.ts';
import type { DenyReply } from '../types/deny-reply.ts';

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
