/**
 * Read the session transcript that `transcript_path` points at. Since 3.1.5
 * it is the session's storage root: the harness keeps its durable journal
 * under journal/<sequence>.jsonl, and projection records carry the public
 * history (message entries with role and text blocks). Token counts are
 * estimated from the transcript's bytes; there is no exact count.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CHARS_PER_TOKEN } from '../constants/ledger.ts';
import type { MessagePart } from '../types/ledger.ts';
import { expandUser, pyDecode, pySplitLines, pyStrip } from '../utils/py.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** True when the path names the given kind; a missing path is neither. */
const isKind = (path: string, kind: 'file' | 'dir'): boolean => {
  try {
    const stat = statSync(path);

    return 'file' === kind ? stat.isFile() : stat.isDirectory();
  } catch {
    return false;
  }
};

/** The journal files: the path itself when it is a file, else journal/*.jsonl in order. */
const journalFiles = (transcriptPath: string): string[] => {
  if (!transcriptPath) {
    return [];
  }

  const path = expandUser(transcriptPath);

  if (isKind(path, 'file')) {
    return [ path ];
  }

  const journal = join(path, 'journal');

  if (!isKind(journal, 'dir')) {
    return [];
  }

  return readdirSync(journal)
    .filter(name => name.endsWith('.jsonl'))
    .map(name => join(journal, name))
    .sort();
};

/** The text and tool markers of one content block. */
const blockParts = (block: unknown, role: string, found: MessagePart[]): void => {
  if (!isRecord(block)) {
    return;
  }

  const text = block.text;

  if ('string' === typeof text && '' !== pyStrip(text)) {
    found.push([ role, text, '' ]);
  }

  const calls = block.tool_calls;

  if (!Array.isArray(calls)) {
    return;
  }

  for (const call of calls) {
    const fn = isRecord(call) ? call.function : null;
    const name = isRecord(fn) ? fn.name : null;

    if ('string' === typeof name && '' !== name) {
      found.push([ role, '', `[calls ${name}]` ]);
    }
  }
};

/** Collects (role, text, tool marker) parts from any nested message object. */
const messageBlocks = (node: unknown, found: MessagePart[]): void => {
  if (Array.isArray(node)) {
    for (const item of node) {
      messageBlocks(item, found);
    }

    return;
  }

  if (!isRecord(node)) {
    return;
  }

  if ('message' === node.type && Array.isArray(node.content)) {
    const role = 'string' === typeof node.role ? node.role : '';

    for (const block of node.content) {
      blockParts(block, role, found);
    }
  }

  for (const value of Object.values(node)) {
    messageBlocks(value, found);
  }
};

/** Every (role, text, tool marker) the journal's messages hold, in order. */
export const transcriptMessages = (transcriptPath: string): MessagePart[] => {
  const found: MessagePart[] = [];

  for (const journal of journalFiles(transcriptPath)) {
    let bytes: Buffer;

    try {
      bytes = readFileSync(journal);
    } catch {
      continue;
    }

    // Bad UTF-8 throws here, as the Python twin's read_text does.
    for (const raw of pySplitLines(pyDecode(bytes))) {
      const line = pyStrip(raw);

      if ('' === line) {
        continue;
      }

      let record: unknown;

      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }

      messageBlocks(record, found);
    }
  }

  return found;
};

/** The estimated history size: transcript bytes over chars per token. */
export const estimateTokens = (transcriptPath: string): number => {
  const size = transcriptMessages(transcriptPath)
    .reduce((total, [ , text, marker ]) => total + Buffer.byteLength(text || marker, 'utf8'), 0);

  return Math.floor(size / CHARS_PER_TOKEN);
};

const render = (messages: MessagePart[]): string => {
  const blocks: string[] = [];

  for (const [ role, text, marker ] of messages) {
    if ('system' === role) {
      continue;
    }

    const parts = [ pyStrip(text), marker ].filter(part => '' !== part);

    if (0 < parts.length) {
      blocks.push(`### ${role || 'message'}\n${parts.join('\n')}`);
    }
  }

  return blocks.join('\n\n');
};

/**
 * The current turn's transcript: from the last user message on, plus the
 * final answer (the journal records it only after the post_agent hooks ran).
 */
export const turnTranscript = (transcriptPath: string, responseText: string): string => {
  const messages = transcriptMessages(transcriptPath);
  let start = 0;

  messages.forEach(([ role ], index) => {
    if ('user' === role) {
      start = index;
    }
  });

  const turn = messages.slice(start);

  if ('' !== pyStrip(responseText)) {
    turn.push([ 'assistant', responseText, '' ]);
  }

  return render(turn);
};
