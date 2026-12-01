#!/usr/bin/env node
/**
 * CLI entry for the theme patcher, ported from the Python twin's main() in
 * lib/patcher.py: same flags, same output lines, same exit codes. Python's
 * sys.exit(message) prints the message to stderr and exits 1; argparse
 * usage errors exit 2.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { CliArgs, ThemeSpec } from '../types/patcher.ts';
import { pyRepr } from '../utils/bytes.ts';
import { loadThemes } from '../utils/themes.ts';
import { Binary } from '../lib/mach-o.ts';
import {
  applyAll,
  backup,
  dumpIndent1,
  findVibeRs,
  PatcherError,
  restore,
  selectDefaults,
  signAndCheck,
  verifyPatched,
} from '../lib/patcher.ts';

const USAGE = 'usage: patcher.ts [-h] [--path PATH] [--themes THEMES] [--list] [--apply KEY] [--victim VICTIM] [--check] [--restore]';

/** argparse's usage error: message on stderr, exit 2. */
const argError = (message: string): never => {
  process.stderr.write(`${USAGE}\npatcher.ts: error: ${message}\n`);
  process.exit(2);
};

/** Parse argv the way the Python twin's argparse call does. */
const parseArgs = (argv: string[]): CliArgs => {
  const args: CliArgs = { list: false, check: false, restore: false };

  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    const eq = raw.indexOf('=');
    const flag = 0 < eq ? raw.slice(0, eq) : raw;
    const inline = 0 < eq ? raw.slice(eq + 1) : undefined;

    if ('-h' === flag || '--help' === flag) {
      process.stdout.write(`${USAGE}\n`);
      process.exit(0);
    }

    if ('--path' === flag || '--themes' === flag || '--apply' === flag || '--victim' === flag) {
      const value = inline ?? argv[++i];

      if (undefined === value) {
        argError(`argument ${flag}: expected one argument`);
      }

      if ('--path' === flag) {
        args.path = value;
      } else if ('--themes' === flag) {
        args.themes = value;
      } else if ('--apply' === flag) {
        args.apply = value;
      } else {
        args.victim = value;
      }
    } else if ('--list' === flag) {
      args.list = true;
    } else if ('--check' === flag) {
      args.check = true;
    } else if ('--restore' === flag) {
      args.restore = true;
    } else {
      argError(`unrecognized arguments: ${raw}`);
    }
  }

  return args;
};

/** The whole run: main() in the Python twin. */
const main = (): void => {
  const args = parseArgs(process.argv.slice(2));
  const binPath = args.path ?? findVibeRs();
  // The Python twin defaults to themes.json next to lib/patcher.py. This
  // entry is bin/patcher.ts, so the default is lib/themes.json one folder up
  // from this script's own folder, which package.json's module type gives
  // through import.meta.dirname.
  const themesPath = args.themes ?? path.resolve(import.meta.dirname, '..', 'lib', 'themes.json');

  if (args.restore) {
    process.stdout.write(`${restore(binPath)}\n`);

    return;
  }

  const themes = loadThemes(themesPath);
  const data = fs.readFileSync(binPath);
  const binary = new Binary(data);
  const rows = binary.findTable();

  if (args.list) {
    process.stdout.write(`${dumpIndent1(binary.listRows())}\n`);

    return;
  }

  if (args.check) {
    const names = [ ...rows.keys() ].map(name => name.replace(/\u0001+$/, '')).sort();

    process.stdout.write(`${binPath}: ${rows.size} rows: ${names.join(', ')}\n`);

    return;
  }

  let selected: Map<string, ThemeSpec>;

  if (args.apply) {
    if (!args.victim) {
      throw new PatcherError('--apply needs --victim');
    }

    if (!rows.has(args.victim)) {
      throw new PatcherError(`victim ${pyRepr(args.victim)} is not in the current table`);
    }

    if (!Object.hasOwn(themes, args.apply)) {
      throw new PatcherError(`unknown theme key ${pyRepr(args.apply)}; have: ${Object.keys(themes).sort().join(', ')}`);
    }

    selected = new Map([ [ args.victim, themes[args.apply] ] ]);
  } else {
    selected = selectDefaults(themes, rows);
  }

  const backupLine = backup(binPath);

  if (backupLine) {
    process.stdout.write(`${backupLine}\n`);
  }

  const patched = Buffer.from(data);
  const reports = applyAll(patched, binary, rows, selected);

  for (const report of reports) {
    process.stdout.write(`  ${report}\n`);
  }

  verifyPatched(patched, selected);
  fs.writeFileSync(binPath, patched);
  process.stdout.write('patch written\n');
  signAndCheck(binPath);
  process.stdout.write('ad-hoc signature verified, launch check passed\n');
};

try {
  main();
} catch (error) {
  if (error instanceof Error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }

  throw error;
}
