/**
 * The detection seam the decision module and the envelope share: lib/gates.ts
 * receives it, lib/gate.ts builds it, tests pass fakes for it.
 */

import type { ToolCall } from '../_shared/call.ts';
import type { GateState } from './gate-state.ts';

/**
 * The state access the decision needs: the key a project files under, the
 * home the store resolves from, and the load the gate answers from.
 * Structural, so the concrete StateStore satisfies it without the types
 * layer importing lib.
 */
export interface StateAccess {
  home: string;
  projectKey: (folder: string) => string;
  load: (folder: string) => GateState | null;
}

/**
 * The detection functions gates.ts needs, plus the state access, injected
 * through the deps so tests pass fakes and the detection slice owns the rest.
 */
export interface GatesDeps {
  store: StateAccess;
  isMutation: (call: ToolCall) => boolean;
  touchesSecret: (call: ToolCall) => boolean;
  commitMarkerRefusal: (call: ToolCall) => string | null;
  isTestPath: (path: string) => boolean;
  allUnder: (paths: readonly string[], root: string | null) => boolean;
}
