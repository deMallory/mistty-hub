/**
 * Unit tests over the synthetic Mach-O fixture: the table scan and parse
 * errors, the list and check shapes, the pure patchBytes flow, applyOne's
 * error strings, pyRepr, and backup/restore on a mkdtemp copy. signAndCheck
 * is never called: no test signs, patches or replaces anything but a temp
 * copy of the fixture.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  COLOR_BYTES,
  COLOR_COUNT,
  DEFAULT_VICTIMS,
  MACH_HEADER_BYTES,
  MACH_O_MAGIC,
  NCMDS_OFFSET,
} from '../constants/patcher.ts';
import { Binary, PatcherError } from '../lib/mach-o.ts';
import {
  applyOne,
  backup,
  backupPath,
  dumpIndent1,
  paddedName,
  patchBytes,
  restore,
  selectDefaults,
  verifyPatched,
} from '../lib/patcher.ts';
import { pyRepr } from '../utils/bytes.ts';
import { loadThemes } from '../utils/themes.ts';
import { buildFixture, FIXTURE_NAMES } from './mach-o-fixture.ts';

const THEMES_PATH = fileURLToPath(new URL('../lib/themes.json', import.meta.url));

test('parse: bad magic and a missing __const section fail like sys.exit', () => {
  assert.throws(() => new Binary(Buffer.alloc(MACH_HEADER_BYTES * 2)), /not an arm64 little-endian Mach-O/);

  const header = Buffer.alloc(MACH_HEADER_BYTES);

  header.writeUInt32LE(MACH_O_MAGIC, 0);
  header.writeUInt32LE(0, NCMDS_OFFSET);
  assert.throws(() => new Binary(header), /no __const sections/);
});

test('fixture: findTable resolves every one of the 23 names', () => {
  const rows = new Binary(buildFixture()).findTable();

  assert.equal(rows.size, FIXTURE_NAMES.length);

  for (const name of FIXTURE_NAMES) {
    assert.ok(rows.has(name), name);
  }
});

test('list: rows sorted by stored name, 19 uppercase hex colors, dumpIndent1 layout', () => {
  const binary = new Binary(buildFixture());
  const rows = binary.listRows();

  assert.equal(rows.length, FIXTURE_NAMES.length);

  const names = rows.map(row => row.name);

  assert.deepEqual(names, [ ...names ].sort());
  assert.equal(rows[0].name, 'al-paper');
  assert.equal(rows[0].stored, 'al-paper');
  assert.equal(rows[0].dark, false);
  assert.equal(rows[0].colors.length, COLOR_COUNT);
  assert.match(rows[0].colors[0], /^[0-9A-F]{6}$/);

  const text = dumpIndent1(rows);

  assert.ok(text.startsWith('[\n {\n  "name": "al-paper",\n  "stored": "al-paper",\n  "dark": false,\n  "colors": [\n   "'));
  assert.ok(text.endsWith('\n  ]\n }\n]'));
});

test('check: verifyPatched passes on patched bytes, fails on unpatched bytes', () => {
  const data = buildFixture();
  const themes = loadThemes(THEMES_PATH);
  const selected = selectDefaults(themes, new Binary(data).findTable());
  const { patched, reports } = patchBytes(data, themes, selected);

  assert.equal(reports.length, DEFAULT_VICTIMS.length);
  verifyPatched(patched, selected);
  assert.throws(
    () => verifyPatched(Buffer.from(data), selected),
    (error: unknown) => error instanceof PatcherError && /post-patch parse does not resolve 'amber-dark'/.test(error.message),
  );
});

test('patchBytes: same length, four reports, renamed row carries the theme colors', () => {
  const data = buildFixture();
  const themes = loadThemes(THEMES_PATH);
  const { patched, reports } = patchBytes(data, themes);

  assert.equal(patched.length, data.length);
  assert.equal(reports.length, DEFAULT_VICTIMS.length);
  assert.ok(reports[0].startsWith('solarized-light -> amber-dark'));
  assert.match(reports[0], /1 pooled copies/);

  const after = new Binary(patched);
  const row = after.findTable().get(paddedName('solarized-light', 'amber-dark').toString('latin1'));

  assert.ok(undefined !== row);
  assert.deepEqual(after.rowColors(row), themes['amber-dark'].colors);

  const listed = after.listRows().find(entry => 'amber-dark' === entry.name);

  assert.ok(undefined !== listed);
  assert.equal(listed.dark, true);
  assert.ok(!after.findTable().has('solarized-light'));
});

test('applyOne errors: unknown victim, missing pooled copy, oversized name', () => {
  const data = buildFixture();
  const binary = new Binary(data);
  const rows = binary.findTable();
  const themes = loadThemes(THEMES_PATH);
  const patched = Buffer.from(data);

  assert.throws(
    () => applyOne(patched, binary, rows, 'nope', themes['amber']),
    /victim 'nope' is not in the current table/,
  );

  const monokai = rows.get('monokai');

  assert.ok(undefined !== monokai);

  const withGhost = new Map(rows);

  withGhost.set('ghost', monokai);
  assert.throws(
    () => applyOne(patched, binary, withGhost, 'ghost', themes['amber']),
    /pooled copy of 'ghost' not found/,
  );
  assert.throws(
    () => paddedName('ab', 'abc'),
    /'abc' is longer than victim 'ab'; pick a shorter name/,
  );
});

test('pyRepr: quotes and escapes like Python repr', () => {
  assert.equal(pyRepr('plain'), '\'plain\'');
  assert.equal(pyRepr('it\'s'), '"it\'s"');
  assert.equal(pyRepr('a\\b'), '\'a\\\\b\'');
  assert.equal(pyRepr('say "hi"'), '\'say "hi"\'');
});

test('backup and restore on a mkdtemp copy of the fixture', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mistty-theme-patcher-test-'));

  try {
    const bin = join(dir, 'vibe-rs');
    const data = buildFixture();

    writeFileSync(bin, data);
    assert.equal(backupPath(bin), join(dir, 'vibe-rs.bak'));
    assert.equal(backup(bin), `backup written: ${join(dir, 'vibe-rs.bak')}`);
    assert.ok(existsSync(`${bin}.bak`));
    assert.equal(backup(bin), '');
    assert.deepEqual(readFileSync(`${bin}.bak`), data);

    writeFileSync(bin, Buffer.alloc(COLOR_BYTES * 2));
    assert.equal(restore(bin), `restored ${join(dir, 'vibe-rs.bak')}`);
    assert.deepEqual(readFileSync(bin), data);

    const lonely = join(dir, 'lonely');

    writeFileSync(lonely, data);
    assert.throws(() => restore(lonely), /no backup at /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
