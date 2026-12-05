/**
 * Ledger hook and engine tests, the twin of plugins/python/mistty-ledger/tests/test_ledger.py.
 *
 * Hooks are proved by piping a JSON event into the real entry with node; the
 * ledger model call goes to a fake server over HTTP. Run from the plugin
 * folder: node --test
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODEL } from '../constants/ledger.ts';
import { loadConfig } from '../lib/config.ts';
import { effectiveThreshold, renderInjection, selectEntries, writeTurnEntry } from '../lib/ledger.ts';
import { loadState } from '../lib/store.ts';
import { estimateTokens, turnTranscript } from '../lib/transcript.ts';
import type { LedgerState } from '../types/ledger.ts';

const ENTRY = fileURLToPath(new URL('../hooks/ledger-turn.ts', import.meta.url));

const WRITER_REPLY = JSON.stringify({
  summary: 'Fixed the off-by-one in the parser.',
  file_paths: [ 'src/parser.py', 'invented.py' ],
  tool_names: [ 'edit' ],
});
const SELECTOR_REPLY = JSON.stringify({ turn_indices: [ 1 ], file_paths: [] });

type Message = Record<string, unknown>;

const userMessage = (text: string): Message => ({ type: 'message', role: 'user', content: [ { type: 'text', text } ] });

const assistantMessage = (text: string, tool?: string): Message => {
  const blocks: unknown[] = [ { type: 'text', text } ];

  if (tool) {
    blocks.push({ tool_calls: [ { function: { name: tool } } ] });
  }

  return { type: 'message', role: 'assistant', content: blocks };
};

/** One temp home, store and session folder per test. */
class Case {
  readonly root = mkdtempSync(join(tmpdir(), 'mistty-ledger-'));
  readonly home = join(this.root, 'vibe-home');
  readonly store = join(this.home, 'mistty-hub', 'mistty-ledger');
  readonly sessionDir = join(this.root, 'unified', 's1');
  readonly journal = join(this.sessionDir, 'journal', '0000000000000001.jsonl');
  readonly env: NodeJS.ProcessEnv = { ...process.env, VIBE_HOME: this.home, VIBE_TEST_DISABLE_KEYRING: '1' };

  constructor() {
    mkdirSync(join(this.sessionDir, 'journal'), { recursive: true });
    delete this.env.MISTTY_LEDGER_URL;
    delete this.env.PLUGIN_DATA;
  }

  writeJournal(...messages: Message[]): void {
    const record = { type: 'projection_advanced', payload: { snapshot: { history: { entries: messages } } } };

    writeFileSync(this.journal, `${JSON.stringify(record)}\n`, 'utf8');
  }

  configure(values: Record<string, unknown>): void {
    mkdirSync(this.store, { recursive: true });
    writeFileSync(join(this.store, 'config.json'), JSON.stringify(values), 'utf8');
  }

  event(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      hook_event_name: name,
      session_id: 's1',
      parent_session_id: null,
      transcript_path: this.sessionDir,
      cwd: join(this.root, 'repo'),
      agent_name: 'default',
      turn_id: 'turn-1',
      ...extra,
    };
  }

  state(): LedgerState {
    return loadState(this.store, 's1');
  }

  runHook(event: unknown, url?: string, extraEnv: Record<string, string> = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
    const env = { ...this.env, ...extraEnv };

    if (url) {
      env.MISTTY_LEDGER_URL = url;
    }

    return new Promise((resolve, reject) => {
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
      child.stdin.end(JSON.stringify(event));
    });
  }

  cleanup(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}

let current: Case;

beforeEach(() => {
  current = new Case();
});

afterEach(() => {
  current.cleanup();
});

describe('config', () => {
  test('no config and no env is off', () => {
    assert.equal(loadConfig(current.store, undefined), null);
  });

  test('env url overrides config', () => {
    current.configure({ url: 'http://config.invalid/v1/chat/completions', model: 'm' });
    assert.equal(loadConfig(current.store, undefined)?.url, 'http://config.invalid/v1/chat/completions');
    assert.equal(loadConfig(current.store, 'http://env.invalid/v1/chat/completions')?.url, 'http://env.invalid/v1/chat/completions');
  });

  test('env url alone turns the ledger on with the default model', () => {
    const config = loadConfig(current.store, 'http://env.invalid/v1/chat/completions');

    assert.equal(config?.url, 'http://env.invalid/v1/chat/completions');
    assert.equal(config?.model, DEFAULT_MODEL);
  });

  test('config url without model uses the default model', () => {
    current.configure({ url: 'http://config.invalid/v1/chat/completions' });
    assert.equal(loadConfig(current.store, undefined)?.model, DEFAULT_MODEL);
  });
});

describe('transcript', () => {
  test('estimate and turn transcript', () => {
    current.writeJournal(
      userMessage('first question'),
      assistantMessage('first answer'),
      userMessage('second question'),
      assistantMessage('working', 'file_system.read_file'),
    );
    const text = turnTranscript(current.sessionDir, 'final answer');

    assert.ok(text.includes('second question'));
    assert.ok(text.includes('[calls file_system.read_file]'));
    assert.ok(text.includes('final answer'));
    assert.ok(!text.includes('first question'));
    assert.ok(0 < estimateTokens(current.sessionDir));
  });

  test('missing transcript is empty', () => {
    assert.equal(estimateTokens(join(current.sessionDir, 'nope')), 0);
    assert.equal(turnTranscript('', 'only the answer'), '### assistant\nonly the answer');
  });
});

describe('engine', () => {
  test('effective threshold clamps to the window', () => {
    assert.equal(effectiveThreshold(50_000, 0.5, 128_000), 50_000);
    assert.equal(effectiveThreshold(50_000, 0.5, 10_000), 5_000);
  });

  test('write entry pins paths to the transcript', async () => {
    const entry = await writeTurnEntry({
      complete: async () => WRITER_REPLY,
      turnIndex: 1,
      turnId: 'turn-1',
      transcript: 'edited src/parser.py and ran tests',
      workingDirectory: '/repo',
      tokens: 10,
      maxTranscriptBytes: 100_000,
    });

    assert.equal(entry?.summary, 'Fixed the off-by-one in the parser.');
    assert.deepStrictEqual(entry?.file_paths, [ 'src/parser.py' ]);
    assert.deepStrictEqual(entry?.tool_names, [ 'edit' ]);
  });

  test('write entry survives a model failure', async () => {
    const entry = await writeTurnEntry({
      complete: async () => {
        throw new Error('server down');
      },
      turnIndex: 1,
      turnId: 't',
      transcript: 'x',
      workingDirectory: null,
      tokens: 1,
      maxTranscriptBytes: 100,
    });

    assert.equal(entry, null);
  });

  test('a small ledger selects all without a call', async () => {
    const entries = [ 1, 2 ].map(index => ({ index, summary: `turn ${index}`, file_paths: [] }));
    const chosen = await selectEntries({
      complete: async () => assert.fail('no model call expected'),
      requestText: 'anything',
      entries,
    });

    assert.deepStrictEqual(chosen.map(entry => entry.index), [ 1, 2 ]);
  });

  test('the selector falls back to keyword rank on a bad reply', async () => {
    const entries = [
      { index: 1, summary: 'renamed the parser module', file_paths: [] },
      { index: 2, summary: 'adjusted the theme colors', file_paths: [] },
      { index: 3, summary: 'touched the parser again', file_paths: [] },
      { index: 4, summary: 'unrelated housekeeping', file_paths: [] },
    ];
    const chosen = await selectEntries({ complete: async () => 'not json at all', requestText: 'parser rename follow-up', entries });

    // Ties break by recency: the most recent matching turn leads.
    assert.deepStrictEqual(chosen.map(entry => entry.index), [ 3, 1 ]);
  });

  test('render injection respects the budget', () => {
    const entries = [
      { index: 1, summary: 'x'.repeat(100), file_paths: [ 'a.py' ] },
      { index: 2, summary: 'y'.repeat(100), file_paths: [] },
    ];
    const block = renderInjection(entries, 150);

    assert.ok(null !== block && 150 >= block.length);
    assert.ok(block.includes('turn 1'));
    assert.equal(renderInjection(entries, 0), null);
  });
});

describe('hook', () => {
  let server: Server;
  let url: string;
  let replies: [ string, string ][];
  let seen: [ unknown, string | null ][];

  beforeEach(async () => {
    replies = [ [ 'ledger entry', WRITER_REPLY ], [ 'Select the', SELECTOR_REPLY ] ];
    seen = [];
    server = createServer((request, response) => {
      let text = '';

      request.on('data', chunk => {
        text += String(chunk);
      });
      request.on('end', () => {
        const body = JSON.parse(text) as { model?: unknown; messages: { content: string }[] };
        const prompt = body.messages[0]?.content ?? '';
        const auth = request.headers.authorization;

        seen.push([ body.model, 'string' === typeof auth ? auth : null ]);
        const content = replies.find(([ needle ]) => prompt.includes(needle))?.[1] ?? 'not json';

        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ choices: [ { message: { role: 'assistant', content } } ] }));
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`;
    // The model comes from config; the url from MISTTY_LEDGER_URL. A low
    // threshold keeps the journal small: 2k chars estimate ~500 tokens.
    current.configure({ model: 'fake-ledger-model', threshold_tokens: 100 });
    current.writeJournal(
      userMessage(`please fix the parser in src/parser.py ${'x'.repeat(2_000)}`),
      assistantMessage(`working ${'y'.repeat(2_000)}`, 'file_system.edit'),
    );
  });

  afterEach(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const fixEvent = (): Record<string, unknown> => current.event('post_agent', { response_text: 'Fixed the off-by-one in src/parser.py.' });

  test('post_agent writes, then pre_agent recalls', async () => {
    const written = await current.runHook(fixEvent(), url);

    assert.equal(written.status, 0, written.stderr);
    assert.equal(written.stdout, '');
    const state = current.state();

    assert.equal(state.active, true);
    assert.equal(state.entries.length, 1);
    assert.deepStrictEqual(state.entries[0], {
      index: 1,
      turn_id: 'turn-1',
      summary: 'Fixed the off-by-one in the parser.',
      file_paths: [ 'src/parser.py' ],
      tool_names: [ 'edit' ],
      tokens: (state.entries[0] as { tokens: number }).tokens,
    });

    const recalled = await current.runHook(current.event('pre_agent', { prompt: 'tell me about the parser fix' }), url);

    assert.equal(recalled.status, 0, recalled.stderr);
    const context = (JSON.parse(recalled.stdout) as { hook_specific_output: { additional_context: string } })
      .hook_specific_output.additional_context;

    assert.ok(context.includes('Session ledger'));
    assert.ok(context.includes('Fixed the off-by-one in the parser.'));
  });

  test('below the threshold: no model call, no output', async () => {
    current.writeJournal(userMessage('hi'), assistantMessage('hello'));

    for (const event of [ current.event('post_agent', { response_text: 'hello' }), current.event('pre_agent', { prompt: 'hi again' }) ]) {
      const result = await current.runHook(event, url);

      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, '');
    }

    assert.deepStrictEqual(current.state().entries, []);
    assert.equal(current.state().active, false);
    assert.deepStrictEqual(seen, []);
  });

  test('no endpoint: notices once, then silent', async () => {
    const first = await current.runHook(current.event('pre_agent', { prompt: 'hello' }));

    assert.equal(first.status, 0, first.stderr);
    const notice = (JSON.parse(first.stdout) as { system_message: string }).system_message;

    assert.ok(notice.includes('ledger off'));
    assert.ok(notice.includes('MISTTY_LEDGER_URL'));
    // Names only the missing piece, and the config path relative to the store root.
    assert.ok(notice.includes('no endpoint configured'));
    assert.ok(notice.includes('config.json'));
    assert.ok(!notice.includes(current.home));
    assert.ok(!notice.includes(sep));

    const second = await current.runHook(current.event('pre_agent', { prompt: 'hello again' }));

    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout, '');

    const written = await current.runHook(current.event('post_agent', { response_text: 'hi' }));

    assert.equal(written.status, 0, written.stderr);
    assert.equal(written.stdout, '');
    assert.deepStrictEqual(current.state().entries, []);
  });

  test('subagent and other events are silent', async () => {
    const sub = { ...current.event('post_agent', { response_text: 'x' }), parent_session_id: 'parent-1' };

    for (const event of [ sub, current.event('pre_tool', { tool_name: 'file_system.bash' }) ]) {
      const result = await current.runHook(event, url);

      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, '');
    }

    assert.deepStrictEqual(seen, []);
  });

  test('a model failure writes nothing and still exits 0', async () => {
    replies = [ [ 'ledger entry', 'not json' ] ];
    const result = await current.runHook(fixEvent(), url);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.deepStrictEqual(current.state().entries, []);
  });

  test('config file without env', async () => {
    current.configure({ url, model: 'fake-ledger-model', threshold_tokens: 100 });
    const result = await current.runHook(fixEvent());

    assert.equal(result.status, 0, result.stderr);
    assert.equal(current.state().entries.length, 1);
  });

  test('an unreachable endpoint falls back with its key', async () => {
    const probe = createNetServer();

    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    const closed = `http://127.0.0.1:${(probe.address() as AddressInfo).port}/v1/chat/completions`;

    await new Promise<void>(resolve => probe.close(() => resolve()));
    current.configure({
      url: closed,
      model: 'local-model',
      threshold_tokens: 100,
      fallback: { url, model: 'cloud-model', api_key_env_var: 'LEDGER_TEST_KEY' },
    });

    const result = await current.runHook(fixEvent(), undefined, { LEDGER_TEST_KEY: 'test-key' });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(current.state().entries.length, 1);
    assert.deepStrictEqual(seen, [ [ 'cloud-model', 'Bearer test-key' ] ]);
  });

  test('a reachable endpoint never calls the fallback', async () => {
    current.configure({ url, model: 'local-model', threshold_tokens: 100, fallback: { url, model: 'cloud-model' } });

    const result = await current.runHook(fixEvent());

    assert.equal(result.status, 0, result.stderr);
    assert.equal(current.state().entries.length, 1);
    assert.deepStrictEqual(seen, [ [ 'local-model', null ] ]);
  });
});
