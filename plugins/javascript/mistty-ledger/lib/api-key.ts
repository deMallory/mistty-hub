/**
 * The bearer key a hosted endpoint needs, from the environment or Vibe's keyring.
 *
 * Vibe keeps a stored API key out of the environment so shell tools cannot
 * echo it, which also keeps it out of every hook's environment. A config that
 * names `api_key_env_var` reads the variable first, then the entry Vibe stored
 * under that name in the OS keyring, through the platform's own command with a
 * short timeout so a locked keyring never stalls a hook. The key is never
 * logged or written anywhere.
 */

import { execFileSync } from 'node:child_process';

/** The keyring service Vibe stores API keys under (vibe/utils/keyring.py). */
export const KEYRING_SERVICE = 'ai.mistral.vibe';
export const KEYRING_TIMEOUT_MS = 5000;

type Run = (command: string, args: string[]) => string;

const run: Run = (command, args) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    timeout: KEYRING_TIMEOUT_MS,
    stdio: [ 'ignore', 'pipe', 'ignore' ],
  });

/** Vibe's keyring entry for account, or null when there is none or no keyring answers. */
export const keyringValue = (
  account: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  runCommand: Run = run,
): string | null => {
  if (env.VIBE_TEST_DISABLE_KEYRING) {
    return null;
  }

  const [ command, args ] = 'darwin' === platform
    ? [ '/usr/bin/security', [ 'find-generic-password', '-s', KEYRING_SERVICE, '-a', account, '-w' ] ]
    : [ 'secret-tool', [ 'lookup', 'service', KEYRING_SERVICE, 'username', account ] ];

  try {
    const value = runCommand(command, args).trim();

    return '' === value ? null : value;
  } catch {
    // A missing entry, a missing tool or a timeout all mean no key.
    return null;
  }
};

const cache = new Map<string, string | null>();

/** The key for envVar: the environment wins, then the keyring, read once per process. */
export const apiKey = (envVar: string | null, env: NodeJS.ProcessEnv = process.env): string | null => {
  if (null === envVar) {
    return null;
  }

  const value = env[envVar];

  if (value) {
    return value;
  }

  if (!cache.has(envVar)) {
    cache.set(envVar, keyringValue(envVar, env));
  }

  return cache.get(envVar) ?? null;
};
