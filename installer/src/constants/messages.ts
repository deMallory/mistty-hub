/**
 * Every line the installer prints: refusal, hint and report wordings, one
 * named constant each, so a wording change is one diff.
 */

import type { Lang } from '../types/args.js';

/** The usage line, printed when the command line names nothing the CLI knows. */
export const USAGE = 'usage: mistty-hub add <plugin|all> [--lang python|javascript] [-a vibe] [--source <dir>]';

/** The hard error when no hub checkout is in reach. */
export const NO_SOURCE = 'no hub checkout found: pass --source <dir>, the folder holding plugins/ and scripts/install.py';

/** The refusal for a plugin name the hub does not hold, with the valid names. */
export const unknownPlugin = (name: string, names: readonly string[]): string =>
  `unknown plugin: ${name}. The hub holds: ${names.join(', ')}`;

/** The report when the asked-for twin folder does not exist. */
export const noTwin = (name: string, lang: Lang): string =>
  `${name}: no ${lang} twin under this hub; nothing installed`;

/** The refusal for an install target this slice does not support. */
export const nonVibeTarget = (agent: string): string =>
  `target ${agent}: not yet supported, the installer maps skills and MCP servers to other agents after the public launch`;

/** One installed plugin: name, source folder, destination. */
export const installed = (name: string, source: string, destination: string): string =>
  `${name}: ${source} -> ${destination}`;

/** The status line when Enter is pressed with nothing selected. */
export const SELECT_ONE = 'Select a plugin to continue';

/** The status line when the filter matches no plugin. */
export const NO_MATCH = 'No plugins match';

/** The review note when Escape stops an install before anything is copied. */
export const INSTALL_CANCELLED = 'Install cancelled';

/** The line left in the normal buffer when the picker closes without installing. */
export const CANCELLED = 'cancelled; nothing installed.';

/** The done screen's lead line. */
export const LOAD_THEM = 'Start a new Vibe session to load them.';
