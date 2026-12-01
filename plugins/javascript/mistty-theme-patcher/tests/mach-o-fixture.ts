/**
 * Synthetic arm64 Mach-O fixture for the patcher tests: a __TEXT section
 * holding every pooled theme name and a __const section holding a 23-row
 * theme table (MIN_TABLE_ROWS rows), so findTable resolves without a real
 * vibe-rs binary. Rows follow the 96-byte layout: flags u32, name ptr u64,
 * name len u64, then 19 colors as tag 0x11 plus r, g, b.
 */

import {
  BYTE_MODULUS,
  CMD_SIZE_OFFSET,
  COLOR_BYTES,
  COLOR_COUNT,
  COLOR_TAG,
  CPUSUBTYPE_OFFSET,
  CPUTYPE_OFFSET,
  CPU_TYPE_ARM64,
  FILETYPE_OFFSET,
  FIXTURE_B_BASE,
  FIXTURE_B_CHANNEL_STRIDE,
  FIXTURE_B_ROW_STRIDE,
  FIXTURE_CPU_SUBTYPE,
  FIXTURE_G_CHANNEL_STRIDE,
  FIXTURE_G_ROW_STRIDE,
  FIXTURE_R_CHANNEL_STRIDE,
  FIXTURE_R_ROW_STRIDE,
  FLAGS_OFFSET,
  LC_SEGMENT_64,
  MACH_HEADER_BYTES,
  MACH_O_MAGIC,
  NCMDS_OFFSET,
  RESERVED_OFFSET,
  RGB_CHANNEL_COUNT,
  ROW_BYTES,
  ROW_COLORS_OFFSET,
  ROW_NAME_LEN_OFFSET,
  ROW_NAME_PTR_OFFSET,
  SECT_ADDR_OFFSET,
  SECT_FILEOFF_OFFSET,
  SECT_SEGNAME_OFFSET,
  SECT_SIZE_OFFSET,
  SECTION_BYTES,
  SEGMENT_COMMAND_BYTES,
  SEG_FILEOFF_OFFSET,
  SEG_FILESIZE_OFFSET,
  SEG_NAME_OFFSET,
  SEG_NSECTS_OFFSET,
  SEG_VMADDR_OFFSET,
  SEG_VMSIZE_OFFSET,
  SIZEOFCMDS_OFFSET,
  VA_BASE,
} from '../constants/patcher.ts';

/** The 23 theme names in the fixture table; the first four are the default victims. */
export const FIXTURE_NAMES: readonly string[] = [
  'solarized-light', 'textual-light', 'flexoki', 'monokai',
  'al-paper', 'al-pit', 'amber', 'amber-dark',
  'dracula', 'nord', 'gruvbox', 'tokyo-night',
  'one-dark', 'catppuccin', 'everforest', 'rose-pine',
  'kanagawa', 'oxocarbon', 'ayu', 'night-owl',
  'material', 'palenight', 'horizon',
];

interface FixtureSection {
  name: string;
  addr: number;
  size: number;
  offset: number;
}

/** One LC_SEGMENT_64 command with its sections. */
const segmentCommand = (
  seg: string,
  vmaddr: number,
  vmsize: number,
  fileoff: number,
  filesize: number,
  sections: FixtureSection[],
): Buffer => {
  const cmd = Buffer.alloc(SEGMENT_COMMAND_BYTES + SECTION_BYTES * sections.length);

  cmd.writeUInt32LE(LC_SEGMENT_64, 0);
  cmd.writeUInt32LE(cmd.length, CMD_SIZE_OFFSET);
  cmd.write(seg, SEG_NAME_OFFSET, 'latin1');
  cmd.writeBigUInt64LE(BigInt(vmaddr), SEG_VMADDR_OFFSET);
  cmd.writeBigUInt64LE(BigInt(vmsize), SEG_VMSIZE_OFFSET);
  cmd.writeBigUInt64LE(BigInt(fileoff), SEG_FILEOFF_OFFSET);
  cmd.writeBigUInt64LE(BigInt(filesize), SEG_FILESIZE_OFFSET);
  cmd.writeUInt32LE(sections.length, SEG_NSECTS_OFFSET);

  let so = SEGMENT_COMMAND_BYTES;

  for (const s of sections) {
    cmd.write(s.name, so, 'latin1');
    cmd.write(seg, so + SECT_SEGNAME_OFFSET, 'latin1');
    cmd.writeBigUInt64LE(BigInt(s.addr), so + SECT_ADDR_OFFSET);
    cmd.writeBigUInt64LE(BigInt(s.size), so + SECT_SIZE_OFFSET);
    cmd.writeUInt32LE(s.offset, so + SECT_FILEOFF_OFFSET);
    so += SECTION_BYTES;
  }

  return cmd;
};

/** Build the fixture binary: header, two segment commands, pooled names, table. */
export const buildFixture = (): Buffer => {
  const headerSize = MACH_HEADER_BYTES;
  const cmdSize = SEGMENT_COMMAND_BYTES + SECTION_BYTES;
  const textOff = headerSize + 2 * cmdSize;
  const textSize = FIXTURE_NAMES.reduce((sum, n) => sum + Buffer.byteLength(n, 'utf8') + 1, 0);
  const constOff = textOff + textSize;
  const tableSize = FIXTURE_NAMES.length * ROW_BYTES;

  const textCmd = segmentCommand('__TEXT', VA_BASE + textOff, textSize, textOff, textSize, [
    { name: '__text', addr: VA_BASE + textOff, size: textSize, offset: textOff },
  ]);
  const constCmd = segmentCommand('__CONST', VA_BASE + constOff, tableSize, constOff, tableSize, [
    { name: '__const', addr: VA_BASE + constOff, size: tableSize, offset: constOff },
  ]);

  const header = Buffer.alloc(headerSize);

  header.writeUInt32LE(MACH_O_MAGIC, 0);
  header.writeUInt32LE(CPU_TYPE_ARM64, CPUTYPE_OFFSET);
  header.writeUInt32LE(FIXTURE_CPU_SUBTYPE, CPUSUBTYPE_OFFSET);
  header.writeUInt32LE(2, FILETYPE_OFFSET);
  header.writeUInt32LE(2, NCMDS_OFFSET);
  header.writeUInt32LE(textCmd.length + constCmd.length, SIZEOFCMDS_OFFSET);
  header.writeUInt32LE(0, FLAGS_OFFSET);
  header.writeUInt32LE(0, RESERVED_OFFSET);

  const text = Buffer.alloc(textSize);
  const nameOffsets: number[] = [];
  let at = 0;

  for (const name of FIXTURE_NAMES) {
    nameOffsets.push(at);
    text.write(name, at, 'utf8');
    at += Buffer.byteLength(name, 'utf8') + 1;
  }

  const table = Buffer.alloc(tableSize);

  FIXTURE_NAMES.forEach((name, i) => {
    const row = i * ROW_BYTES;

    table.writeUInt32LE(i % 2, row);
    table.writeBigUInt64LE(BigInt(VA_BASE + textOff + nameOffsets[i]), row + ROW_NAME_PTR_OFFSET);
    table.writeBigUInt64LE(BigInt(Buffer.byteLength(name, 'utf8')), row + ROW_NAME_LEN_OFFSET);

    for (let c = 0; c < COLOR_COUNT; c++) {
      const base = row + ROW_COLORS_OFFSET + c * COLOR_BYTES;

      table[base] = COLOR_TAG;
      table[base + 1] = (i * FIXTURE_R_ROW_STRIDE + c * FIXTURE_R_CHANNEL_STRIDE + 1) % BYTE_MODULUS;
      table[base + 2] = (i * FIXTURE_G_ROW_STRIDE + c * FIXTURE_G_CHANNEL_STRIDE + 2) % BYTE_MODULUS;
      table[base + RGB_CHANNEL_COUNT] = (i * FIXTURE_B_ROW_STRIDE + c * FIXTURE_B_CHANNEL_STRIDE + FIXTURE_B_BASE) % BYTE_MODULUS;
    }
  });

  return Buffer.concat([ header, textCmd, constCmd, text, table ]);
};
