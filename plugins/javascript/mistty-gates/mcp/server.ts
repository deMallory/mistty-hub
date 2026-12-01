/**
 * The `mistty_mode` tool, as a stdio MCP server. Node builtins only. The
 * TypeScript twin of plugins/python/mistty-gates/mcp/server.py: same
 * JSON-RPC answers, same tool, same description word for word.
 *
 * Vibe runs a plugin's MCP server in the session's read-only copy of the
 * plugin and gives it nothing about the session but PLUGIN_DATA
 * (`.../plugins/data/<session_id>/<plugin>`). The mode-banner hook therefore
 * writes the session folder to $PLUGIN_DATA/session-folder on every pre_agent
 * turn, and this server reads that file: it loads the gate state for that
 * folder and answers with the mode the gate hook enforces there. No state
 * file means off; no session folder yet means unknown, never off. The server
 * has no code path that writes state, so the model cannot open its own gate
 * through it. The model sees the tool as `mcp_gates.mistty_mode`.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pyJson } from '../_shared/py-json.ts';
import { StateStore, stateHome } from '../lib/state.ts';

/** True when the value is a plain JSON object. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** The tool description, read once beside this file like the Python twin does. */
const DESCRIPTION = fs.readFileSync(new URL('./mode.md', import.meta.url), 'utf8').trim();

/** The one tool the server offers. */
const TOOL = {
  name: 'mistty_mode',
  description: DESCRIPTION,
  inputSchema: { type: 'object', properties: {} },
};

/** Python's repr of the tool name in the unknown-tool error. */
const pyToolRepr = (value: unknown): string => {
  if (undefined === value || null === value) {
    return 'None';
  }

  if ('string' === typeof value) {
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`;
  }

  return String(value);
};

/** The folder the mode-banner hook recorded for this session, or null. */
const sessionFolder = (): string | null => {
  const data = process.env.PLUGIN_DATA;

  if (!data) {
    return null;
  }

  try {
    const text = fs.readFileSync(path.join(data, 'session-folder'), 'utf8').trim();

    return '' === text ? null : text;
  } catch {
    return null;
  }
};

/** A tool result the model reads as an error. */
const errorResult = (text: string): Record<string, unknown> => ({
  content: [ { type: 'text', text } ],
  isError: true,
});

/** One tools/call: the mode for the recorded folder. Arguments are ignored on purpose. */
const call = (params: Record<string, unknown>): Record<string, unknown> => {
  if ('mistty_mode' !== params.name) {
    return errorResult(`Unknown tool ${pyToolRepr(params.name)}.`);
  }

  // The tool takes no arguments and never sets a mode: only mistty-gov writes state.
  const folder = sessionFolder();
  let result: Record<string, unknown>;

  if (null === folder) {
    result = { mode: 'unknown', reason: 'no session folder recorded yet; the mode banner writes it on the first turn' };
  } else {
    const store = new StateStore({ home: stateHome(process.env.VIBE_HOME) });
    const state = store.load(folder);

    result = { mode: null === state ? 'off' : state.gate.mode };
  }

  return { content: [ { type: 'text', text: pyJson(result) } ], structuredContent: result };
};

/** One JSON-RPC request: the reply, or null for a notification. */
const handle = (request: Record<string, unknown>): Record<string, unknown> | null => {
  const method = request.method;
  const id = request.id;

  if (undefined === id || null === id) {
    return null;
  }

  const params = isRecord(request.params) ? request.params : {};
  let result: Record<string, unknown>;

  switch (method) {
  case 'initialize':
    result = {
      protocolVersion: undefined === params.protocolVersion ? '2025-06-18' : params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'mistty-gates', version: '0.1.0' },
    };
    break;
  case 'tools/list':
    result = { tools: [ TOOL ] };
    break;
  case 'tools/call':
    result = call(params);
    break;
  case 'ping':
    result = {};
    break;
  default:
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${String(method)}` } };
  }

  return { jsonrpc: '2.0', id, result };
};

/** Reads stdin line by line and answers every request, skipping bad lines. */
const main = async (): Promise<void> => {
  const lines = readline.createInterface({ input: process.stdin });

  for await (const line of lines) {
    let request: unknown;

    try {
      request = JSON.parse(line);
    } catch {
      continue;
    }

    if (!isRecord(request)) {
      continue;
    }

    const reply = handle(request);

    if (null !== reply) {
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    }
  }
};

await main();
