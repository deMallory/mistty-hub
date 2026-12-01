/**
 * The patcher's constants, copied from plugins/python/mistty-theme-patcher
 * /lib/patcher.py: the row layout of vibe-rs's compiled theme table on
 * arm64 Mach-O, the Mach-O header and load-command field offsets, hex
 * widths, and the default victim to theme pairs. Constants import types
 * only.
 */

import type { ThemeKey } from '../types/patcher.ts';

/** flags(4) + name ptr(8) + name len(8) + 19 colors(4 each). */
export const ROW_BYTES = 96;
/** Offset of the name pointer u64 inside a theme row. */
export const ROW_NAME_PTR_OFFSET = 4;
/** Offset of the name length u64 inside a theme row. */
export const ROW_NAME_LEN_OFFSET = 12;
/** Offset of the first color u32 inside a theme row. */
export const ROW_COLORS_OFFSET = 20;
/** Bytes per color u32: tag, r, g, b. */
export const COLOR_BYTES = 4;
/** r, g, b are the 3 bytes after each color's tag byte. */
export const RGB_CHANNEL_COUNT = 3;
export const COLOR_COUNT = 19;
/** ratatui Color::Rgb discriminant, first byte of each color. */
export const COLOR_TAG = 0x11;
/** Largest color tag a true-color row may carry. */
export const MAX_COLOR_TAG = 0x12;
/** Longest stored theme name the parser accepts. */
export const MAX_NAME_BYTES = 32;
/** Byte step of the table scan inside the __const sections. */
export const SCAN_STEP = 4;
/** __TEXT virtual addresses = file offset + this. */
export const VA_BASE = 0x100000000;
export const MIN_TABLE_ROWS = 23;
/** arm64 little-endian Mach-O magic, and LC_SEGMENT_64. */
export const MACH_O_MAGIC = 0xFEEDFACF;
export const LC_SEGMENT_64 = 0x19;

/** Size of mach_header_64; the first load command starts here. */
export const MACH_HEADER_BYTES = 32;
/** Offset of cputype in mach_header_64. */
export const CPUTYPE_OFFSET = 4;
/** Offset of cpusubtype in mach_header_64. */
export const CPUSUBTYPE_OFFSET = 8;
/** Offset of filetype in mach_header_64. */
export const FILETYPE_OFFSET = 12;
/** Offset of ncmds in mach_header_64. */
export const NCMDS_OFFSET = 16;
/** Offset of sizeofcmds in mach_header_64. */
export const SIZEOFCMDS_OFFSET = 20;
/** Offset of flags in mach_header_64. */
export const FLAGS_OFFSET = 24;
/** Offset of the reserved field in mach_header_64. */
export const RESERVED_OFFSET = 28;
/** CPU_TYPE_ARM64, the only cpu type the patcher parses. */
export const CPU_TYPE_ARM64 = 0x0100000C;

/** Offset of cmdsize inside any load command. */
export const CMD_SIZE_OFFSET = 4;
/** Offset of segname inside segment_command_64. */
export const SEG_NAME_OFFSET = 8;
/** Width of a segname or sectname field: 16 bytes, null padded. */
export const NAME_FIELD_WIDTH = 16;
/** Offset of vmaddr inside segment_command_64. */
export const SEG_VMADDR_OFFSET = 24;
/** Offset of vmsize inside segment_command_64. */
export const SEG_VMSIZE_OFFSET = 32;
/** Offset of fileoff inside segment_command_64. */
export const SEG_FILEOFF_OFFSET = 40;
/** Offset of filesize inside segment_command_64. */
export const SEG_FILESIZE_OFFSET = 48;
/** Offset of nsects inside segment_command_64. */
export const SEG_NSECTS_OFFSET = 64;
/** Size of segment_command_64, also the first section_64's offset. */
export const SEGMENT_COMMAND_BYTES = 72;
/** Offset of segname inside section_64. */
export const SECT_SEGNAME_OFFSET = 16;
/** Offset of addr inside section_64. */
export const SECT_ADDR_OFFSET = 32;
/** Offset of size inside section_64. */
export const SECT_SIZE_OFFSET = 40;
/** Offset of the file offset inside section_64. */
export const SECT_FILEOFF_OFFSET = 48;
/** Size of one section_64. */
export const SECTION_BYTES = 80;

/** Radix for hex output and parsing: toString(16), parseInt(_, 16). */
export const HEX_RADIX = 16;
/** Each #RRGGBB channel is two hex digits. */
export const HEX_DIGITS_PER_CHANNEL = 2;
/** A backslash-u escape pads to four hex digits. */
export const UNICODE_ESCAPE_DIGITS = 4;

/** Fixture cpu subtype; the parser never reads cpusubtype. */
export const FIXTURE_CPU_SUBTYPE = 3;
/** Modulo 256 keeps a fixture color byte inside one byte. */
export const BYTE_MODULUS = 256;
/** Fixture red channel: row stride 31, channel stride 7, base 1. */
export const FIXTURE_R_ROW_STRIDE = 31;
export const FIXTURE_R_CHANNEL_STRIDE = 7;
/** Fixture green channel: row stride 17, channel stride 13, base 2. */
export const FIXTURE_G_ROW_STRIDE = 17;
export const FIXTURE_G_CHANNEL_STRIDE = 13;
/** Fixture blue channel: row stride 11, channel stride 19, base 3. */
export const FIXTURE_B_ROW_STRIDE = 11;
export const FIXTURE_B_CHANNEL_STRIDE = 19;
export const FIXTURE_B_BASE = 3;

/** The 19 upstream slots, in struct order of Theme in upstream registry.rs. */
export const SLOTS: readonly string[] = [
  'background', 'foreground', 'primary', 'accent', 'secondary',
  'warning', 'error', 'success', 'text_success', 'text_error',
  'surface', 'popup_border', 'selection_bg', 'input_selection_bg',
  'block_cursor_bg', 'block_cursor_fg', 'input_cursor_bg', 'scrollbar',
  'panel_lighten_1',
];

/** Default victim to theme key pairs, in the order the CLI applies them. */
export const DEFAULT_VICTIMS: ReadonlyArray<readonly [string, ThemeKey]> = [
  [ 'solarized-light', 'amber-dark' ],
  [ 'textual-light', 'al-paper' ],
  [ 'flexoki', 'amber' ],
  [ 'monokai', 'al-pit' ],
];
