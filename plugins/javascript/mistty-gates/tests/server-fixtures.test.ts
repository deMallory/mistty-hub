/**
 * Run every shared server fixture through the real MCP server, one subprocess each.
 *
 * The TypeScript twin of plugins/python/mistty-gates/tests/test_server_fixtures.py:
 * fixtures in plugins/fixtures/mistty-gates/server/ hold {state, session_folder,
 * input, expect}, where state names a file under plugins/fixtures/mistty-gates/state/
 * (null means no state file), session_folder (default true) says whether the
 * banner's session-folder file exists, and input holds JSON-RPC requests sent on
 * stdin, one per line. Placeholders /vibe-home and /repo stand for the per-test
 * temp repo and VIBE_HOME and are substituted before the run.
 *
 * Every case writes the session folder under the temp VIBE_HOME's
 * mistty-hub/gates/ and runs the server with cwd set to a different temp dir,
 * proving the server never reads its process cwd. PLUGIN_DATA is set to a
 * different temp dir so the test proves the server no longer reads it. The
 * banner case runs the real banner hook and checks it recorded the folder.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pyJson } from '../_shared/py-json.ts';
import { StateStore, stateHome } from '../lib/state.ts';

/** One fixture file: the state name, the session-folder flag, the JSON-RPC input, and the expected replies. */
interface Fixture {
  state: string | null;
  session_folder?: boolean;
  input: Record<string, unknown>[];
  expect: { exit_code: number; replies: unknown[] };
}

/** One test's temp world: a VIBE_HOME, a repo, a PLUGIN_DATA and an unrelated cwd. */
interface Ctx {
  root: string;
  home: string;
  repo: string;
  pluginData: string;
  otherCwd: string;
  store: StateStore;
}

const FIXTURES_ROOT = fileURLToPath(new URL('../../../fixtures/mistty-gates/', import.meta.url));
const SERVER = fileURLToPath(new URL('../mcp/server.ts', import.meta.url));
const BANNER = fileURLToPath(new URL('../hooks/banner.ts', import.meta.url));

const CALL = { id: 1, method: 'tools/call', params: { name: 'mistty_mode', arguments: {} } };
const UNKNOWN_REASON = 'no session folder recorded yet; the mode banner writes it on the first turn';

/** Substitutes the /vibe-home and /repo placeholders in every string of a value. */
const substituteDeep = (value: unknown, home: string, repo: string): unknown => {
  if ('string' === typeof value) {
    return value.replaceAll('/vibe-home', home).replaceAll('/repo', repo);
  }

  if (Array.isArray(value)) {
    return value.map(item => substituteDeep(item, home, repo));
  }

  if ('object' === typeof value && null !== value) {
    const out: Record<string, unknown> = {};

    for (const [ key, item ] of Object.entries(value)) {
      out[key.replaceAll('/vibe-home', home).replaceAll('/repo', repo)] = substituteDeep(item, home, repo);
    }

    return out;
  }

  return value;
};

/** The expected tools/call reply for one mode, with an optional reason. */
const modeReply = (id: number, mode: string, reason = ''): Record<string, unknown> => {
  const result: Record<string, unknown> = { mode };

  if (reason) {
    result.reason = reason;
  }

  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [ { type: 'text', text: pyJson(result) } ],
      structuredContent: result,
    },
  };
};

/** Builds one temp world. */
const makeCtx = (): Ctx => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-server-fixture-'));
  const home = join(root, 'vibe-home');
  const repo = join(root, 'repo');
  const pluginData = join(root, 'plugin-data');
  const otherCwd = join(root, 'other-cwd');

  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(pluginData);
  mkdirSync(otherCwd);

  return { root, home, repo, pluginData, otherCwd, store: new StateStore({ home: stateHome(home) }) };
};

/** The server's and the banner's environment: temp VIBE_HOME and PLUGIN_DATA. */
const envOf = (ctx: Ctx): Record<string, string> => {
  const env: Record<string, string> = { ...process.env, VIBE_HOME: ctx.home, PLUGIN_DATA: ctx.pluginData } as Record<string, string>;

  return env;
};

/** Writes the named state file for the temp repo, or none when state is null. */
const writeState = (ctx: Ctx, state: string | null): void => {
  if (null === state) {
    return;
  }

  const project = ctx.store.projectKey(ctx.repo);
  const content = readFileSync(join(FIXTURES_ROOT, 'state', `${state}.json`), 'utf8').replaceAll('/repo', project);
  const file = ctx.store.statePath(project);

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, 'utf8');
};

/** Writes the session folder the way the banner hook does: under VIBE_HOME. */
const writeSessionFolder = (ctx: Ctx): void => {
  const folder = stateHome(ctx.home);

  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'session-folder'), ctx.repo, 'utf8');
};

/** Runs the real server on the requests, with cwd a different temp dir on purpose. */
const runRequests = (ctx: Ctx, requests: Record<string, unknown>[]): { status: number | null; stderr: string; replies: unknown[] } => {
  const stdin = requests.map(request => `${JSON.stringify({ jsonrpc: '2.0', ...request })}\n`).join('');
  const done = spawnSync(process.execPath, [ SERVER ], {
    input: stdin,
    encoding: 'utf8',
    env: envOf(ctx),
    cwd: ctx.otherCwd,
  });
  const replies = done.stdout.split('\n').filter(line => '' !== line.trim()).map(line => JSON.parse(line) as unknown);

  return { status: done.status, stderr: done.stderr, replies };
};

/** One case: state, requests, expectation, and whether the session folder exists. */
const check = (
  state: string | null,
  requests: Record<string, unknown>[],
  expect: { exit_code: number; replies: unknown[] },
  sessionFolder = true,
): void => {
  const ctx = makeCtx();

  try {
    writeState(ctx, state);

    if (sessionFolder) {
      writeSessionFolder(ctx);
    }

    const done = runRequests(ctx, requests);

    assert.equal(expect.exit_code, done.status, `stderr: ${done.stderr}`);
    assert.deepStrictEqual(expect.replies, done.replies);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
};

for (const name of readdirSync(join(FIXTURES_ROOT, 'server')).filter(file => file.endsWith('.json')).sort()) {
  test(`server fixture ${name}`, () => {
    const fixture = JSON.parse(readFileSync(join(FIXTURES_ROOT, 'server', name), 'utf8')) as Fixture;
    const ctx = makeCtx();

    try {
      writeState(ctx, fixture.state);

      if (fixture.session_folder ?? true) {
        writeSessionFolder(ctx);
      }

      const requests = fixture.input.map(request => substituteDeep(request, ctx.home, ctx.repo) as Record<string, unknown>);
      const done = runRequests(ctx, requests);

      assert.equal(fixture.expect.exit_code, done.status, `${name}: stderr: ${done.stderr}`);
      assert.deepStrictEqual(fixture.expect.replies, done.replies, name);
    } finally {
      rmSync(ctx.root, { recursive: true, force: true });
    }
  });
}

test('tools/call reports the mode', () => {
  check('work', [ CALL ], { exit_code: 0, replies: [ modeReply(1, 'work') ] });
});

test('tools/call answers off with no state file', () => {
  check(null, [ CALL ], { exit_code: 0, replies: [ modeReply(1, 'off') ] });
});

test('tools/call answers unknown before the banner wrote the session folder', () => {
  check('work', [ CALL ], { exit_code: 0, replies: [ modeReply(1, 'unknown', UNKNOWN_REASON) ] }, false);
});

test('tools/call ignores arguments', () => {
  // Read-only proof: arguments naming another mode change nothing.
  const request = { id: 1, method: 'tools/call', params: { name: 'mistty_mode', arguments: { mode: 'off' } } };

  check('work', [ request ], { exit_code: 0, replies: [ modeReply(1, 'work') ] });
});

test('the banner hook records the session folder', () => {
  const ctx = makeCtx();

  try {
    writeState(ctx, 'work');
    const event = { hook_event_name: 'pre_agent', cwd: ctx.repo };
    const done = spawnSync(process.execPath, [ BANNER ], {
      input: JSON.stringify(event),
      encoding: 'utf8',
      env: envOf(ctx),
      cwd: ctx.otherCwd,
    });

    assert.equal(0, done.status, `stderr: ${done.stderr}`);
    const sessionFile = join(stateHome(ctx.home), 'session-folder');

    assert.equal(ctx.repo, readFileSync(sessionFile, 'utf8'));
    assert.equal(statSync(sessionFile).mode & 0o777, 0o600);
    assert.equal(readdirSync(stateHome(ctx.home)).filter(name => name.endsWith('.tmp')).length, 0);

    const reply = '' === done.stdout.trim() ? null : JSON.parse(done.stdout) as { hook_specific_output: { additional_context: string } };

    assert.ok(null !== reply && reply.hook_specific_output.additional_context.includes('mode work'));
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});
