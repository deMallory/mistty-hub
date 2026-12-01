/**
 * The add command: resolve the hub source, list its plugins, copy the chosen
 * folder into the agent's plugin home. Same copy semantics as the hub's own
 * scripts/install.py: an existing target is replaced, and __pycache__,
 * *.pyc, tmp and .DS_Store never travel.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { installed, noTwin, nonVibeTarget, NO_SOURCE, unknownPlugin } from '../constants/messages.js';
import type { AddArgs } from '../types/args.js';
import type { Card, Row, SheetData } from '../types/screen.js';
import type { Probe } from '../types/probe.js';
import { hubAt, walkUpForHub } from '../utils/walk.js';
import { manifestName } from '../utils/manifest.js';

/** The real probe: node's fs, no caching, no side effects at import. */
export const realProbe: Probe = {
  isDir: path => {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  },
  isFile: path => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
};

/** One install outcome: either the folders it moved, or the refusal wording. */
export type Outcome =
  | { readonly kind: 'installed'; readonly name: string; readonly source: string; readonly destination: string }
  | { readonly kind: 'no-twin'; readonly name: string; readonly message: string };

/** The entries install.py never copies into a plugin folder. */
const SKIP = new Set([ '__pycache__', 'tmp', '.DS_Store' ]);

/** Whether a file or folder name stays out of the copy. */
const ignored = (name: string): boolean => SKIP.has(name) || name.endsWith('.pyc');

/**
 * The hub root for a run: the --source flag when it holds the hub, else the
 * walk up from cwd, else the bundled tree the published tarball carries. The
 * bundled check also reads the real filesystem: the package owns that tree,
 * whatever probe the caller injected for its own trees.
 */
export const resolveSource = (explicit: string | null, cwd: string, probe: Probe = realProbe, bundled: string | null = null): string | null => {
  if (null !== explicit) {
    return hubAt(explicit, probe) ? explicit : null;
  }

  const walked = walkUpForHub(cwd, probe);

  if (null !== walked) {
    return walked;
  }

  if (null !== bundled && (probe.isDir(join(bundled, 'plugins')) || realProbe.isDir(join(bundled, 'plugins')))) {
    return bundled;
  }

  return null;
};

/** The hub's plugin names, read from both language trees' manifests, sorted. */
export const listNames = (hubRoot: string): string[] => {
  const names = new Set<string>();

  for (const lang of [ 'python', 'javascript' ] as const) {
    for (const name of treeNames(hubRoot, lang)) {
      names.add(name);
    }
  }

  return [ ...names ].sort();
};

/** One language tree's plugin names, those with a readable manifest. */
const treeNames = (hubRoot: string, lang: 'python' | 'javascript'): string[] => {
  const tree = join(hubRoot, 'plugins', lang);

  if (!existsSync(tree)) {
    return [];
  }
  const names: string[] = [];

  for (const entry of readdirSync(tree, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const manifest = join(tree, entry.name, 'plugin.json');

    if (!existsSync(manifest)) {
      continue;
    }
    const name = manifestName(readFileSync(manifest, 'utf8'));

    if (null !== name) {
      names.push(name);
    }
  }

  return names;
};

/** One plugin's one-line description: the first sentence of the sheet's text. */
const describe = (hubRoot: string, name: string): string => {
  const first = sheetLines(hubRoot, name)[ 0 ];

  if (undefined === first) {
    return '';
  }
  const text = first.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/`/g, '');
  const cut = text.split('. ')[ 0 ] ?? '';

  return cut.endsWith('.') || '' === cut ? cut : `${cut}.`;
};

/** The README lines a sheet reads: no headings, no install command, no legal note. */
const sheetLines = (hubRoot: string, name: string): readonly string[] => {
  for (const lang of [ 'python', 'javascript' ] as const) {
    const readme = join(hubRoot, 'plugins', lang, name, 'README.md');

    if (!existsSync(readme)) {
      continue;
    }
    const kept = readFileSync(readme, 'utf8')
      .split('\n')
      .map(line => line.trim())
      .filter(line => 0 < line.length && !line.startsWith('#') && !line.startsWith('Install:') && !line.startsWith('Unofficial'));

    if (0 < kept.length) {
      return kept;
    }
  }

  return [];
};

/** The first two sentences of the kept lines, joined by one space. */
const twoSentences = (lines: readonly string[]): string => {
  const text = lines.join(' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/`/g, '');

  if ('' === text) {
    return '';
  }
  const lead = text.split('. ').slice(0, 2).join('. ');

  return lead.endsWith('.') ? lead : `${lead}.`;
};

/** Every hook type in the plugin's hooks file, in file order. The Python twin's file wins when both exist. */
const hookTypes = (hubRoot: string, row: Row): readonly string[] => {
  for (const lang of [ 'python', 'javascript' ] as const) {
    if (!row.langs.includes(lang)) {
      continue;
    }
    const toml = join(hubRoot, 'plugins', lang, row.name, 'ai.mistral.vibe', 'hooks.toml');

    if (!existsSync(toml)) {
      continue;
    }
    const types: string[] = [];
    let inHooks = false;

    for (const raw of readFileSync(toml, 'utf8').split('\n')) {
      const line = raw.trim();

      if (line.startsWith('[[')) {
        inHooks = line.startsWith('[[hooks]]');
        continue;
      }

      if (line.startsWith('[')) {
        inHooks = false;
        continue;
      }

      if (!inHooks) {
        continue;
      }
      const found = /^type\s*=\s*"([^"]*)"/.exec(line);

      if (null !== found && undefined !== found[ 1 ]) {
        types.push(found[ 1 ]);
      }
    }

    return types;
  }

  return [];
};

/** One plugin's reading sheet: two sentences, its hooks, its folder, its page. */
export const readSheet = (hubRoot: string, row: Row): SheetData => {
  const types = hookTypes(hubRoot, row);

  return {
    lead: twoSentences(sheetLines(hubRoot, row.name)),
    shownAt: 0 < types.length ? types[ 0 ] ?? null : null,
    binds: 0 < types.length ? types : null,
    folder: row.langs.includes('python') ? `plugins/python/${row.name}` : `plugins/javascript/${row.name}`,
    url: `https://github.com/deMallory/mistty-hub/blob/main/openwiki/plugins/${row.name}.md`,
  };
};

/** The picker rows: every plugin name, its description, and the twins that exist. */
export const listRows = (hubRoot: string): Row[] => {
  const present = {
    python: new Set(treeNames(hubRoot, 'python')),
    javascript: new Set(treeNames(hubRoot, 'javascript')),
  };

  return listNames(hubRoot).map(name => ({
    name,
    description: describe(hubRoot, name),
    langs: ([ 'python', 'javascript' ] as const).filter(lang => present[ lang ].has(name)),
  }));
};

/** The language cards: each twin with the count of plugins that ship it. */
export const twinCounts = (hubRoot: string): Card[] =>
  ([ 'python', 'javascript' ] as const).map(lang => ({ lang, count: treeNames(hubRoot, lang).length }));

/** Copies one plugin folder into the home, replacing any earlier install of it. */
export const installOne = (hubRoot: string, name: string, lang: AddArgs['lang'], home: string): Outcome | null => {
  const source = join(hubRoot, 'plugins', lang, name);

  if (!existsSync(source)) {
    return { kind: 'no-twin', name, message: noTwin(name, lang) };
  }
  const destination = join(home, 'plugins', name);

  rmSync(destination, { recursive: true, force: true });
  mkdirSync(join(home, 'plugins'), { recursive: true });
  cpSync(source, destination, {
    recursive: true,
    filter: sourcePath => !ignored(basename(sourcePath)),
  });

  return { kind: 'installed', name, source, destination };
};

/** Runs `add`: resolves the source, checks the target, copies, and reports. */
export const runAdd = (args: AddArgs, home: string, cwd: string, bundled: string | null = null): { lines: string[]; exitCode: number } => {
  if ('vibe' !== args.agent) {
    return { lines: [ nonVibeTarget(args.agent) ], exitCode: 1 };
  }

  const hubRoot = resolveSource(args.source, cwd, realProbe, bundled);

  if (null === hubRoot) {
    return { lines: [ NO_SOURCE ], exitCode: 1 };
  }
  const names = listNames(hubRoot);

  if ('all' !== args.target && !names.includes(args.target)) {
    return { lines: [ unknownPlugin(args.target, names) ], exitCode: 1 };
  }
  const targets = 'all' === args.target ? names : [ args.target ];
  const lines: string[] = [];
  let exitCode = 0;

  for (const name of targets) {
    const outcome = installOne(hubRoot, name, args.lang, home);

    if (null === outcome) {
      continue;
    }

    if ('no-twin' === outcome.kind) {
      lines.push(outcome.message);
      exitCode = 1;
      continue;
    }
    lines.push(installed(outcome.name, outcome.source, outcome.destination));
  }

  return { lines, exitCode };
};
