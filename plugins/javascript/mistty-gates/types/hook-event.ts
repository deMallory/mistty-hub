/**
 * The hook event union the gate's modules share: the entry narrows the raw
 * event to it, the envelope answers it, the crash path reads its fields.
 */

/** The fields every hook event carries, known name or not. */
interface EventFields {
  cwd?: unknown;
  [key: string]: unknown;
}

/** A pre_tool event: a tool call about to run, the gate's subject. */
export interface PreToolEvent extends EventFields {
  hook_event_name: 'pre_tool';
}

/** A pre_agent event: the model is about to answer a user message. */
export interface PreAgentEvent extends EventFields {
  hook_event_name: 'pre_agent';
}

/** The hook event, discriminated on hook_event_name. */
export type HookEvent = PreToolEvent | PreAgentEvent;

/** Exhaustiveness guard for the event union: compiles only when every member has a case. */
export const assertNever = (value: never): never => {
  throw new Error(`unhandled hook event: ${JSON.stringify(value)}`);
};
