/**
 * Proof that an installed layout works: copy the plugin folder the way
 * install.py does, with no hub path reachable, and run the gate entry from
 * the copy on one allow fixture. Run scripts/build.py first, so _shared/ is
 * freshly vendored.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { StateStore, stateHome } from '../lib/state.ts';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const PLUGIN = join(ROOT, 'plugins', 'javascript', 'mistty-gates');
const FIXTURES = join(ROOT, 'plugins', 'fixtures', 'mistty-gates');
const FIXTURE_NAME = 'work-plan-tests-write-allowed.json';

/** install.py's COPY_IGNORE: __pycache__, *.pyc, tmp, .DS_Store. */
const IGNORED = /^(__pycache__|tmp|\.DS_Store)$|\.pyc$/;

/** Every file under root, recursively. */
const walk = (root: string): string[] => {
  const out: string[] = [];

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);

    if (entry.isDirectory()) {
      out.push(...walk(path));
    } else {
      out.push(path);
    }
  }

  return out;
};

/** One fixture file: the state name, the event, and what the hook must answer. */
interface Fixture {
  state: string | null;
  event: unknown;
  expect: { exit_code: number; reply: unknown };
}

test('an installed plugin copy answers a fixture with no hub path reachable', () => {
  // tmp/ is gitignored, so a fresh clone has none.
  mkdirSync(join(ROOT, 'tmp'), { recursive: true });
  const scratch = mkdtempSync(join(ROOT, 'tmp', 'installed-layout-'));

  try {
    const installed = join(scratch, 'mistty-gates');
    cpSync(PLUGIN, installed, { recursive: true, filter: source => !IGNORED.test(basename(source)) });

    for (const file of walk(installed).filter(path => path.endsWith('.ts') && !path.includes('/tests/'))) {
      assert.ok(!readFileSync(file, 'utf8').includes('shared/javascript'), `${file} reaches into the hub shared tree`);
    }

    const home = join(scratch, 'vibe-home');
    const repo = join(scratch, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    const fixture = JSON.parse(readFileSync(join(FIXTURES, 'gate', FIXTURE_NAME), 'utf8')) as Fixture;
    const eventText = JSON.stringify(fixture.event)
      .replaceAll('/vibe-home', home)
      .replaceAll('/repo', repo);
    const store = new StateStore({ home: stateHome(home) });
    const project = store.projectKey(repo);
    const stateFile = store.statePath(project);
    const content = readFileSync(join(FIXTURES, 'state', `${fixture.state}.json`), 'utf8').replaceAll('/repo', project);
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, content, 'utf8');

    const done = spawnSync(process.execPath, [ join(installed, 'hooks', 'gate-entry.ts') ], {
      input: eventText,
      encoding: 'utf8',
      env: { ...process.env, VIBE_HOME: home },
    });
    const expect = fixture.expect;

    assert.equal(expect.exit_code, done.status, `stderr: ${done.stderr}`);
    const reply = '' === done.stdout.trim() ? null : JSON.parse(done.stdout);

    assert.deepStrictEqual(reply, expect.reply, FIXTURE_NAME);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
