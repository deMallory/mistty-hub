/**
 * Run every shared memory fixture through the real twin, one subprocess each.
 *
 * The TypeScript twin of plugins/python/mistty-memory/tests/test_fixtures.py:
 * fixtures live in plugins/fixtures/mistty-memory/ so both twins run the same
 * inputs. <area>/*.json holds {target, input, stage?, repo_files?, expect}.
 * Placeholders /vibe-home, /repo, @REPO_HASH@ and @TODAY@ are substituted before
 * the run, and @state/<name> reads plugins/fixtures/mistty-memory/state/<name>.
 * The mistral/ area holds recorded model replies for mistral.test.ts and is
 * skipped here.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { repoHash } from '../lib/memory-store.ts';

/** One fixture file. */
interface Fixture {
  target: 'hook' | 'session-start' | 'capture' | 'rule-check-call' | 'rule-check-reply' | 'cli';
  input?: unknown;
  stdin?: string;
  env?: Record<string, string>;
  stage?: Record<string, string>;
  repo_files?: Record<string, string>;
  stage_mtime?: Record<string, number>;
  expect: {
    exit_code: number;
    reply?: unknown;
    stdout?: string;
    stderr?: string;
    files?: Record<string, string>;
    absent?: string[];
  };
}

const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-memory/', import.meta.url));
const TARGETS: Record<string, string> = {
  hook: fileURLToPath(new URL('../hooks/memory-recall.ts', import.meta.url)),
  'session-start': fileURLToPath(new URL('../hooks/memory-session-start.ts', import.meta.url)),
  capture: fileURLToPath(new URL('../hooks/memory-capture.ts', import.meta.url)),
  'rule-check-call': fileURLToPath(new URL('../hooks/rule-check-call.ts', import.meta.url)),
  'rule-check-reply': fileURLToPath(new URL('../hooks/rule-check-reply.ts', import.meta.url)),
  cli: fileURLToPath(new URL('../bin/mistty-memory.ts', import.meta.url)),
};

/** The current UTC date, the @TODAY@ placeholder both runners substitute. */
const DATE_CHARS = 10;
const today = (): string => new Date().toISOString().slice(0, DATE_CHARS);

/** Reads a @state/ reference from the fixture state folder, keeping its newline. */
const stateRef = (name: string): string => readFileSync(join(FIXTURES, 'state', name), 'utf8');

/** One fixture run context: the temp home, repo and the substitutions. */
interface Ctx {
  home: string;
  repo: string;
  hash: string;
}

/** Substitutes every placeholder in one string. */
const sub = (value: string, ctx: Ctx): string =>
  value
    .replace(/@state\/([A-Za-z0-9_.-]+)/g, (_m, name: string) => stateRef(name))
    .replaceAll('@REPO_HASH@', ctx.hash)
    .replaceAll('/vibe-home', ctx.home)
    .replaceAll('@REPO@', ctx.repo)
    .replaceAll('@TODAY@', today());

/** Substitutes the placeholders in every string of a decoded JSON value. */
const subDeep = (value: unknown, ctx: Ctx): unknown => {
  if ('string' === typeof value) {
    return sub(value, ctx);
  }

  if (Array.isArray(value)) {
    return value.map(item => subDeep(item, ctx));
  }

  if ('object' === typeof value && null !== value) {
    const out: Record<string, unknown> = {};

    for (const [ key, item ] of Object.entries(value)) {
      out[sub(key, ctx)] = subDeep(item, ctx);
    }

    return out;
  }

  return value;
};

/** Runs one fixture through the real entry in a subprocess, like the Python twin. */
const runFixture = (area: string, name: string): void => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-memory-fixture-'));

  try {
    const home = join(root, 'vibe-home');
    const repo = join(root, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    const ctx: Ctx = { home, repo, hash: repoHash(repo) };
    const fixture = JSON.parse(readFileSync(join(FIXTURES, area, name), 'utf8')) as Fixture;

    for (const [ relpath, value ] of Object.entries(fixture.stage ?? {})) {
      const target = join(home, sub(relpath, ctx));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, sub(value, ctx), 'utf8');
    }

    for (const [ relpath, value ] of Object.entries(fixture.repo_files ?? {})) {
      const target = join(repo, sub(relpath, ctx));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, sub(value, ctx), 'utf8');
    }

    for (const [ relpath, mtime ] of Object.entries(fixture.stage_mtime ?? {})) {
      utimesSync(join(home, sub(relpath, ctx)), mtime, mtime);
    }

    const env = { ...process.env, VIBE_HOME: home, TZ: 'UTC' } as Record<string, string>;

    for (const [ key, value ] of Object.entries(fixture.env ?? {})) {
      env[key] = sub(value, ctx);
    }

    const entry = TARGETS[fixture.target];
    let done;

    if ('cli' === fixture.target) {
      const argv = (fixture.input as string[]).map(a => sub(a, ctx));

      done = spawnSync(process.execPath, [ entry, ...argv ], { encoding: 'utf8', env, cwd: repo });
    } else {
      const stdin = 'string' === typeof fixture.stdin
        ? sub(fixture.stdin, ctx)
        : JSON.stringify(subDeep(fixture.input, ctx));

      done = spawnSync(process.execPath, [ entry ], { input: stdin, encoding: 'utf8', env, cwd: repo });
    }

    const expect = fixture.expect;

    assert.equal(expect.exit_code, done.status, `${area}/${name}: stderr: ${done.stderr}`);

    if ('hook' === fixture.target || 'session-start' === fixture.target || 'capture' === fixture.target || 'rule-check-call' === fixture.target || 'rule-check-reply' === fixture.target) {
      const reply = '' === done.stdout.trim() ? null : JSON.parse(done.stdout);

      assert.deepStrictEqual('reply' in expect ? expect.reply : null, reply, `${area}/${name}`);
    } else {
      assert.equal(sub(expect.stdout ?? '', ctx), done.stdout, `${area}/${name}`);

      if (undefined !== expect.stderr) {
        assert.equal(sub(expect.stderr, ctx), done.stderr, `${area}/${name}`);
      }
    }

    for (const [ relpath, content ] of Object.entries(expect.files ?? {})) {
      const actualPath = join(home, sub(relpath, ctx));

      assert.ok(existsSync(actualPath), `${area}/${name}: ${relpath} missing`);
      assert.equal(sub(content, ctx), readFileSync(actualPath, 'utf8'), `${area}/${name}: ${relpath}`);
    }

    for (const relpath of expect.absent ?? []) {
      assert.ok(!existsSync(join(home, sub(relpath, ctx))), `${area}/${name}: ${relpath} should not exist`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

for (const area of readdirSync(FIXTURES).filter(n => statSync(join(FIXTURES, n)).isDirectory() && 'state' !== n && 'mistral' !== n).sort()) {
  for (const name of readdirSync(join(FIXTURES, area)).filter(file => file.endsWith('.json')).sort()) {
    test(`memory fixture ${area}/${name}`, () => runFixture(area, name));
  }
}
