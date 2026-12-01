/**
 * The record contract shared by the store, the CLI and the tests: one memory
 * record in the field order the JSONL log keeps.
 */

/** One memory record, in the field order the JSONL log keeps. */
export interface MemoryRecord {
  key: string;
  type: string;
  scope: string;
  subject: string;
  statement: string;
  why: string;
  how_to_apply: string;
  status: string;
  valid_from: string;
  valid_to: string | null;
  superseded_by: string | null;
  contested_with: string | null;
  content_hash: string;
  source: { origin: string };
  seen_count: number;
  last_seen: string;
  [field: string]: unknown;
}
