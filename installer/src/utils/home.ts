/**
 * The Vibe home: where plugins land. Pure: the caller passes the environment,
 * so nothing here reads env at import time.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

/** The Vibe home: the VIBE_HOME override, else ~/.vibe. */
export const vibeHome = (env: NodeJS.ProcessEnv): string =>
  env.VIBE_HOME && '' !== env.VIBE_HOME ? env.VIBE_HOME : join(homedir(), '.vibe');
