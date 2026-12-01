#!/usr/bin/env node
/**
 * List, ratify or reverse the decision lines of a session. Node builtins only.
 * The TypeScript twin of plugins/python/mistty-decisions/bin/decisions.py.
 *
 *     node bin/decisions.ts [--session ID] list [all]
 *     node bin/decisions.ts [--session ID] ratify <id>|all [note]
 *     node bin/decisions.ts [--session ID] reverse <id> [note]
 *
 * Without --session, the session whose log changed last. A reversed line's undo
 * prompt reaches that session with your next message to it.
 */

import { OPEN, UNDO_PENDING } from '../constants/verdicts.ts';
import {
  decisionsRoot,
  findLine,
  loadStore,
  newestRoot,
  ratifyLine,
  realNow,
  reverseLine,
  rootOf,
  storePath,
  update,
  view,
} from '../lib/decision-store.ts';
import type { DecisionLine, Store } from '../types/store.ts';

/** The usage line, word for word the Python twin's. */
const USAGE = 'usage: decisions.py [--session ID] list [all] | ratify <id>|all [note] | reverse <id> [note]';

/** The HH:MM of a line's created_at in the local zone, or ? when it does not parse. */
const clock = (createdAt: string): string => {
  const parsed = new Date(createdAt);

  if (Number.isNaN(parsed.getTime())) {
    return '?';
  }

  const pad = (n: number): string => String(n).padStart(2, '0');

  return `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
};

/** One row of the listing. */
const row = (line: DecisionLine): string =>
  `${line.id} [${line.kind}] ${line.summary} (${line.author}, ${clock(line.created_at)})`;

/** The listing: the open lines, or the view when `everything`. */
const listing = (store: Store, everything: boolean): string => {
  const lines = everything ? view(store) : store.lines.filter(line => OPEN === line.verdict);
  const rows = lines.map(line => OPEN === line.verdict ? row(line) : `${row(line)} ${line.verdict}`);

  return 0 === rows.length ? 'No open decisions.' : rows.join('\n');
};

/** The change that ratifies `target`, all open lines or one. */
const ratify = (target: string, note: string, now: () => string) => (store: Store): string => {
  if ('all' === target.toLowerCase()) {
    const openLines = store.lines.filter(line => OPEN === line.verdict);

    for (const line of openLines) {
      ratifyLine(line, note, now);
    }

    if (0 === openLines.length) {
      return 'No open decisions.';
    }

    return `${openLines.length} ${1 === openLines.length ? 'decision' : 'decisions'} ratified.`;
  }

  const line = findLine(store, target);

  if (null === line || OPEN !== line.verdict) {
    return `No open decision ${target.toUpperCase()}.`;
  }

  ratifyLine(line, note, now);

  return `${line.id} ratified.`;
};

/** The change that reverses `target`. */
const reverse = (target: string, note: string, now: () => string) => (store: Store): string => {
  const line = findLine(store, target);

  if (null === line || (OPEN !== line.verdict && UNDO_PENDING !== line.undo_state)) {
    return `No open decision ${target.toUpperCase()}.`;
  }

  reverseLine(line, note, now);

  return `${line.id} reversed. The session will be asked to undo it with your next message.`;
};

/** One run of the CLI; the exit code goes to process.exitCode, never process.exit(). */
const main = (argv: string[], now: () => string): number => {
  let rest = argv;
  let session: string | null = null;

  if (2 <= rest.length && '--session' === rest[0]) {
    session = rest[1] ?? null;
    rest = rest.slice(2);
  }

  const root = decisionsRoot(process.env.VIBE_HOME);
  const rootId = null !== session ? rootOf(root, session) : newestRoot(root);

  if (0 === rest.length) {
    process.stdout.write(`${USAGE}\n`);

    return 2;
  }

  if (null === rootId) {
    process.stdout.write('No decision log yet.\n');

    return 1;
  }

  const verb = (rest[0] ?? '').toLowerCase();
  const args = rest.slice(1);

  if ('list' === verb) {
    const loaded = loadStore(storePath(root, rootId));

    process.stdout.write(`${listing(loaded.store, 'all' === (args[0] ?? ''))}\n`);

    return 0;
  }

  if ('ratify' !== verb && 'reverse' !== verb || 0 === args.length) {
    process.stdout.write(`${USAGE}\n`);

    return 2;
  }

  const note = args.slice(1).join(' ').trim();
  const change = 'ratify' === verb ? ratify(args[0] ?? '', note, now) : reverse(args[0] ?? '', note, now);

  process.stdout.write(`${update(root, rootId, store => change(store), now)}\n`);

  return 0;
};

process.exitCode = main(process.argv.slice(2), realNow);
