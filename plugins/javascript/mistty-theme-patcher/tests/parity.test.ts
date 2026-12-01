/**
 * Parity with the Python twin: the same fixture bytes run through
 * lib/patcher.py and bin/patcher.ts must print the same stdout and exit with
 * the same code for --list, --check and a bad flag, and the pure patch flow
 * must produce the same patched bytes, compared by sha256. Every run works
 * on a mkdtemp copy of the fixture; codesign never runs on anything but such
 * a copy. Skips with a clear message when python3 is missing.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { patchBytes } from '../lib/patcher.ts';
import { loadThemes } from '../utils/themes.ts';
import { buildFixture } from './mach-o-fixture.ts';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const PY = join(ROOT, 'plugins', 'python', 'mistty-theme-patcher');
const TS = join(ROOT, 'plugins', 'javascript', 'mistty-theme-patcher');

/** True when python3 runs on this machine. */
const hasPython = (): boolean => {
  const probe = spawnSync('python3', [ '--version' ], { encoding: 'utf8' });

  return undefined === probe.error && 0 === probe.status;
};

const SKIP_NO_PYTHON = hasPython() ? false : 'python3 is not on PATH, the Python twin cannot run here';

/** One mkdtemp copy of the fixture as vibe-rs, removed with the temp dir. */
const fixtureCopy = (): { bin: string; cleanup: () => void } => {
  const dir = mkdtempSync(join(tmpdir(), 'mistty-theme-patcher-parity-'));
  const bin = join(dir, 'vibe-rs');

  writeFileSync(bin, buildFixture());

  return { bin, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
};

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** The Python CLI on the fixture copy. */
const runPy = (bin: string, argv: string[]): Run => {
  const done = spawnSync('python3', [ join(PY, 'lib', 'patcher.py'), '--path', bin, ...argv ], { encoding: 'utf8' });

  return { status: done.status, stdout: done.stdout, stderr: done.stderr };
};

/** The TypeScript CLI on the same fixture copy. */
const runTs = (bin: string, argv: string[]): Run => {
  const done = spawnSync(process.execPath, [ join(TS, 'bin', 'patcher.ts'), '--path', bin, ...argv ], { encoding: 'utf8' });

  return { status: done.status, stdout: done.stdout, stderr: done.stderr };
};

/** Both CLIs on one fixture copy: same exit code, same stdout. */
const cliParity = (argv: string[]): void => {
  const { bin, cleanup } = fixtureCopy();

  try {
    const py = runPy(bin, argv);
    const ts = runTs(bin, argv);

    assert.equal(ts.status, py.status, `argv ${argv.join(' ')}: exit code differs`);
    assert.equal(ts.stdout, py.stdout, `argv ${argv.join(' ')}: stdout differs`);
  } finally {
    cleanup();
  }
};

test('parity: --list prints the same stdout and exit code', { skip: SKIP_NO_PYTHON }, () => {
  cliParity([ '--list' ]);
});

test('parity: --check prints the same stdout and exit code', { skip: SKIP_NO_PYTHON }, () => {
  cliParity([ '--check' ]);
});

test('parity: a bad flag exits 2 with empty stdout on both twins', { skip: SKIP_NO_PYTHON }, () => {
  const { bin, cleanup } = fixtureCopy();

  try {
    const py = runPy(bin, [ '--bogus' ]);
    const ts = runTs(bin, [ '--bogus' ]);

    assert.equal(py.status, 2);
    assert.equal(ts.status, 2);
    assert.equal(ts.stdout, py.stdout);
  } finally {
    cleanup();
  }
});

/** The Python in-memory patch of the fixture: sha256 of the patched bytes. */
const pythonPatchDigest = (bin: string): string => {
  const lib = join(PY, 'lib');
  const script = [
    'import hashlib, sys',
    'sys.dont_write_bytecode = True',
    `sys.path.insert(0, ${JSON.stringify(lib)})`,
    'import patcher',
    `data = open(${JSON.stringify(bin)}, 'rb').read()`,
    'binary = patcher.Binary(data)',
    'rows = binary.find_table()',
    `themes = patcher.load_themes(patcher.Path(${JSON.stringify(join(lib, 'themes.json'))}))`,
    'defaults = (("solarized-light", "amber-dark"), ("textual-light", "al-paper"), ("flexoki", "amber"), ("monokai", "al-pit"))',
    'selected = {victim: themes[key] for victim, key in defaults if key in themes and victim in rows}',
    'patched = bytearray(data)',
    'for victim, spec in selected.items():',
    '    patcher.apply_one(patched, binary, rows, victim, spec)',
    'print(hashlib.sha256(bytes(patched)).hexdigest())',
  ].join('\n');
  const done = spawnSync('python3', [ '-c', script ], { encoding: 'utf8' });

  assert.equal(done.status, 0, `python in-memory patch failed: ${done.stderr}`);

  return done.stdout.trim();
};

test('parity: patchBytes matches the Python in-memory patch by sha256', { skip: SKIP_NO_PYTHON }, () => {
  const { bin, cleanup } = fixtureCopy();

  try {
    const themes = loadThemes(join(TS, 'lib', 'themes.json'));
    const { patched } = patchBytes(readFileSync(bin), themes);
    const tsDigest = createHash('sha256').update(patched).digest('hex');

    assert.equal(tsDigest, pythonPatchDigest(bin));
  } finally {
    cleanup();
  }
});
