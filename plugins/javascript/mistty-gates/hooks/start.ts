/**
 * session_start hook: start a never-configured folder in the default mode.
 * The folder comes from the event's cwd, never process.cwd(). Silent always:
 * no stdout, exit 0, so a hook error never blocks a session start.
 */

import { projectDir, readEvent } from '../_shared/vibe-hook.ts';
import { StateStore, stateHome } from '../lib/state.ts';

/**
 * Reads one event and applies the default mode when the event's folder has
 * no state file at all. VIBE_HOME is read here, once, as in the gate entry.
 */
const main = async (): Promise<void> => {
  try {
    const store = new StateStore({ home: stateHome(process.env.VIBE_HOME) });
    const folder = projectDir(await readEvent());

    if (null !== folder) {
      store.ensureDefault(folder);
    }
  } catch {
    // Any error fails open with no output.
  }
};

await main();
