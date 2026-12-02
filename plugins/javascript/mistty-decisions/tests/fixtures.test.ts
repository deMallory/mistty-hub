/**
 * Run every shared decisions fixture through the real twin, one subprocess each.
 *
 * The TypeScript twin of plugins/python/mistty-decisions/tests/test_fixtures.py:
 * fixtures live in plugins/fixtures/mistty-decisions/ so both twins run the same
 * inputs. <area>/*.json holds {target, input, stage?, env?, expect}, where target
 * is hook, server or cli. Placeholders /vibe-home and /repo stand for the per-test
 * temp VIBE_HOME and repo, @TODAY@ for the current UTC date; a stage or expected
 * file value starting with @state/ reads plugins/fixtures/mistty-decisions/state/.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/** One fixture file: the target, the input, optional staged files and env, and the expectation. */
interface Fixture {
  target: 'hook' | 'server' | 'cli';
  input?: unknown;
  stdin?: string;
  env?: Record<string, string>;
  stage?: Record<string, string>;
  stage_mtime?: Record<string, number>;
  expect: {
    exit_code: number;
    reply?: unknown;
    replies?: unknown[];
    stdout?: string;
    stderr?: string;
    files?: Record<string, string>;
    absent?: string[];
  };
}

const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-decisions/', import.meta.url));
const TARGETS: Record<string, string> = {
  hook: fileURLToPath(new URL('../hooks/decisions-turn.ts', import.meta.url)),
  server: fileURLToPath(new URL('../mcp/server.ts', import.meta.url)),
  cli: fileURLToPath(new URL('../bin/decisions.ts', import.meta.url)),
};

/** The current UTC date, the @TODAY@ placeholder both runners substitute. */
const DATE_CHARS = 10;
const today = (): string => new Date().toISOString().slice(0, DATE_CHARS);

/** Substitutes the placeholders in one string. */
const substitute = (value: string, home: string, repo: string): string =>
  value.replaceAll('/vibe-home', home).replaceAll('/repo', repo).replaceAll('@TODAY@', today());

/** Substitutes the placeholders in every string of a decoded JSON value. */
const substituteDeep = (value: unknown, home: string, repo: string): unknown => {
  if ('string' === typeof value) {
    return substitute(value, home, repo);
  }

  if (Array.isArray(value)) {
    return value.map(item => substituteDeep(item, home, repo));
  }

  if ('object' === typeof value && null !== value) {
    const out: Record<string, unknown> = {};

    for (const [ key, item ] of Object.entries(value)) {
      out[substitute(key, home, repo)] = substituteDeep(item, home, repo);
    }

    return out;
  }

  return value;
};

/** Reads a @state/ reference from the fixture state folder. */
const stateFile = (name: string): string => readFileSync(join(FIXTURES, 'state', name), 'utf8');

/** Runs one fixture through the real entry in a subprocess, like the Python twin. */
const runFixture = (area: string, name: string): void => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-decisions-fixture-'));

  try {
    const home = join(root, 'vibe-home');
    const repo = join(root, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    const fixture = JSON.parse(readFileSync(join(FIXTURES, area, name), 'utf8')) as Fixture;

    for (const [ relpath, value ] of Object.entries(fixture.stage ?? {})) {
      const content = value.startsWith('@state/') ? stateFile(value.slice('@state/'.length)) : value;
      const target = join(home, substitute(relpath, home, repo));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, substitute(content, home, repo), 'utf8');
    }

    for (const [ relpath, mtime ] of Object.entries(fixture.stage_mtime ?? {})) {
      utimesSync(join(home, substitute(relpath, home, repo)), mtime, mtime);
    }

    const env: Record<string, string> = { ...process.env, VIBE_HOME: home, TZ: 'UTC' } as Record<string, string>;

    for (const [ key, value ] of Object.entries(fixture.env ?? {})) {
      env[key] = substitute(value, home, repo);
    }

    // The shared fixtures still hand the server its session through a
    // PLUGIN_DATA env path; since Vibe 3.2.0 the server reads the session id
    // the pre_agent hook records under the hub state root instead.
    if (env.PLUGIN_DATA) {
      const sessionFile = join(home, 'mistty-hub', 'decisions', 'session-id');

      mkdirSync(dirname(sessionFile), { recursive: true });
      writeFileSync(sessionFile, basename(dirname(env.PLUGIN_DATA)), 'utf8');
    }

    const entry = TARGETS[fixture.target];
    let done;

    if ('cli' === fixture.target) {
      const argv = (fixture.input as string[]).map(a => substitute(a, home, repo));

      done = spawnSync(process.execPath, [ entry, ...argv ], { encoding: 'utf8', env, cwd: repo });
    } else {
      let stdin: string;

      if ('string' === typeof fixture.stdin) {
        stdin = substitute(fixture.stdin, home, repo);
      } else if ('server' === fixture.target) {
        stdin = (fixture.input as Record<string, unknown>[])
          .map(r => `${JSON.stringify({ jsonrpc: '2.0', ...substituteDeep(r, home, repo) as Record<string, unknown> })}\n`)
          .join('');
      } else {
        stdin = JSON.stringify(substituteDeep(fixture.input, home, repo));
      }

      done = spawnSync(process.execPath, [ entry ], { input: stdin, encoding: 'utf8', env, cwd: repo });
    }

    const expect = fixture.expect;

    assert.equal(expect.exit_code, done.status, `${area}/${name}: stderr: ${done.stderr}`);

    if ('hook' === fixture.target) {
      const reply = '' === done.stdout.trim() ? null : JSON.parse(done.stdout);

      assert.deepStrictEqual('reply' in expect ? expect.reply : null, reply, `${area}/${name}`);
    } else if ('server' === fixture.target) {
      const replies = done.stdout.split('\n').filter(line => '' !== line.trim()).map(line => JSON.parse(line));

      assert.deepStrictEqual(expect.replies, replies, `${area}/${name}`);
    } else {
      assert.equal(substitute(expect.stdout ?? '', home, repo), done.stdout, `${area}/${name}`);

      if (undefined !== expect.stderr) {
        assert.equal(substitute(expect.stderr, home, repo), done.stderr, `${area}/${name}`);
      }
    }

    for (const [ relpath, content ] of Object.entries(expect.files ?? {})) {
      const expected = content.startsWith('@state/') ? stateFile(content.slice('@state/'.length)) : content;
      const actualPath = join(home, substitute(relpath, home, repo));

      assert.ok(existsSync(actualPath), `${area}/${name}: ${relpath} missing`);
      assert.equal(substitute(expected, home, repo), readFileSync(actualPath, 'utf8'), `${area}/${name}: ${relpath}`);
    }

    for (const relpath of expect.absent ?? []) {
      assert.ok(!existsSync(join(home, substitute(relpath, home, repo))), `${area}/${name}: ${relpath} should not exist`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

for (const area of readdirSync(FIXTURES).filter(name => statSync(join(FIXTURES, name)).isDirectory() && 'state' !== name).sort()) {
  for (const name of readdirSync(join(FIXTURES, area)).filter(file => file.endsWith('.json')).sort()) {
    test(`decisions fixture ${area}/${name}`, () => runFixture(area, name));
  }
}
