/**
 * The patch flow of the Python twin's lib/patcher.py: padded names, one theme
 * applied in memory, locating the installed vibe-rs, backup and restore, the
 * pure patchBytes flow the parity test drives, and the macOS sign-and-launch
 * check. Same error strings word for word.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  COLOR_BYTES,
  COLOR_TAG,
  DEFAULT_VICTIMS,
  HEX_RADIX,
  ROW_COLORS_OFFSET,
  UNICODE_ESCAPE_DIGITS,
} from '../constants/patcher.ts';
import type { ThemeSpec, Themes } from '../types/patcher.ts';
import { parseHexColor, pyRepr, writeU32 } from '../utils/bytes.ts';
import { Binary, PatcherError } from './mach-o.ts';

export { PatcherError } from './mach-o.ts';

/** The theme name padded with U+0001 to the victim's exact byte length. */
export const paddedName = (victim: string, name: string): Buffer => {
  const raw = Buffer.from(name, 'utf8');
  const pad = Buffer.byteLength(victim, 'utf8') - raw.length;

  if (0 > pad) {
    throw new PatcherError(`${pyRepr(name)} is longer than victim ${pyRepr(victim)}; pick a shorter name`);
  }

  return Buffer.concat([ raw, Buffer.alloc(pad, 1) ]);
};

/** Apply one theme over one victim in patched; returns the report line. */
export const applyOne = (
  patched: Buffer,
  binary: Binary,
  rows: Map<string, number>,
  victim: string,
  spec: ThemeSpec,
): string => {
  const row = rows.get(victim);

  if (undefined === row) {
    throw new PatcherError(`victim ${pyRepr(victim)} is not in the current table`);
  }

  const newName = paddedName(victim, spec.name);
  const old = Buffer.from(victim, 'utf8');
  const copies = binary.pooledCopies(old);

  if (0 === copies.length) {
    throw new PatcherError(`pooled copy of ${pyRepr(victim)} not found`);
  }

  writeU32(patched, row, spec.dark ? 1 : 0);

  spec.colors.forEach((hexColor, i) => {
    const [ r, g, b ] = parseHexColor(hexColor);
    const base = row + ROW_COLORS_OFFSET + i * COLOR_BYTES;

    patched.set([ COLOR_TAG, r, g, b ], base);
  });

  for (const copyOff of copies) {
    if (!patched.subarray(copyOff, copyOff + old.length).equals(old)) {
      throw new PatcherError(`pooled copy at 0x${copyOff.toString(HEX_RADIX)} no longer holds ${pyRepr(victim)}`);
    }

    patched.set(newName, copyOff);
  }

  const pad = old.length - Buffer.byteLength(spec.name, 'utf8');
  const shown = spec.name + '\\u0001'.repeat(pad);
  const padNote = `padded with ${pad} invisible U+0001 so the name keeps the victim's length`;
  const warning = pad
    ? `warning: ${pyRepr(spec.name)} is ${pad} byte(s) shorter than ${pyRepr(victim)}; ${padNote}`
    : '';

  return `${victim} -> ${shown} (${newName.length} bytes, ${copies.length} pooled copies, row 0x${row.toString(HEX_RADIX)})${
     warning ? `\n  ${warning}` : ''}`;
};

/**
 * Locate the installed vibe-rs the launcher runs. The Python twin also asks
 * importlib for the vibe package first; a JavaScript process cannot, so this
 * is the same uv tools glob only. --path still wins.
 */
export const findVibeRs = (): string => {
  const libDir = path.join(homedir(), '.local', 'share', 'uv', 'tools', 'mistral-vibe', 'lib');

  if (fs.existsSync(libDir)) {
    for (const entry of fs.readdirSync(libDir).sort()) {
      if (entry.startsWith('python')) {
        const candidate = path.join(libDir, entry, 'site-packages', 'vibe', '_bin', 'vibe-rs');

        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      }
    }
  }

  throw new PatcherError('cannot find vibe-rs; pass --path VIBE_RS');
};

/** The backup path, Python's path.with_suffix(path.suffix + '.bak'). */
export const backupPath = (binPath: string): string => {
  const base = path.basename(binPath);
  const dot = base.lastIndexOf('.');
  const stem = 0 < dot ? base.slice(0, dot) : base;
  const suffix = 0 < dot ? base.slice(dot) : '';

  return path.join(path.dirname(binPath), `${stem + suffix }.bak`);
};

/** Copy the binary to its backup when there is none; returns the print line. */
export const backup = (binPath: string): string => {
  const bak = backupPath(binPath);

  if (!fs.existsSync(bak)) {
    fs.copyFileSync(binPath, bak);

    return `backup written: ${bak}`;
  }

  return '';
};

/** Put the backup back; returns the print line. */
export const restore = (binPath: string): string => {
  const bak = backupPath(binPath);

  if (!fs.existsSync(bak)) {
    throw new PatcherError(`no backup at ${bak}`);
  }

  fs.copyFileSync(bak, binPath);

  return `restored ${bak}`;
};

/** The default victim to theme pairs that still apply, in DEFAULT_VICTIMS order. */
export const selectDefaults = (themes: Themes, rows: Map<string, number>): Map<string, ThemeSpec> => {
  const selected = new Map<string, ThemeSpec>();

  for (const [ victim, key ] of DEFAULT_VICTIMS) {
    if (Object.hasOwn(themes, key) && rows.has(victim)) {
      selected.set(victim, themes[key]);
    }
  }

  if (0 === selected.size) {
    throw new PatcherError('nothing to apply: every default victim is already replaced; use --apply/--victim');
  }

  return selected;
};

/** Apply every selected theme into patched; returns the report lines. */
export const applyAll = (
  patched: Buffer,
  binary: Binary,
  rows: Map<string, number>,
  selected: Map<string, ThemeSpec>,
): string[] => {
  const reports: string[] = [];

  for (const [ victim, spec ] of selected) {
    reports.push(applyOne(patched, binary, rows, victim, spec));
  }

  return reports;
};

/** Re-parse the patched bytes and demand every rename resolved. */
export const verifyPatched = (patched: Buffer, selected: Map<string, ThemeSpec>): void => {
  const after = new Binary(patched).findTable();

  for (const [ victim, spec ] of selected) {
    if (!after.has(paddedName(victim, spec.name).toString('latin1'))) {
      throw new PatcherError(`post-patch parse does not resolve ${pyRepr(spec.name)}`);
    }

    if (after.has(victim)) {
      throw new PatcherError(`victim ${pyRepr(victim)} still resolves after the patch`);
    }
  }
};

/** What the pure patch flow returns: the new bytes and the report lines. */
export interface PatchOutcome {
  patched: Buffer;
  reports: string[];
}

/** The pure patch flow: Buffer in, Buffer out. No file IO, no codesign. */
export const patchBytes = (data: Buffer, themes: Themes, selected?: Map<string, ThemeSpec>): PatchOutcome => {
  const binary = new Binary(data);
  const rows = binary.findTable();
  const chosen = selected ?? selectDefaults(themes, rows);
  const patched = Buffer.from(data);
  const reports = applyAll(patched, binary, rows, chosen);

  verifyPatched(patched, chosen);

  return { patched, reports };
};

/** Re-sign ad hoc and launch-check, only on the path it is given. */
export const signAndCheck = (binPath: string): void => {
  const sign = spawnSync('codesign', [ '-f', '-s', '-', binPath ], { encoding: 'utf8' });

  if (0 !== sign.status) {
    throw new PatcherError(`codesign -f -s - failed: ${String(sign.stderr).trim()}`);
  }

  const verify = spawnSync('codesign', [ '-v', binPath ], { encoding: 'utf8' });

  if (0 !== verify.status) {
    throw new PatcherError(`codesign -v failed: ${String(verify.stderr).trim()}`);
  }

  const run = spawnSync(binPath, [ '--version' ], { encoding: 'utf8' });

  if (0 !== run.status) {
    throw new PatcherError(`the patched binary does not launch: ${String(run.stderr).trim()}`);
  }
};

/** True when the value is a plain JSON object. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** A JSON string with Python json.dumps' ensure_ascii escapes. */
const asciiString = (value: string): string =>
  JSON.stringify(value).replace(/[\u0080-\uFFFF]/g, ch => `\\u${ch.charCodeAt(0).toString(HEX_RADIX).padStart(UNICODE_ESCAPE_DIGITS, '0')}`);

/** JSON with Python json.dumps(indent=1) layout, the --list output. */
export const dumpIndent1 = (value: unknown, level = 0): string => {
  const pad = ' '.repeat(level);
  const inner = ' '.repeat(level + 1);

  if (Array.isArray(value)) {
    if (0 === value.length) {
      return '[]';
    }

    return `[\n${value.map(item => inner + dumpIndent1(item, level + 1)).join(',\n')}\n${pad}]`;
  }

  if (isRecord(value)) {
    const entries = Object.entries(value);

    if (0 === entries.length) {
      return '{}';
    }

    const body = entries
      .map(([ key, item ]) => `${inner}${asciiString(key)}: ${dumpIndent1(item, level + 1)}`)
      .join(',\n');

    return `{\n${body}\n${pad}}`;
  }

  if ('string' === typeof value) {
    return asciiString(value);
  }

  return JSON.stringify(value);
};
