/**
 * Command line parsing: pure, no fs, no env, no stdin. One pass over argv,
 * every unknown word becomes a named error.
 */

import type { AddArgs, Lang } from '../types/args.js';

/** The languages the --lang flag accepts, in the order they print. */
export const LANGS: readonly Lang[] = [ 'python', 'javascript' ];

/** One parsed command line, or the error that stops the run. */
export type Parsed = { readonly args: AddArgs } | { readonly error: string };

/**
 * Parses `mistty-hub add <plugin|all> [--lang python|javascript] [-a vibe]
 * [--source <dir>]`. Flags take a value each; the command comes first.
 */
export const parseArgs = (argv: readonly string[]): Parsed => {
  const [ command, target, ...flags ] = argv;

  if ('add' !== command || undefined === target) {
    return { error: 'usage' };
  }

  let lang: Lang = 'python';
  let agent = 'vibe';
  let source: string | null = null;
  let index = 0;

  while (index < flags.length) {
    const flag = flags[index];

    if (undefined === flag) {
      return { error: 'usage' };
    }

    if ('--lang' === flag) {
      const value = flags[ index + 1 ];

      if (undefined === value || !LANGS.includes(value as Lang)) {
        return { error: 'bad-lang' };
      }
      lang = value as Lang;
      index += 2;
      continue;
    }

    if ('-a' === flag) {
      const value = flags[ index + 1 ];

      if (undefined === value) {
        return { error: 'usage' };
      }
      agent = value;
      index += 2;
      continue;
    }

    if ('--source' === flag) {
      const value = flags[ index + 1 ];

      if (undefined === value) {
        return { error: 'usage' };
      }
      source = value;
      index += 2;
      continue;
    }

    return { error: 'usage' };
  }

  return { args: { target, lang, agent, source } };
};
