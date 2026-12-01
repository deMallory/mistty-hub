/**
 * Run every shared style fixture through the real entry, one subprocess each.
 *
 * The TypeScript twin of plugins/python/mistty-style/tests/test_fixtures.py:
 * fixtures live in plugins/fixtures/mistty-style/ so both twins run the same
 * inputs. Each file holds {event or input, expect}; expect.reply may carry the
 * placeholder <reminder>, which stands for the entry's REMINDER text.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { REMINDER } from '../constants/reminder.ts';

/** One fixture file: the raw input or the event, and what the hook must answer. */
interface Fixture {
  event?: unknown;
  input?: string;
  expect: { exit_code: number; reply: unknown };
}

const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-style/', import.meta.url));
const ENTRY = fileURLToPath(new URL('../hooks/style-reminder.ts', import.meta.url));

/** Replaces the <reminder> placeholder anywhere in the expected reply. */
const substitute = (value: unknown): unknown => {
  if ('string' === typeof value) {
    return value.replaceAll('<reminder>', REMINDER);
  }

  if (Array.isArray(value)) {
    return value.map(substitute);
  }

  if ('object' === typeof value && null !== value) {
    const out: Record<string, unknown> = {};

    for (const [ key, entry ] of Object.entries(value)) {
      out[key] = substitute(entry);
    }

    return out;
  }

  return value;
};

/** Runs one fixture through the real entry in a subprocess, like the Python twin. */
const runFixture = (name: string): void => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-style-fixture-'));

  try {
    const fixture = JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as Fixture;
    const input = 'string' === typeof fixture.input ? fixture.input : JSON.stringify(fixture.event ?? {});
    const done = spawnSync(process.execPath, [ ENTRY ], {
      input,
      encoding: 'utf8',
      env: { ...process.env, VIBE_HOME: join(root, 'vibe-home') },
    });
    const expect = fixture.expect;

    assert.equal(expect.exit_code, done.status, `${name}: stderr: ${done.stderr}`);
    const reply = '' === done.stdout.trim() ? null : JSON.parse(done.stdout) as unknown;

    assert.deepStrictEqual(substitute(expect.reply), reply, name);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

for (const name of readdirSync(FIXTURES).filter(file => file.endsWith('.json')).sort()) {
  test(`style fixture ${name}`, () => runFixture(name));
}
