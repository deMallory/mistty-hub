/**
 * Run every shared sandbox fixture through the TypeScript twin.
 *
 * The twin of plugins/python/mistty-sandbox/tests/test_fixtures.py: fixtures
 * live in plugins/fixtures/mistty-sandbox/ so both twins run the same inputs.
 * hook/*.json runs the named entry in a subprocess; lib/*.json calls the
 * module in-process with a deps object whose PATH and VIBE_HOME point at the
 * scratch folders. Placeholders /repo, /vibe-home and /fake-bin stand for the
 * per-test temp repo, VIBE_HOME and fake bin folder. The fake bin holds only
 * what the fixture's "bin" lists ("git" symlinks the real git, so git runs
 * only inside the runner's temp folder). "expect_files" checks files the
 * plugin wrote under VIBE_HOME byte-for-byte; "contains"/"absent" assert
 * exact string members of the result.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ALLOW } from '../constants/policy.ts';
import type { Policy } from '../types/policy.ts';
import type { SandboxDeps } from '../types/deps.ts';
import {
  bwrapArgv,
  decide,
  denial,
  expandWriteRoots,
  gitLinkedWorktreePaths,
  isWrapped,
  loadConfig,
  policyForPaths,
  realDeps,
  seatbeltProfile,
  wrapCommand,
  writeProfile,
} from '../lib/sandbox.ts';

/** One fixture: the call or hook, its args or event, and what to expect. */
interface Fixture {
  call?: string;
  hook?: string;
  args?: Record<string, unknown>;
  event?: Record<string, unknown>;
  bin?: string[];
  config?: string;
  git_repo?: string;
  expect: { result?: unknown; contains?: string[]; absent?: string[]; exit_code?: number; reply?: unknown };
  expect_files?: Record<string, string>;
}

const FIXTURES = fileURLToPath(new URL('../../../fixtures/mistty-sandbox/', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const EXECUTABLE_MODE = 0o755;
const WRAP_ENTRY = fileURLToPath(new URL('../hooks/wrap.ts', import.meta.url));
const HINT_ENTRY = fileURLToPath(new URL('../hooks/hint.ts', import.meta.url));

/** Replaces old with new in every string of a decoded JSON value. */
const substitute = (value: unknown, old: string, replacement: string): unknown => {
  if ('string' === typeof value) {
    return value.replaceAll(old, replacement);
  }

  if (Array.isArray(value)) {
    return value.map(item => substitute(item, old, replacement));
  }

  if ('object' === typeof value && null !== value) {
    const out: Record<string, unknown> = {};

    for (const [ key, item ] of Object.entries(value)) {
      out[key] = substitute(item, old, replacement);
    }

    return out;
  }

  return value;
};

/** All string leaves of a decoded JSON value. */
const stringsOf = (value: unknown): string[] => {
  if ('string' === typeof value) {
    return [ value ];
  }

  if (Array.isArray(value)) {
    return value.flatMap(stringsOf);
  }

  if ('object' === typeof value && null !== value) {
    return Object.values(value).flatMap(stringsOf);
  }

  return [];
};

/** A scratch home, repo and fake bin under the worktree's tmp/; git only runs inside the repo. */
class Scratch {
  readonly root: string;
  readonly home: string;
  readonly repo: string;
  readonly bin: string;

  constructor(binNames: readonly string[] = []) {
    mkdirSync(join(ROOT, 'tmp'), { recursive: true });
    this.root = mkdtempSync(join(ROOT, 'tmp', 'mistty-sandbox-fixture-'));
    this.home = join(this.root, 'vibe-home');
    this.repo = join(this.root, 'repo');
    this.bin = join(this.root, 'bin');

    for (const folder of [ this.home, this.repo, this.bin ]) {
      mkdirSync(folder, { recursive: true });
    }

    for (const name of binNames) {
      const target = join(this.bin, name);

      if ('git' === name) {
        symlinkSync(findOnPath('git'), target);
      } else {
        writeFileSync(target, '#!/bin/sh\nexit 0\n', 'utf8');
        chmodSync(target, EXECUTABLE_MODE);
      }
    }
  }

  /** Placeholders to real paths, deep. */
  unsub(value: unknown): unknown {
    let out = value;

    for (const [ placeholder, real ] of [ [ '/vibe-home', this.home ], [ '/repo', this.repo ], [ '/fake-bin', this.bin ] ] as const) {
      out = substitute(out, placeholder, real);
    }

    return out;
  }

  /** Real paths back to placeholders, deep. */
  sub(value: unknown): unknown {
    let out = value;

    for (const [ real, placeholder ] of [ [ this.home, '/vibe-home' ], [ this.repo, '/repo' ], [ this.bin, '/fake-bin' ] ] as const) {
      out = substitute(out, real, placeholder);
    }

    return out;
  }

  writeConfig(text: string): void {
    const folder = join(this.home, 'mistty-hub', 'sandbox');

    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'config.toml'), text, 'utf8');
  }

  /** The deps the entry would build, pointed at this scratch. */
  deps(): SandboxDeps {
    return realDeps({
      ...process.env,
      PATH: this.bin,
      VIBE_HOME: this.home,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    });
  }

  seedLinkedRepo(): void {
    const gitEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    };
    const git = (cwd: string, ...args: string[]): void => {
      const done = spawnSync('git', [ '-C', cwd, ...args ], { encoding: 'utf8', env: gitEnv, timeout: 15000 });

      assert.equal(0, done.status, `git ${args.join(' ')}: ${done.stderr}`);
    };
    const primary = join(this.repo, 'primary');

    mkdirSync(primary, { recursive: true });
    git(primary, 'init', '-q', '-b', 'main');
    writeFileSync(join(primary, 'a.txt'), 'a\n', 'utf8');
    git(primary, 'add', 'a.txt');
    git(primary, 'commit', '-q', '-m', 'init');
    git(primary, 'worktree', 'add', '-q', '-b', 'me/linked', join(this.repo, 'linked'));
    git(primary, 'worktree', 'add', '-q', '-b', 'other', join(this.repo, 'other'));
  }

  runHook(hook: string, event: unknown): { status: number | null; reply: unknown } {
    const done = spawnSync(process.execPath, [ 'wrap' === hook ? WRAP_ENTRY : HINT_ENTRY ], {
      input: JSON.stringify(this.unsub(event)),
      encoding: 'utf8',
      env: { ...process.env, PATH: this.bin, VIBE_HOME: this.home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
    const reply = '' === done.stdout.trim() ? null : JSON.parse(done.stdout) as unknown;

    return { status: done.status, reply: this.sub(reply) };
  }

  call(name: string, args: Record<string, unknown>): unknown {
    const deps = this.deps();
    const a = this.unsub(args) as Record<string, unknown>;
    const policyOf = (raw: Record<string, unknown>): Policy => ({
      enabled: raw.enabled as boolean,
      network: raw.network as string,
      writable: raw.writable as string[],
    });

    let out: unknown;

    switch (name) {
    case 'load_config':
      out = loadConfig(deps);
      break;
    case 'decide':
      out = decide(a.cwd as string, loadConfig(deps), deps);
      break;
    case 'policy_then_profile':
      out = seatbeltProfile(policyForPaths(a.paths as string[], deps, (a.network as string | undefined) ?? ALLOW));
      break;
    case 'policy_then_bwrap': {
      const policy = policyForPaths(a.paths as string[], deps, (a.network as string | undefined) ?? ALLOW);

      out = bwrapArgv(a.argv as string[], a.cwd as string, policy, (a.bwrap as string | undefined) ?? 'bwrap', deps);
      break;
    }
    case 'wrap_command':
      out = wrapCommand(
        a.command as string,
        a.cwd as string,
        policyOf(a.policy as Record<string, unknown>),
        deps,
        (a.platform as string | undefined) ?? deps.platform,
      );
      break;
    case 'denial':
      out = denial(a.text as string);
      break;
    case 'is_wrapped':
      out = isWrapped(a.command as string);
      break;
    case 'expand_write_roots':
      out = expandWriteRoots(a.paths as string[], deps);
      break;
    case 'git_linked_worktree_paths':
      out = gitLinkedWorktreePaths(a.cwd as string, deps, a.per_file as boolean | undefined);
      break;
    case 'write_profile':
      out = writeProfile(a.text as string, deps);
      break;
    default:
      throw new Error(`unknown call: ${name}`);
    }

    return this.sub(JSON.parse(JSON.stringify(out)) as unknown);
  }

  dispose(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** Finds an executable on the test runner's PATH. */
const findOnPath = (name: string): string => {
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if ('' === dir) {
      continue;
    }
    const candidate = join(dir, name);

    try {
      if (statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Keep looking.
    }
  }
  throw new Error(`${name} not on PATH`);
};

/** Runs one hook fixture through the real entry in a subprocess. */
const runHookFixture = (name: string): void => {
  const fixture = JSON.parse(readFileSync(join(FIXTURES, 'hook', name), 'utf8')) as Fixture;
  const scratch = new Scratch(fixture.bin ?? []);

  try {
    if (undefined !== fixture.config) {
      scratch.writeConfig(fixture.config);
    }

    const got = scratch.runHook(fixture.hook as string, fixture.event);
    const expect = scratch.sub(fixture.expect) as { exit_code: number; reply: unknown };

    assert.equal(expect.exit_code, got.status, `${name}: hook stderr above`);
    assert.deepStrictEqual(expect.reply, got.reply, name);
  } finally {
    scratch.dispose();
  }
};

/** Runs one lib fixture through the module, in-process. */
const runLibFixture = (name: string): void => {
  const fixture = JSON.parse(readFileSync(join(FIXTURES, 'lib', name), 'utf8')) as Fixture;

  if (stringsOf(fixture).some(s => s.includes('/nowhere')) && existsSync('/nowhere')) {
    assert.fail(`${name}: /nowhere must not exist on this machine`);
  }

  const scratch = new Scratch(fixture.bin ?? []);

  try {
    if (undefined !== fixture.config) {
      scratch.writeConfig(fixture.config);
    }

    if ('linked' === fixture.git_repo) {
      scratch.seedLinkedRepo();
    }

    const result = scratch.call(fixture.call as string, fixture.args ?? {});
    const expect = scratch.sub(fixture.expect) as Fixture['expect'];

    if ('result' in expect) {
      assert.deepStrictEqual(expect.result, result, name);
    }

    const found = stringsOf(result);

    for (const item of expect.contains ?? []) {
      assert.ok(found.includes(item), `${name}: missing ${item}`);
    }

    for (const item of expect.absent ?? []) {
      assert.ok(!found.includes(item), `${name}: unexpected ${item}`);
    }

    for (const [ rel, text ] of Object.entries(fixture.expect_files ?? {})) {
      const target = join(scratch.home, scratch.sub(rel) as string);

      assert.ok(existsSync(target), `${name}: ${rel} should exist`);
      assert.equal(scratch.sub(text) as string, readFileSync(target, 'utf8'), name);
    }
  } finally {
    scratch.dispose();
  }
};

for (const name of readdirSync(join(FIXTURES, 'hook')).filter(file => file.endsWith('.json')).sort()) {
  test(`hook fixture ${name}`, () => runHookFixture(name));
}

for (const name of readdirSync(join(FIXTURES, 'lib')).filter(file => file.endsWith('.json')).sort()) {
  test(`lib fixture ${name}`, () => runLibFixture(name));
}
