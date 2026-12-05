/**
 * The one store root every surface of the plugin shares, resolved like the
 * Python twin's store_root: VIBE_HOME if set, else the home recovered from
 * PLUGIN_DATA, else ~/.vibe. Pure: the entry reads the environment and
 * passes the values in.
 */

import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { expandUser, pathlibText } from './py.ts';

/**
 * The home PLUGIN_DATA sits under, or null when it cannot be seen: the
 * parent of its first ancestor named "logs".
 */
const recoveredHome = (pluginData: string | undefined): string | null => {
  if (!pluginData) {
    return null;
  }

  let current = pathlibText(expandUser(pluginData));

  for (let parent = dirname(current); parent !== current; parent = dirname(parent)) {
    if ('logs' === basename(parent)) {
      return dirname(parent);
    }

    current = parent;
  }

  return null;
};

/** `<home>/mistty-hub/<name>`: one root for every surface of the plugin. */
export const storeRoot = (name: string, vibeHome: string | undefined, pluginData: string | undefined): string => {
  const base = vibeHome ? expandUser(vibeHome) : recoveredHome(pluginData) ?? join(homedir(), '.vibe');

  return join(base, 'mistty-hub', name);
};
