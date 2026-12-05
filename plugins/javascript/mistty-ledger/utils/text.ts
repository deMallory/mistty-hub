/**
 * Pure text helpers of the ledger: the byte cut for a turn too big for the
 * ledger model, the lenient JSON reply parser and repo-relative paths.
 */

import { sep } from 'node:path';
import { CUT_MARKER } from '../constants/ledger.ts';

const CONTINUATION_MASK = 0xc0;
const CONTINUATION = 0x80;
const LEAD_2 = 0xc0;
const LEAD_3 = 0xe0;
const LEAD_4 = 0xf0;
const LEAD_MASK_3 = 0xf0;
const LEAD_MASK_4 = 0xf8;
const THREE_BYTES = 3;
const MAX_SEQUENCE = 4;

const isContinuation = (byte: number): boolean => CONTINUATION === (byte & CONTINUATION_MASK);

/** The byte length of the sequence a lead byte opens. */
const sequenceLength = (lead: number): number => {
  if (LEAD_4 === (lead & LEAD_MASK_4)) {
    return MAX_SEQUENCE;
  }

  if (LEAD_3 === (lead & LEAD_MASK_3)) {
    return THREE_BYTES;
  }

  return LEAD_2 === (lead & LEAD_3) ? 2 : 1;
};

/** The head bytes without a character split at the end, like decode(errors="ignore"). */
const wholeHead = (data: Buffer): Buffer => {
  for (let back = 1; back <= Math.min(MAX_SEQUENCE, data.length); back += 1) {
    const byte = data[data.length - back] ?? 0;

    if (!isContinuation(byte)) {
      return sequenceLength(byte) > back ? data.subarray(0, data.length - back) : data;
    }
  }

  return data;
};

/** The tail bytes without a character split at the start. */
const wholeTail = (data: Buffer): Buffer => {
  let start = 0;

  while (start < data.length && isContinuation(data[start] ?? 0)) {
    start += 1;
  }

  return data.subarray(start);
};

/**
 * Cut on bytes so a turn too big for the ledger model keeps its head and
 * tail; a character split at either edge is dropped.
 */
export const cutMiddle = (transcript: string, maxBytes: number): string => {
  const data = Buffer.from(transcript, 'utf8');
  const kept = Math.max(maxBytes - Buffer.byteLength(CUT_MARKER, 'utf8'), 0);
  const head = Math.floor(kept / 2);
  const tail = kept - head;
  // data[len(data) - tail:] with Python's slice rules: a negative start counts from the end.
  const start = data.length - tail;
  const tailBytes = data.subarray(0 > start ? Math.max(data.length + start, 0) : start);

  return wholeHead(data.subarray(0, head)).toString('utf8') + CUT_MARKER + wholeTail(tailBytes).toString('utf8');
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** The reply as a JSON object holding every required key: whole, else its first {...} span. */
export const parseJsonObject = (content: string, required: string[]): Record<string, unknown> | null => {
  const span = /\{[\s\S]*\}/.exec(content);

  for (const candidate of [ content, span?.[0] ]) {
    if (undefined === candidate) {
      continue;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }

    if (isRecord(parsed) && required.every(key => key in parsed)) {
      return parsed;
    }
  }

  return null;
};

/** A path under the working directory, repo-relative; any other path stays as is. */
export const repoRelative = (path: string, workingDirectory: string | null): string => {
  if (!workingDirectory) {
    return path;
  }

  let root = workingDirectory;

  while (root.endsWith(sep)) {
    root = root.slice(0, -1);
  }

  const prefix = root + sep;

  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
};
