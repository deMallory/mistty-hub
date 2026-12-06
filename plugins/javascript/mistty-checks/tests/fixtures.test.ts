/**
 * Run every shared checks fixture through the real entries, one subprocess each.
 *
 * The TypeScript twin of plugins/python/mistty-checks/tests/test_fixtures.py:
 * fixtures live in plugins/fixtures/mistty-checks/ so both twins run the same
 * inputs. turn/*.json holds {seed?, steps, after?}: each step is a raw stdin
 * text or an event, and expects {exit_code, reply, record}, where record is
 * the exact text of the session's record file after the step (null when no
 * file may exist). edit/*.json holds {files, steps, after?}: files are written
 * into the temp repo (the /repo placeholder stands for it) and each step's
 * event and reply carry the same placeholder. The PATH given to the hooks
 * holds only a python3 symlink, so the compile check is deterministic and a
 * project's own .venv ruff never runs.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { recordHome, recordPath } from '../lib/checks.ts';

/** One fixture step: raw stdin, or an event, and what the hook must answer. */
interface Step {
  raw?: string;
  event?: Record<string, unknown>;
  now?: number;
  expect: { exit_code: number; reply: unknown; record?: string | null };
}

/** A turn fixture: optional seeded record files and store files, steps, and end-state checks. */
interface TurnFixture {
  seed?: Record<string, { text: string; mtime?: number }>;
  store?: Record<string, string>;
  steps: Step[];
  after?: { absent?: string[]; present?: string[] };
}

/** An edit fixture: files written into the temp repo, then steps. */
interface EditFixture {
  files?: Record<string, string>;
  steps: Step[];
  after?: { absent?: string[] };
}

const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-checks/', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const TURN_ENTRY = fileURLToPath(new URL('../hooks/turn-checks.ts', import.meta.url));
const EDIT_ENTRY = fileURLToPath(new URL('../hooks/check-edit.ts', import.meta.url));

/** Replaces old with new in every string of a decoded JSON value. */
const substitute = (value: unknown, old: string, replacement: string): unknown => {
  if ('string' === typeof value) {
    return value.replaceAll(old, replacement);
  }

  if (Array.isArray(value)) {
    return value.map(item => substitute(item, old, replacement));
  }

  if ('object' === typeof value && null !== value) {
    const out: Record<string, unknown> = {};

    for (const [ key, item ] of Object.entries(value)) {
      out[key] = substitute(item, old, replacement);
    }

    return out;
  }

  return value;
};

/** Finds python3 on the test runner's PATH, so the entry spawns the same interpreter the Python runner uses. */
const findPython3 = (): string => {
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if ('' === dir) {
      continue;
    }
    const candidate = join(dir, 'python3');

    try {
      if (statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Not there: keep looking.
    }
  }
  throw new Error('python3 not on PATH');
};

/** A scratch folder with a VIBE_HOME, a repo and a bin holding only python3. */
class Scratch {
  readonly root: string;
  readonly home: string;
  readonly repo: string;
  readonly bin: string;

  constructor() {
    mkdirSync(join(ROOT, 'tmp'), { recursive: true });
    this.root = mkdtempSync(join(ROOT, 'tmp', 'mistty-checks-fixture-'));
    this.home = join(this.root, 'vibe-home');
    this.repo = join(this.root, 'repo');
    this.bin = join(this.root, 'bin');
    mkdirSync(this.repo, { recursive: true });
    mkdirSync(this.bin, { recursive: true });
    symlinkSync(findPython3(), join(this.bin, 'python3'));
  }

  run(entry: string, text: string, now?: number): { status: number | null; stdout: string; stderr: string } {
    const env: Record<string, string> = { ...process.env, VIBE_HOME: this.home, PATH: this.bin };

    if (undefined !== now) {
      env.MISTTY_CHECKS_NOW_MS = String(now);
    }

    const done = spawnSync(process.execPath, [ entry ], { input: text, encoding: 'utf8', env });

    return { status: done.status, stdout: done.stdout, stderr: done.stderr };
  }

  dispose(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** Runs one turn fixture through the real entry, step by step. */
const runTurnFixture = (name: string): void => {
  const scratch = new Scratch();

  try {
    const fixture = JSON.parse(readFileSync(join(FIXTURES, 'turn', name), 'utf8')) as TurnFixture;
    const folder = join(scratch.home, 'mistty-hub', 'checks');

    mkdirSync(folder, { recursive: true });

    for (const [ file, spec ] of Object.entries(fixture.seed ?? {})) {
      const target = join(folder, file);

      writeFileSync(target, spec.text, 'utf8');

      if (undefined !== spec.mtime) {
        utimesSync(target, spec.mtime, spec.mtime);
      }
    }

    for (const [ file, content ] of Object.entries(fixture.store ?? {})) {
      const target = join(scratch.home, file);

      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, 'utf8');
    }

    for (const step of fixture.steps) {
      const expect = step.expect;
      const text = undefined !== step.raw ? step.raw : JSON.stringify(step.event);
      const done = scratch.run(TURN_ENTRY, text, step.now);

      assert.equal(expect.exit_code, done.status, `${name}: stderr: ${done.stderr}`);

      const reply = '' === done.stdout.trim() ? null : JSON.parse(done.stdout) as unknown;

      assert.deepStrictEqual(reply, expect.reply, name);

      const session = undefined !== step.event ? step.event.session_id : undefined;

      if ('string' === typeof session && '' !== session) {
        const recordFile = recordPath(recordHome(scratch.home), session);

        if (null === expect.record || undefined === expect.record) {
          assert.ok(!existsSync(recordFile), `${name}: record file should not exist`);
        } else {
          assert.equal(expect.record, readFileSync(recordFile, 'utf8'), name);
        }
      }
    }

    for (const file of fixture.after?.absent ?? []) {
      assert.ok(!existsSync(join(folder, file)), `${name}: ${file} should be gone`);
    }

    for (const file of fixture.after?.present ?? []) {
      assert.ok(existsSync(join(folder, file)), `${name}: ${file} should remain`);
    }
  } finally {
    scratch.dispose();
  }
};

/** Runs one edit fixture through the real entry, step by step. */
const runEditFixture = (name: string): void => {
  const scratch = new Scratch();

  try {
    const fixture = JSON.parse(readFileSync(join(FIXTURES, 'edit', name), 'utf8')) as EditFixture;

    for (const [ rel, content ] of Object.entries(fixture.files ?? {})) {
      const target = join(scratch.repo, rel);

      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content.replaceAll('/repo', scratch.repo), 'utf8');
    }

    for (const step of fixture.steps) {
      const expect = step.expect;
      const text = JSON.stringify(substitute(step.event, '/repo', scratch.repo));
      const done = scratch.run(EDIT_ENTRY, text);

      assert.equal(expect.exit_code, done.status, `${name}: stderr: ${done.stderr}`);

      const reply = '' === done.stdout.trim() ? null : JSON.parse(done.stdout) as unknown;

      assert.deepStrictEqual(substitute(expect.reply, '/repo', scratch.repo), reply, name);
    }

    for (const rel of fixture.after?.absent ?? []) {
      assert.ok(!existsSync(join(scratch.repo, rel)), `${name}: ${rel} should not exist`);
    }
  } finally {
    scratch.dispose();
  }
};

for (const name of readdirSync(join(FIXTURES, 'turn')).filter(file => file.endsWith('.json')).sort()) {
  test(`turn fixture ${name}`, () => runTurnFixture(name));
}

for (const name of readdirSync(join(FIXTURES, 'edit')).filter(file => file.endsWith('.json')).sort()) {
  test(`edit fixture ${name}`, () => runEditFixture(name));
}
