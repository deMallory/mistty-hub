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
  sharedClass,
  sharedClasses,
  touchesSecret,
} from '../_shared/edit-detect.ts';
import { sharedRefusalText } from '../constants/wordings.ts';
import { crashReason } from './crash.ts';
import { decide } from './gates.ts';
import { StateStore, stateHome } from './state.ts';
import { defined } from '../utils/defined.ts';
import type { DenyReply } from '../types/deny-reply.ts';
import type { GatesDeps } from '../types/gates-deps.ts';
import type { GateState } from '../types/gate-state.ts';
import type { HookEvent } from '../types/hook-event.ts';

/**
 * The shared-class seam: the class a shell call reaches, and the one-use lease
 * that lifts it. Named apart from the mode deps so a test reads and writes
 * leases on a fake disk without faking the detection.
 */
export interface SharedDeps {
  classOf: (call: ToolCall) => string | null;
  consumeLease: (folder: string, cls: string) => boolean;
  classesOf?: (call: ToolCall) => readonly string[];
  consumeLeases?: (folder: string, classes: readonly string[]) => boolean;
  leased?: (folder: string, cls: string) => boolean;
}

/**
 * The collaborators Gate sequences. Tests inject fakes through the options;
 * whatever is left out falls back to defaults().
 */
export interface GateDeps {
  readCall: (event: HookEvent) => ToolCall | null;
  gates: GatesDeps;
  shared: SharedDeps;
}

/** Options for the constructor, last argument; every field optional. */
export interface GateOptions {
  home?: string;
  deps?: Partial<GateDeps>;
}

/**
 * The refusal for a call that reaches past the session's own worktree, or null
 * when the call stays inside it or the user's live yes releases it.
 *
 * It comes last, as the Python twin's refused() puts it: every mode refusal is
 * the session's own answer, and only the user's yes lifts a shared class. Off
 * and dev refuse nothing here, and the release is spent only when it lands.
 */
export const sharedDenial = (state: GateState | null, call: ToolCall, deps: SharedDeps): string | null => {
  if (null === state || 'dev' === state.gate.mode) {
    return null;
  }

  const classes = undefined !== deps.classesOf
    ? [ ...deps.classesOf(call) ]
    : (() => {
      const cls = deps.classOf(call);

      return null === cls ? [] : [ cls ];
    })();

  if (0 === classes.length) {return null}

  if (1 === classes.length) {
    const cls = classes[0] as string;

    return deps.consumeLease(state.project, cls) ? null : sharedRefusalText(cls);
  }

  if (undefined !== deps.leased) {
    const missing = classes.find(cls => !deps.leased?.(state.project, cls));

    if (undefined !== missing) {return sharedRefusalText(missing)}
  }

  if (undefined !== deps.consumeLeases) {
    return deps.consumeLeases(state.project, classes) ? null : sharedRefusalText(classes[0] as string);
  }

  for (const cls of classes) {
    if (!deps.consumeLease(state.project, cls)) {return sharedRefusalText(cls)}
  }

  return null;
};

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
    const store = new StateStore({ home });

    return {
      readCall,
      gates: { isMutation, touchesSecret, commitMarkerRefusal, isTestPath, allUnder, store },
      shared: {
        classOf: sharedClass,
        classesOf: sharedClasses,
        consumeLease: (folder, cls) => store.consumeLease(folder, cls),
        consumeLeases: (folder, classes) => store.consumeLeases(folder, classes),
        leased: (folder, cls) => store.leased(folder, cls),
      },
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
      const state = deps.gates.store.load(call.cwd);

      reason = decide(state, call, deps.gates) ?? sharedDenial(state, call, deps.shared);
    } catch (error) {
      reason = crashReason(event, error, cwd => deps.gates.store.load(cwd));
    }

    return null === reason ? null : { decision: 'deny', reason };
  }
}

/** Answers one event. Options come last so tests construct through them. */
export const answerEvent = (event: HookEvent, options: GateOptions): DenyReply | null =>
  new Gate(options).answer(event);
