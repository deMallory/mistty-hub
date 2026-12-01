/**
 * The theme_patcher tools, as a stdio MCP server. Node builtins only. The
 * TypeScript twin of plugins/python/mistty-theme-patcher/mcp/server.py: same
 * tools, same descriptions, same replies.
 *
 * Vibe starts one server per session and injects PLUGIN_ROOT. The tools wrap
 * bin/patcher.ts: list_themes reads the compiled theme table of the installed
 * vibe-rs, patch_theme overwrites one built-in row with a bundled theme, and
 * restore_themes puts the backup back. The model sees the tools as
 * mcp_theme_patcher.<tool>.
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { pyRepr } from '../utils/bytes.ts';
import { pyJson } from '../utils/py-json.ts';

/** The plugin root: PLUGIN_ROOT when Vibe injects it, else this file's parent. */
const ROOT = process.env.PLUGIN_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The three tools, with the Python twin's descriptions word for word. */
const TOOLS = [
  {
    name: 'list_themes',
    description: [
      'List the theme table compiled into the installed vibe-rs binary: each entry has name (padding stripped),',
      'stored (raw bytes as stored, with \\u0001 padding), dark, and the 19 slot colors as hex.',
    ].join(' '),
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'patch_theme',
    description: [
      'Overwrite one built-in theme row in vibe-rs with a bundled theme. theme is a key of lib/themes.json',
      '(al-paper, al-pit, amber, amber-dark); victim is a current theme name from list_themes. The name is padded',
      'with U+0001 to the victim\'s exact byte length, so no pointer changes and a running Vibe resolves the new',
      'name. Backs up the binary once, re-signs ad hoc, and launch-checks it. Restart Vibe for the colors to repaint.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        theme: { type: 'string', enum: [ 'al-paper', 'al-pit', 'amber', 'amber-dark' ] },
        victim: { type: 'string', description: 'Current built-in theme to overwrite.' },
      },
      required: [ 'theme', 'victim' ],
    },
  },
  {
    name: 'restore_themes',
    description: 'Restore vibe-rs from the backup the first patch wrote.',
    inputSchema: { type: 'object', properties: {} },
  },
];

/** True when the value is a plain JSON object. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** Python's repr of a tool or method name in the unknown-name errors. */
const pyToolRepr = (value: unknown): string => {
  if ('string' === typeof value) {
    return pyRepr(value);
  }

  if (undefined === value || null === value) {
    return 'None';
  }

  return String(value);
};

/** One string argument the way Python's args.get(key, '') yields it. */
const argString = (value: unknown): string => ('string' === typeof value ? value : '');

/** The CLI's exit status and trimmed output, like subprocess.run(text=True). */
interface RunResult {
  exit: number | null;
  stdout: string;
  stderr: string;
}

/** Run the CLI twin of lib/patcher.py with argv; stdout and stderr stripped. */
const runPatcher = (argv: string[]): RunResult => {
  const done = spawnSync(process.execPath, [ path.join(ROOT, 'bin', 'patcher.ts'), ...argv ], { encoding: 'utf8' });

  return { exit: done.status, stdout: done.stdout.trim(), stderr: done.stderr.trim() };
};

/** A tool result the model reads as an error, Python's error_result. */
const errorResult = (text: string): Record<string, unknown> => ({
  content: [ { type: 'text', text } ],
  isError: true,
});

/** A tool result, Python's ok: pyJson text plus the structured content. */
const ok = (result: unknown): Record<string, unknown> => ({
  content: [ { type: 'text', text: pyJson(result) } ],
  structuredContent: result,
});

/** One tools/call, dispatching on the tool name like the Python twin. */
const call = (params: Record<string, unknown>): Record<string, unknown> => {
  const name = params.name;
  const args = isRecord(params.arguments) ? params.arguments : {};

  if ('list_themes' === name) {
    const result = runPatcher([ '--list' ]);

    if (0 !== result.exit) {
      return errorResult(result.stderr || result.stdout);
    }

    const rows = JSON.parse(result.stdout) as unknown[];

    return ok({ themes: rows, count: rows.length });
  }

  if ('patch_theme' === name) {
    const result = runPatcher([ '--apply', argString(args.theme), '--victim', argString(args.victim) ]);

    if (0 !== result.exit) {
      return errorResult(result.stderr || result.stdout);
    }

    return ok({ applied: result.stdout });
  }

  if ('restore_themes' === name) {
    const result = runPatcher([ '--restore' ]);

    if (0 !== result.exit) {
      return errorResult(result.stderr || result.stdout);
    }

    return ok({ restored: result.stdout });
  }

  return errorResult(`Unknown tool ${pyToolRepr(name)}.`);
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
      serverInfo: { name: 'mistty-theme-patcher', version: '0.1.0' },
    };
    break;
  case 'tools/list':
    result = { tools: TOOLS };
    break;
  case 'tools/call':
    result = call(params);
    break;
  case 'ping':
    result = {};
    break;
  default:
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${pyToolRepr(method)}` } };
  }

  return { jsonrpc: '2.0', id, result };
};

/** Reads stdin line by line and answers every request, skipping bad lines. */
const main = async (): Promise<void> => {
  const lines = readline.createInterface({ input: process.stdin });

  for await (const line of lines) {
    if (!line.trim()) {
      continue;
    }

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
