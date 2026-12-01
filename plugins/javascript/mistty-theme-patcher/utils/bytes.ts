/**
 * Byte helpers that match the Python twin's struct and bytes behavior
 * exactly: little-endian u32/u64 reads, uppercase two-digit hex, latin1
 * decode, Python-style repr for error strings, and a non-overlapping scan
 * that mirrors re.finditer(re.escape(needle)).
 */

import { HEX_DIGITS_PER_CHANNEL, HEX_RADIX } from '../constants/patcher.ts';

/** u32 little-endian at off, like struct.unpack_from('<I', data, off). */
export const readU32 = (data: Buffer, off: number): number => data.readUInt32LE(off);

/** u64 little-endian at off as a Number; VAs stay under 2^53, so exact. */
export const readU64 = (data: Buffer, off: number): number => Number(data.readBigUInt64LE(off));

/** u32 little-endian write, like struct.pack_into('<I', data, off, value). */
export const writeU32 = (data: Buffer, off: number, value: number): void => {
  data.writeUInt32LE(value, off);
};

/** One byte as uppercase two-digit hex, like f'{b:02X}'. */
export const hexByte = (b: number): string => b.toString(HEX_RADIX).padStart(2, '0').toUpperCase();

/** A six-digit hex color as [r, g, b], like int(hex[k*2:k*2+2], 16). */
export const parseHexColor = (hex: string): [number, number, number] => {
  const rgb = [ 0, 0, 0 ] as [number, number, number];

  for (let i = 0; i < rgb.length; i++) {
    const at = i * HEX_DIGITS_PER_CHANNEL;

    rgb[i] = parseInt(hex.slice(at, at + HEX_DIGITS_PER_CHANNEL), HEX_RADIX);
  }

  return rgb;
};

/** A stored theme name: lowercase, digits, dashes, U+0001 padding only. */
export const NAME_RE = /^[a-z0-9-\u0001]+$/;

/**
 * A string the way Python's repr writes it, for error messages: backslashes
 * escaped, single quotes unless the string holds a single quote and no
 * double quote, in which case double quotes.
 */
export const pyRepr = (value: string): string => {
  const body = value.replace(/\\/g, '\\\\');
  const quote = body.includes('\'') && !body.includes('"') ? '"' : '\'';
  const escaped = '\'' === quote ? body.replace(/'/g, '\\\'') : body;

  return `${quote}${escaped}${quote}`;
};

/** Every non-overlapping index of needle in haystack, ascending. */
export const indexOfAll = (haystack: Buffer, needle: Buffer): number[] => {
  const out: number[] = [];
  let at = haystack.indexOf(needle);

  while (-1 !== at) {
    out.push(at);
    at = haystack.indexOf(needle, at + needle.length);
  }

  return out;
};
