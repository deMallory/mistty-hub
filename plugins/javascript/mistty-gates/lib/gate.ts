/**
 * The envelope owner: answers one tool event with a deny reply or null.
 * Holds the only try/catch in the plugin, so the decision path stays pure.
 */

import type { ToolCall } from '../_shared/call.ts';
import {
  allUnder,
  commitMarkerRefusal,
  isMutation,
  isTestPath,
  readCall,
  touchesSecret,
} from '../_shared/edit-detect.ts';
import { crashReason } from './crash.ts';
import { decide } from './gates.ts';
import { StateStore, stateHome } from './state.ts';
import { defined } from '../utils/defined.ts';
import type { DenyReply } from '../types/deny-reply.ts';
import type { GatesDeps } from '../types/gates-deps.ts';
import type { HookEvent } from '../types/hook-event.ts';

/**
 * The collaborators Gate sequences. Tests inject fakes through the options;
 * whatever is left out falls back to defaults().
 */
export interface GateDeps {
  readCall: (event: HookEvent) => ToolCall | null;
  gates: GatesDeps;
}

/** Options for the constructor, last argument; every field optional. */
export interface GateOptions {
  home?: string;
  deps?: Partial<GateDeps>;
}

/**
 * Answers one tool event: read the call, load the project's state, decide.
 * Any crash denies unless the mode is off or dev, so the entry point only
 * prints what it gets back.
 */
export class Gate {
  readonly #deps: GateDeps;

  constructor(options: GateOptions = {}) {
    this.#deps = { ...Gate.defaults(options.home ?? stateHome(undefined)), ...defined(options).deps };
  }

  /**
   * The resolved production collaborators: the real event reader, the
   * detection functions and a store rooted at home, the state folder.
   */
  static defaults(home: string): GateDeps {
    return {
      readCall,
      gates: { isMutation, touchesSecret, commitMarkerRefusal, isTestPath, allUnder, store: new StateStore({ home }) },
    };
  }

  /** Answers one event. Null allows the call; a deny reply carries the reason the model reads. */
  answer(event: HookEvent): DenyReply | null {
    const deps = this.#deps;
    let reason: string | null;

    try {
      const call = deps.readCall(event);

      if (null === call) {
        return null;
      }

      reason = decide(deps.gates.store.load(call.cwd), call, deps.gates);
    } catch (error) {
      reason = crashReason(event, error, cwd => deps.gates.store.load(cwd));
    }

    return null === reason ? null : { decision: 'deny', reason };
  }
}

/** Answers one event. Options come last so tests construct through them. */
export const answerEvent = (event: HookEvent, options: GateOptions): DenyReply | null =>
  new Gate(options).answer(event);
