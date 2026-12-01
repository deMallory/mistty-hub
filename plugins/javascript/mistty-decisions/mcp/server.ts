/**
 * The `decision_log` tool, as a stdio MCP server. Node builtins only. The
 * TypeScript twin of plugins/python/mistty-decisions/mcp/server.py: same
 * JSON-RPC answers, same tool, same description word for word.
 *
 * Vibe starts one server per session, a child included, and gives it nothing
 * about the session but PLUGIN_DATA, which is `.../plugins/data/<session_id>/
 * <plugin>`. The session id is read off that path: a convention of Vibe 3.1.4,
 * not a contract. The model sees the tool as `mcp_decisions.decision_log`.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pyJson } from '../_shared/py-json.ts';
import { NOT_SAVED } from '../constants/verdicts.ts';
import { DecisionError, decisionsRoot, write } from '../lib/decision-store.ts';
import { isRecord } from '../utils/is-record.ts';

/** The tool description, read once beside this file like the Python twin does. */
const DESCRIPTION = fs.readFileSync(new URL('./decision_log.md', import.meta.url), 'utf8').trim();

/** The one tool the server offers. */
const TOOL = {
  name: 'decision_log',
  description: DESCRIPTION,
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: [ 'irreversible', 'direction' ] },
      summary: { type: 'string', description: 'One line.' },
      evidence: { type: 'array', items: { type: 'string' }, description: 'Up to 3: file:line, issue, commit or URL.' },
      rejected: { type: 'string', description: 'The option not taken.' },
      undo: { type: 'string', description: 'How to undo it.' },
    },
    required: [ 'kind', 'summary' ],
  },
};

/** Python's repr of the tool name in the unknown-tool error. */
const pyToolRepr = (value: unknown): string => {
  if ('string' === typeof value) {
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`;
  }

  return String(value);
};

/** The session id off PLUGIN_DATA's parent folder, or null without PLUGIN_DATA. */
const sessionId = (): string | null => {
  const data = process.env.PLUGIN_DATA;

  if (!data) {
    return null;
  }

  return path.basename(path.dirname(data)) || null;
};

/** A tool result the model reads as an error. */
const errorResult = (text: string): Record<string, unknown> => ({
  content: [ { type: 'text', text } ],
  isError: true,
});

/** One tools/call: write the line, or refuse with the text the Python twin sends. */
const call = (params: Record<string, unknown>): Record<string, unknown> => {
  if ('decision_log' !== params.name) {
    return errorResult(`Unknown tool ${pyToolRepr(params.name)}.`);
  }

  const session = sessionId();

  if (null === session) {
    return errorResult(`${NOT_SAVED}the call has no session id.`);
  }

  try {
    const result = write(decisionsRoot(process.env.VIBE_HOME), session, params.arguments);

    return { content: [ { type: 'text', text: pyJson(result) } ], structuredContent: result };
  } catch (error) {
    if (error instanceof DecisionError) {
      // str(error) in Python is the message alone, without the class name.
      return errorResult(error.message);
    }

    if (error instanceof Error) {
      return errorResult(`${NOT_SAVED}${error.message}`);
    }

    throw error;
  }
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
      serverInfo: { name: 'mistty-decisions', version: '0.1.0' },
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
