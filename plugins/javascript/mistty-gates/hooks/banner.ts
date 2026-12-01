/**
 * pre_agent hook: tell the model the mode and the gate it waits on. Silent
 * when the gate is off, so the plugin costs nothing in a folder with no mode.
 *
 * It also records the session folder to $PLUGIN_DATA/session-folder, so the
 * mistty_mode MCP server (which runs in the plugin's read-only copy and gets
 * no cwd) reads the state for the folder this session works in. Best effort
 * only: the banner output never changes because of it.
 */

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectDir, readEvent, writeReply } from '../_shared/vibe-hook.ts';
import { banner } from '../lib/gates.ts';
import { StateStore, stateHome } from '../lib/state.ts';

/**
 * Writes the session folder where the MCP server reads it: temp file in the
 * same folder, then rename, so the server never reads half a path. Never
 * throws; the banner output never changes because of it.
 */
const recordSessionFolder = (folder: string): void => {
  const data = process.env.PLUGIN_DATA;

  if (!data) {
    return;
  }

  try {
    const target = join(data, 'session-folder');
    mkdirSync(data, { recursive: true });
    writeFileSync(`${target}.tmp`, folder, 'utf8');
    renameSync(`${target}.tmp`, target);
  } catch {
    // Best effort only.
  }
};

/**
 * Reads one event and prints the mode banner as additional context when a
 * mode is on for the event's folder. VIBE_HOME is read here, once, as in the
 * gate entry.
 */
const main = async (): Promise<void> => {
  const store = new StateStore({ home: stateHome(process.env.VIBE_HOME) });
  const event = await readEvent();
  const folder = projectDir(event);

  if (null === folder) {
    return;
  }

  recordSessionFolder(folder);

  const state = store.load(folder);

  if (null !== state) {
    writeReply({ hook_specific_output: { additional_context: banner(state) } });
  }
};

await main();
