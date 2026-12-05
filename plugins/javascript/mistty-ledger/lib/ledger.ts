/**
 * The ledger engine, the twin of the Python lib/ledger.py. One small model
 * writes one ledger entry per completed turn; above the token threshold a
 * selector picks the entries the next request depends on and they are
 * injected as turn context under a char budget. The selection is pinned to
 * the ledger's real entries, and a failed model call degrades to a
 * keyword-overlap ranking, never to nothing.
 */

import { FALLBACK_MAX_ENTRIES, SELECT_ALL_MAX_ENTRIES, WRITER_HEADER, selectorPrompt } from '../constants/ledger.ts';
import type { CompleteFn, LedgerEntry } from '../types/ledger.ts';
import { pyCompare, pyHead, pyKey, pyLen, pyStr, pyStrip } from '../utils/py.ts';
import { cutMiddle, parseJsonObject, repoRelative } from '../utils/text.ts';

const TOKEN = /[a-z0-9]+/g;

/** The threshold clamped to a fraction of the model's context window. */
export const effectiveThreshold = (thresholdTokens: number, contextWindowFraction: number, modelContextWindow: number): number =>
  Math.min(thresholdTokens, Math.trunc(modelContextWindow * contextWindowFraction));

/** One finished turn, as the writer needs it. */
interface TurnInput {
  complete: CompleteFn;
  turnIndex: number;
  turnId: string;
  transcript: string;
  workingDirectory: string | null;
  tokens: number;
  maxTranscriptBytes: number;
}

/** Writes one ledger entry for a completed turn. Any failure yields null and never breaks the turn. */
export const writeTurnEntry = async (turn: TurnInput): Promise<LedgerEntry | null> => {
  const { complete, transcript } = turn;

  if (!transcript) {
    return null;
  }

  const sent = Buffer.byteLength(transcript, 'utf8') > turn.maxTranscriptBytes
    ? cutMiddle(transcript, turn.maxTranscriptBytes)
    : transcript;
  let content: string;

  try {
    content = await complete(`${WRITER_HEADER}${sent}`);
  } catch {
    return null;
  }

  const output = parseJsonObject(content, [ 'summary' ]);
  const summary = output?.summary;

  if (!output || 'string' !== typeof summary || '' === pyStrip(summary)) {
    return null;
  }

  const filePaths = output.file_paths;
  const toolNames = output.tool_names;

  return {
    index: turn.turnIndex,
    turn_id: turn.turnId,
    summary: pyStrip(summary),
    // A path the model names that never appeared in the turn is dropped, not trusted.
    file_paths: Array.isArray(filePaths)
      ? filePaths
        .filter((path): path is string => 'string' === typeof path && transcript.includes(path))
        .map(path => repoRelative(path, turn.workingDirectory))
      : [],
    tool_names: Array.isArray(toolNames) ? toolNames.filter(name => 'string' === typeof name) : [],
    tokens: turn.tokens,
  };
};

/** The entry as one ledger line: turn number, summary, files. */
export const entryLine = (entry: LedgerEntry): string => {
  let line = `- turn ${pyStr('index' in entry ? entry.index : '?')}: ${pyStr('summary' in entry ? entry.summary : '')}`;
  const filePaths = entry.file_paths;

  if (Array.isArray(filePaths) && 0 < filePaths.length) {
    line += ` (files: ${filePaths.map(pyStr).join(', ')})`;
  }

  return line;
};

/** The words of an entry's summary and file paths, as the scorer sees them. */
const entryWords = (entry: LedgerEntry): string[] => {
  const filePaths = 'file_paths' in entry ? entry.file_paths : [];
  let paths: unknown[];

  if (Array.isArray(filePaths)) {
    paths = filePaths;
  } else if ('string' === typeof filePaths) {
    paths = [ ...filePaths ];
  } else if ('object' === typeof filePaths && null !== filePaths) {
    paths = Object.keys(filePaths);
  } else {
    throw new TypeError('file_paths is not iterable');
  }

  const words = [ pyStr('summary' in entry ? entry.summary : ''), ...paths ];

  if (!words.every(word => 'string' === typeof word)) {
    throw new TypeError('sequence item: expected str instance');
  }

  return words.join(' ').toLowerCase().match(TOKEN) ?? [];
};

/** (overlap score, entry) pairs, highest score first, ties broken by recency. */
const scoredEntries = (requestText: string, entries: LedgerEntry[]): [ number, LedgerEntry ][] => {
  const requestTokens = new Set(requestText.toLowerCase().match(TOKEN) ?? []);
  const scored = entries.map((entry): [ number, LedgerEntry ] => [
    new Set(entryWords(entry).filter(word => requestTokens.has(word))).size,
    entry,
  ]);
  const indexOf = (entry: LedgerEntry): unknown => ('index' in entry ? entry.index : 0);

  return scored.sort(([ scoreA, entryA ], [ scoreB, entryB ]) =>
    scoreB - scoreA || pyCompare(indexOf(entryB), indexOf(entryA)));
};

/** Selects the entries the next request depends on. */
interface SelectInput {
  complete: CompleteFn;
  requestText: string;
  entries: LedgerEntry[];
}

/**
 * The entries the next request depends on, pinned to the ledger's real
 * universe. A failed or malformed selector call degrades to a ranked
 * keyword-overlap fallback, never to an unbounded dump.
 */
export const selectEntries = async ({ complete, requestText, entries }: SelectInput): Promise<LedgerEntry[]> => {
  if (0 === entries.length) {
    return [];
  }

  if (entries.length <= SELECT_ALL_MAX_ENTRIES) {
    return [ ...entries ];
  }

  const scored = scoredEntries(requestText, entries);

  if (!scored[0]?.[0]) {
    // No word shared with any entry: the ledger has nothing to re-anchor.
    return [];
  }

  const prompt = selectorPrompt(requestText, entries.map(entryLine).join('\n'));
  let content: string;

  try {
    content = await complete(prompt);
  } catch {
    content = '';
  }

  const output = parseJsonObject(content, [ 'turn_indices' ]);
  const known = new Set(entries.map(entry => pyKey(entry.index)));

  if (null !== output) {
    const indices = output.turn_indices;

    if (Array.isArray(indices)) {
      const wanted = new Set(indices.map(pyKey));

      if ([ ...wanted ].every(key => known.has(key))) {
        const indexOf = (entry: LedgerEntry): unknown => ('index' in entry ? entry.index : 0);

        return entries
          .filter(entry => wanted.has(pyKey(entry.index)))
          .sort((a, b) => pyCompare(indexOf(a), indexOf(b)));
      }
    }
  }

  let overlapping = scored.filter(([ score ]) => 0 < score).map(([ , entry ]) => entry);

  if (0 === overlapping.length) {
    overlapping = scored.slice(0, FALLBACK_MAX_ENTRIES).map(([ , entry ]) => entry);
  }

  return overlapping.slice(0, FALLBACK_MAX_ENTRIES);
};

/**
 * The selected entries as a recap block under the budget, in code points:
 * entries are added until the budget is spent, a block that would exceed it
 * is hard-truncated, so the result is never longer than budgetChars.
 */
export const renderInjection = (chosen: LedgerEntry[], budgetChars: number): string | null => {
  const first = chosen[0];

  if (0 >= budgetChars || undefined === first) {
    return null;
  }

  const lines: string[] = [];
  let used = 0;

  for (const entry of chosen) {
    const line = entryLine(entry);
    const cost = pyLen(line) + (0 < lines.length ? 1 : 0);

    if (used + cost > budgetChars) {
      break;
    }

    lines.push(line);
    used += cost;
  }

  if (0 === lines.length) {
    return pyHead(entryLine(first), budgetChars);
  }

  return pyHead(lines.join('\n'), budgetChars);
};
