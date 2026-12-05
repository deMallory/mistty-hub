/**
 * Run every shared ledger fixture through the real entry, one subprocess per step.
 *
 * The TypeScript twin of plugins/python/mistty-ledger/tests/test_fixtures.py:
 * fixtures live in plugins/fixtures/mistty-ledger/ so both twins run the same
 * inputs. Each *.json holds {config?, env?, journal?, state_text?, replies?,
 * steps}. A fake OpenAI-compatible chat server answers by prompt needle and
 * records each request; "<server>" stands for its url and "<closed>" for a
 * local url nothing listens on, in config and env. "<transcript>" in an event
 * stands for the session folder the journal is written to. Each step expects
 * the exit code, the exact stdout, the exact state file text (null when no
 * file may exist) and the requests the server saw during the step.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/** One fake server reply, picked when its needle is in the prompt. */
interface Reply {
  needle: string;
  content: string;
  status?: number;
}

/** One recorded request, the prompt kept only when the fixture pins it. */
interface Seen {
  model: unknown;
  authorization: string | null;
  prompt?: string;
}

interface Step {
  raw?: string;
  event?: unknown;
  expect: { exit_code: number; stdout: string; state_text: string | null; requests: Seen[] };
}

interface Fixture {
  config?: unknown;
  env?: Record<string, string>;
  journal?: unknown[];
  state_text?: string;
  replies?: Reply[];
  steps: Step[];
}

const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-ledger/', import.meta.url));
const ENTRY = fileURLToPath(new URL('../hooks/ledger-turn.ts', import.meta.url));

/** Replaces every placeholder in every string of a decoded JSON value. */
const substitute = (value: unknown, table: Record<string, string>): unknown => {
  if ('string' === typeof value) {
    return Object.entries(table).reduce((text, [ old, replacement ]) => text.replaceAll(old, replacement), value);
  }

  if (Array.isArray(value)) {
    return value.map(item => substitute(item, table));
  }

  if ('object' === typeof value && null !== value) {
    return Object.fromEntries(Object.entries(value).map(([ key, item ]) => [ key, substitute(item, table) ]));
  }

  return value;
};

/** A fake chat server: replies by needle, records every request. */
const startServer = async (replies: () => Reply[], seen: Seen[]): Promise<{ server: Server; url: string }> => {
  const server = createServer((request, response) => {
    let text = '';

    request.on('data', chunk => {
      text += String(chunk);
    });
    request.on('end', () => {
      const body = JSON.parse(text) as { model?: unknown; messages: { content: string }[] };
      const prompt = body.messages[0]?.content ?? '';
      const authorization = request.headers.authorization;

      seen.push({ model: body.model, authorization: 'string' === typeof authorization ? authorization : null, prompt });
      const reply: Partial<Reply> = replies().find(item => prompt.includes(item.needle)) ?? { content: 'not json' };
      const payload = JSON.stringify({ choices: [ { message: { role: 'assistant', content: reply.content } } ] });

      response.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' });
      response.end(payload);
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return { server, url: `http://127.0.0.1:${port}/v1/chat/completions` };
};

/** A local url nothing listens on, so a request to it is refused. */
const closedUrl = async (): Promise<string> => {
  const probe = createNetServer();

  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;

  await new Promise<void>(resolve => probe.close(() => resolve()));

  return `http://127.0.0.1:${port}/v1/chat/completions`;
};

/** Runs the entry with stdin, without blocking the fake server in this process. */
const runEntry = (input: string, env: NodeJS.ProcessEnv): Promise<{ status: number | null; stdout: string; stderr: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ ENTRY ], { env });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', chunk => {
      stdout += String(chunk);
    });
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
    child.stdin.end(input);
  });

/** The recorded request, with the prompt only when the fixture pins it. */
const seenView = (seen: Seen, expected: Seen | undefined): Seen => {
  const view: Seen = { model: seen.model, authorization: seen.authorization };

  if (undefined !== expected && 'prompt' in expected) {
    view.prompt = seen.prompt;
  }

  return view;
};

const runFixture = async (name: string): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), 'mistty-ledger-fixture-'));
  const seen: Seen[] = [];
  let replies: Reply[] = [];
  const { server, url } = await startServer(() => replies, seen);

  try {
    const home = join(root, 'vibe-home');
    const store = join(home, 'mistty-hub', 'mistty-ledger');
    const session = join(root, 'session');
    const table = { '<server>': url, '<closed>': await closedUrl(), '<transcript>': session };
    const fixture = substitute(JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')), table) as Fixture;
    const env: NodeJS.ProcessEnv = { ...process.env };

    delete env.MISTTY_LEDGER_URL;
    delete env.PLUGIN_DATA;
    Object.assign(env, { VIBE_HOME: home, VIBE_TEST_DISABLE_KEYRING: '1' }, fixture.env);

    mkdirSync(store, { recursive: true });

    if (undefined !== fixture.config) {
      writeFileSync(join(store, 'config.json'), JSON.stringify(fixture.config), 'utf8');
    }

    const journal = join(session, 'journal');
    const record = { type: 'projection_advanced', payload: { snapshot: { history: { entries: fixture.journal ?? [] } } } };

    mkdirSync(journal, { recursive: true });
    writeFileSync(join(journal, '0000000000000001.jsonl'), `${JSON.stringify(record)}\n`, 'utf8');

    const stateFile = join(store, 'sessions', 's1.json');

    if (undefined !== fixture.state_text) {
      mkdirSync(join(store, 'sessions'), { recursive: true });
      writeFileSync(stateFile, fixture.state_text, 'utf8');
    }

    replies = fixture.replies ?? [];

    for (const [ index, step ] of fixture.steps.entries()) {
      const where = `${name} step ${index + 1}`;

      seen.length = 0;
      const input = 'string' === typeof step.raw ? step.raw : JSON.stringify(step.event);
      const done = await runEntry(input, env);
      const expect = step.expect;

      assert.equal(done.status, expect.exit_code, `${where}: ${done.stderr}`);
      assert.equal(done.stdout, expect.stdout, where);
      assert.equal(existsSync(stateFile) ? readFileSync(stateFile, 'utf8') : null, expect.state_text, where);
      assert.deepStrictEqual(seen.map((item, at) => seenView(item, expect.requests[at])), expect.requests, where);
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
};

for (const name of readdirSync(FIXTURES).filter(file => file.endsWith('.json')).sort()) {
  test(`ledger fixture ${name}`, () => runFixture(name));
}
