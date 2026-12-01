/**
 * arm64 Mach-O parsing for the theme patcher, ported from the Python twin's
 * parse_sections and Binary in lib/patcher.py: the section walk, VA to file
 * offset, row validation, the table scan, pooled name copies and the row
 * listing. Same scan order, same error strings; sys.exit(message) becomes a
 * thrown PatcherError.
 */

import {
  CMD_SIZE_OFFSET,
  COLOR_BYTES,
  COLOR_COUNT,
  LC_SEGMENT_64,
  MACH_HEADER_BYTES,
  MACH_O_MAGIC,
  MAX_COLOR_TAG,
  MAX_NAME_BYTES,
  MIN_TABLE_ROWS,
  NAME_FIELD_WIDTH,
  NCMDS_OFFSET,
  RGB_CHANNEL_COUNT,
  ROW_BYTES,
  ROW_COLORS_OFFSET,
  ROW_NAME_LEN_OFFSET,
  ROW_NAME_PTR_OFFSET,
  SCAN_STEP,
  SECT_ADDR_OFFSET,
  SECT_FILEOFF_OFFSET,
  SECT_SIZE_OFFSET,
  SECTION_BYTES,
  SEGMENT_COMMAND_BYTES,
  SEG_NAME_OFFSET,
  SEG_NSECTS_OFFSET,
} from '../constants/patcher.ts';
import type { RowInfo, Section } from '../types/patcher.ts';
import { hexByte, indexOfAll, NAME_RE, readU32, readU64 } from '../utils/bytes.ts';

/**
 * The one error the patcher reports on purpose: Python's sys.exit(message)
 * prints the message to stderr and exits 1, and bin/patcher.ts turns this
 * error into exactly that. It lives here because parseSections throws it;
 * lib/patcher.ts re-exports it.
 */
export class PatcherError extends Error {}

/** Throws the PatcherError a Python sys.exit(message) stands for. */
const fail = (message: string): never => {
  throw new PatcherError(message);
};

/** A null-padded load-command field, Python's rstrip(b'\0').decode(). */
const cstr = (data: Buffer, start: number, width: number): string => {
  let end = start + width;

  while (end > start && 0 === data[end - 1]) {
    end--;
  }

  return data.toString('utf8', start, end);
};

/** (segment, section, vaddr, size, file offset) for every section. */
export const parseSections = (data: Buffer): Section[] => {
  if (MACH_O_MAGIC !== readU32(data, 0)) {
    fail('not an arm64 little-endian Mach-O');
  }

  const sections: Section[] = [];
  const ncmds = readU32(data, NCMDS_OFFSET);
  let offset = MACH_HEADER_BYTES;

  for (let i = 0; i < ncmds; i++) {
    const cmd = readU32(data, offset);
    const size = readU32(data, offset + CMD_SIZE_OFFSET);

    if (LC_SEGMENT_64 === cmd) {
      const seg = cstr(data, offset + SEG_NAME_OFFSET, NAME_FIELD_WIDTH);
      const nsects = readU32(data, offset + SEG_NSECTS_OFFSET);
      let so = offset + SEGMENT_COMMAND_BYTES;

      for (let s = 0; s < nsects; s++) {
        sections.push({
          seg,
          name: cstr(data, so, NAME_FIELD_WIDTH),
          addr: readU64(data, so + SECT_ADDR_OFFSET),
          size: readU64(data, so + SECT_SIZE_OFFSET),
          offset: readU32(data, so + SECT_FILEOFF_OFFSET),
        });
        so += SECTION_BYTES;
      }
    }

    offset += size;
  }

  return sections;
};

/** In JS, $ also matches before a final line terminator; Python fullmatch does not. */
const LINE_END = /[\n\r\u2028\u2029]$/;

/** The whole string matching NAME_RE, like re.fullmatch. */
const fullmatch = (raw: string): boolean => NAME_RE.test(raw) && !LINE_END.test(raw);

/** One parsed binary: its sections plus the spans the table scan walks. */
export class Binary {
  readonly data: Buffer;
  readonly sections: Section[];
  readonly constSpans: [number, number][];
  readonly textSpans: [number, number][];

  constructor(data: Buffer) {
    this.data = Buffer.from(data);
    this.sections = parseSections(this.data);
    this.constSpans = this.sections
      .filter(s => '__const' === s.name && 0 < s.size)
      .map(s => [ s.offset, s.offset + s.size ] as [number, number]);
    this.textSpans = this.sections
      .filter(s => '__TEXT' === s.seg && 0 < s.size)
      .map(s => [ s.offset, s.offset + s.size ] as [number, number]);

    if (0 === this.constSpans.length) {
      fail('no __const sections');
    }
  }

  /** File offset of a virtual address, or null when no section covers it. */
  vaToFile(va: number): number | null {
    for (const s of this.sections) {
      if (s.addr <= va && va < s.addr + s.size) {
        return s.offset + (va - s.addr);
      }
    }

    return null;
  }

  /** The stored name at a row, or '' when it does not parse. */
  nameAt(row: number): string {
    const ptr = readU64(this.data, row + ROW_NAME_PTR_OFFSET);
    const length = readU64(this.data, row + ROW_NAME_LEN_OFFSET);
    const at = this.vaToFile(ptr);

    if (null === at || !(0 < length && MAX_NAME_BYTES > length)) {
      return '';
    }

    const raw = this.data.toString('latin1', at, at + length);

    return fullmatch(raw) ? raw : '';
  }

  /** Whether the 96 bytes at this offset look like a theme row. */
  validRow(row: number): boolean {
    if (!this.constSpans.some(([ lo, hi ]) => lo <= row && row + ROW_BYTES <= hi)) {
      return false;
    }

    if (1 < readU32(this.data, row)) {
      return false;
    }

    if (!this.nameAt(row)) {
      return false;
    }

    for (let i = 0; i < COLOR_COUNT; i++) {
      if (MAX_COLOR_TAG < this.data[row + ROW_COLORS_OFFSET + i * COLOR_BYTES]) {
        return false;
      }
    }

    return true;
  }

  /** Scan the __const sections for the theme table: name to row offset. */
  findTable(): Map<string, number> {
    for (const [ lo, hi ] of this.constSpans) {
      let row = lo;

      while (row + ROW_BYTES <= hi) {
        if (this.validRow(row) && this.validRow(row + ROW_BYTES)) {
          const names = new Map<string, number>();
          let probe = row;

          while (this.validRow(probe)) {
            names.set(this.nameAt(probe), probe);
            probe += ROW_BYTES;
          }

          probe = row - ROW_BYTES;

          while (this.validRow(probe)) {
            names.set(this.nameAt(probe), probe);
            probe -= ROW_BYTES;
          }

          if (MIN_TABLE_ROWS <= names.size) {
            return names;
          }
        }

        row += SCAN_STEP;
      }
    }

    return fail('could not locate the theme table in the __const sections');
  }

  /** File offsets of every pooled copy of name in __TEXT. */
  pooledCopies(name: Buffer): number[] {
    return indexOfAll(this.data, name)
      .filter(at => this.textSpans.some(([ lo, hi ]) => lo <= at && at < hi));
  }

  /** The 19 colors of a row as uppercase hex, bytes 1 to 3 of each color. */
  rowColors(row: number): string[] {
    const out: string[] = [];

    for (let i = 0; i < COLOR_COUNT; i++) {
      const base = row + ROW_COLORS_OFFSET + i * COLOR_BYTES;

      out.push(hexByte(this.data[base + 1]) + hexByte(this.data[base + 2]) + hexByte(this.data[base + RGB_CHANNEL_COUNT]));
    }

    return out;
  }

  /** The table as the --list command prints it, sorted by stored name. */
  listRows(): RowInfo[] {
    const rows = [ ...this.findTable().entries() ]
      .sort(([ a ], [ b ]) => (a < b ? -1 : 1));

    return rows.map(([ name, row ]) => ({
      name: name.replace(/\u0001+$/, ''),
      stored: name,
      dark: 0 !== readU32(this.data, row),
      colors: this.rowColors(row),
    }));
  }
}
