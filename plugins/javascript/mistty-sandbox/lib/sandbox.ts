/**
 * Wrap an approved shell command in an OS sandbox: sandbox-exec on macOS,
 * bwrap on Linux. Ported from the Python twin's hooks/sandbox.py, which is
 * ported from the shell sandbox of the Mistral Vibe 2.x fork (Apache 2.0).
 *
 * Reads stay open. Writes go only to the session folder, its git worktree, a
 * linked worktree's share of the git dir, temp dirs and the configured
 * paths. Network is allowed unless the config denies it. A missing binary
 * runs the command unsandboxed and says so.
 *
 * All side effects sit behind SandboxDeps, so tests feed fakes and only the
 * entries read the environment.
 */

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { real } from '../_shared/edit-detect.ts';
import { HOST_DENIED, OPERATION_NOT_PERMITTED, QUOTED_PERMISSION } from '../constants/denials.ts';
import { GIT_TIMEOUT_MS, TEMP_NAME_BYTES, TEMP_ROOTS } from '../constants/limits.ts';
import { MISSING_BWRAP, MISSING_SEATBELT, OTHER_PLATFORM, SANDBOXED_NOTICE, WINDOWS_NOTICE } from '../constants/notices.ts';
import { ALLOW, DENY } from '../constants/policy.ts';
import type { Config, Policy } from '../types/policy.ts';
import type { SandboxDeps } from '../types/deps.ts';
import { shlexJoin, shlexSplit } from '../utils/shell.ts';
import { parseConfig } from '../utils/toml.ts';

/** The command to run instead, or the original one with a notice. */
export interface Wrap {
  readonly command: string;
  readonly notice: string | null;
  readonly sandboxed: boolean;
}

/** A refused write or host read out of the sandbox's own output. */
export interface Denial {
  readonly message: string;
  readonly path: string | null;
  readonly host: string | null;
}

/** The real collaborators: node builtins, git spawned with a prompt guard. */
export const realDeps = (env: NodeJS.ProcessEnv): SandboxDeps => ({
  platform: process.platform,
  stateDir: stateHome(env.VIBE_HOME),
  which: name => whichOnPath(env.PATH, name),
  git: (cwd, args) => {
    const done = spawnSync('git', [ '-C', cwd, ...args ], {
      encoding: 'utf8',
      timeout: GIT_TIMEOUT_MS,
      env: { ...env, GIT_TERMINAL_PROMPT: '0' },
    });

    if (undefined !== done.error || null === done.status || 0 !== done.status) {
      return null;
    }

    return done.stdout;
  },
  realpath: real,
  exists: p => existsSync(p),
  isFile: p => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  },
  readText: p => utf8Strict.decode(readFileSync(p)),
  mkdirs: p => {
    mkdirSync(p, { recursive: true });
  },
  writeNew: (folder, suffix, text) => {
    const target = path.join(folder, `tmp-${randomBytes(TEMP_NAME_BYTES).toString('hex')}${suffix}`);

    writeFileSync(target, text, 'utf8');

    return target;
  },
  rename: (from, to) => {
    renameSync(from, to);
  },
  env: name => env[name],
  homedir: () => homedir(),
  tmpdir: () => tmpdir(),
});

/** Decodes utf8 strictly, so an invalid config file throws like Python's read_text. */
const utf8Strict = new TextDecoder('utf-8', { fatal: true });

/** Finds an executable on a PATH value, like shutil.which. */
const whichOnPath = (pathEnv: string | undefined, name: string): string | null => {
  for (const dir of (pathEnv ?? '').split(':')) {
    if ('' === dir) {
      continue;
    }
    const candidate = path.join(dir, name);

    try {
      if (statSync(candidate).isFile()) {
        accessSync(candidate, constants.X_OK);

        return candidate;
      }
    } catch {
      // Not there, not a file or not executable: keep looking.
    }
  }

  return null;
};

/** Expands a leading tilde like os.path.expanduser. */
const expanduser = (p: string): string => {
  if ('~' === p) {
    return homedir();
  }

  if (p.startsWith('~/')) {
    return path.join(homedir(), p.slice(2));
  }

  return p;
};

/** The state folder for a VIBE_HOME value. Pure: the caller reads the environment. */
export const stateHome = (vibeHome: string | undefined): string => {
  const base = vibeHome ? expanduser(vibeHome) : path.join(homedir(), '.vibe');

  return path.join(base, 'mistty-hub', 'sandbox');
};

/** Splits like Python's str.splitlines. */
const splitLines = (text: string): string[] =>
  text.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/);

/** Only the string entries of a raw config list. */
const stringItems = (values: unknown): readonly string[] => {
  if (!Array.isArray(values)) {
    return [];
  }

  return values.filter((value): value is string => 'string' === typeof value);
};

/** The user's config. A missing, unreadable or damaged file keeps the wrap off. */
export const loadConfig = (deps: SandboxDeps, configPath?: string): Config => {
  const file = configPath ?? path.join(deps.stateDir, 'config.toml');
  let raw: Record<string, unknown>;

  try {
    raw = parseConfig(deps.readText(file));
  } catch {
    return { enabled: false, writable_paths: [], network: ALLOW };
  }

  return {
    enabled: true === raw.enabled,
    writable_paths: stringItems(raw.writable_paths),
    network: DENY === raw.network ? DENY : ALLOW,
  };
};

/** The policy for an explicit path list. */
export const policyForPaths = (paths: readonly string[], deps: SandboxDeps, network: string = ALLOW): Policy => ({
  enabled: true,
  network,
  writable: expandWriteRoots(paths, deps),
});

/** The policy for a cwd: the folder, its worktree and linked share, temp dirs and config paths. */
export const decide = (cwd: string, config: Config, deps: SandboxDeps): Policy => {
  if (!config.enabled) {
    return { enabled: false, network: config.network, writable: [] };
  }
  const roots = [ cwd ];
  const worktree = gitWorktreeRoot(cwd, deps);

  if (null !== worktree) {
    roots.push(worktree);
  }
  roots.push(...gitLinkedWorktreePaths(cwd, deps));
  roots.push(...tempRoots(deps));
  roots.push(...config.writable_paths);

  return { enabled: true, network: config.network, writable: expandWriteRoots(roots, deps) };
};

/** The command to run instead, or the original one with a notice. */
export const wrapCommand = (
  command: string,
  cwd: string,
  policy: Policy,
  deps: SandboxDeps,
  platform: string = deps.platform,
): Wrap => {
  if (!policy.enabled) {
    return { command, notice: null, sandboxed: false };
  }

  if ('win32' === platform) {
    return { command, notice: WINDOWS_NOTICE, sandboxed: false };
  }

  if ('darwin' === platform) {
    return wrapWithSeatbelt(command, policy, deps);
  }

  if (platform.startsWith('linux')) {
    return wrapWithBwrap(command, cwd, policy, deps);
  }

  return { command, notice: OTHER_PLATFORM, sandboxed: false };
};

/** Wraps with sandbox-exec and a profile file named by the policy's hash. */
const wrapWithSeatbelt = (command: string, policy: Policy, deps: SandboxDeps): Wrap => {
  const binary = deps.which('sandbox-exec');

  if (null === binary) {
    return { command, notice: MISSING_SEATBELT, sandboxed: false };
  }
  const profile = writeProfile(seatbeltProfile(policy), deps);
  const argv = [ binary, '-f', profile, shell(deps), '-c', command ];

  return { command: shlexJoin(argv), notice: SANDBOXED_NOTICE, sandboxed: true };
};

/** Wraps with bwrap, binding the writable paths and unsharing the network when denied. */
const wrapWithBwrap = (command: string, cwd: string, policy: Policy, deps: SandboxDeps): Wrap => {
  const binary = deps.which('bwrap');

  if (null === binary) {
    return { command, notice: MISSING_BWRAP, sandboxed: false };
  }
  const argv = bwrapArgv([ shell(deps), '-c', command ], cwd, policy, binary, deps);

  return { command: shlexJoin(argv), notice: SANDBOXED_NOTICE, sandboxed: true };
};

/** The shell the model writes for: bash when it exists, else sh. */
const shell = (deps: SandboxDeps): string => (deps.exists('/bin/bash') ? '/bin/bash' : '/bin/sh');

/** The seatbelt profile: deny by default, reads open, writes only where allowed. */
export const seatbeltProfile = (policy: Policy): string => {
  const lines = [
    '(version 1)',
    '(deny default)',
    '(allow process*)',
    '(allow signal)',
    '(allow sysctl-read)',
    '(allow mach*)',
    '(allow ipc*)',
    '(allow system-socket)',
    '(allow file-read*)',
    '(allow file-map-executable)',
    '(allow file-ioctl)',
    '(allow file-write* (subpath "/dev"))',
  ];

  for (const p of policy.writable) {
    lines.push(`(allow file-write* (subpath ${seatbeltString(p)}))`);
  }
  lines.push(DENY === policy.network ? '(deny network*)' : '(allow network*)');

  return lines.join('\n');
};

/** Quotes a path for a seatbelt subpath literal. */
const seatbeltString = (p: string): string => `"${p.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * One profile file per distinct policy, named by its hash and written once:
 * a file keeps the command on the approval card short.
 */
export const writeProfile = (text: string, deps: SandboxDeps): string => {
  const folder = path.join(deps.stateDir, 'profiles');
  const target = path.join(folder, `${createHash('sha256').update(text).digest('hex')}.sb`);

  if (!deps.isFile(target)) {
    deps.mkdirs(folder);
    const tmp = deps.writeNew(folder, '.tmp', text);

    deps.rename(tmp, target);
  }

  return target;
};

/** The bwrap argv: read-only root, writable binds, then the command after `--`. */
export const bwrapArgv = (
  argv: readonly string[],
  cwd: string,
  policy: Policy,
  bwrap: string,
  deps: SandboxDeps,
): string[] => {
  const command = [ bwrap, '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc' ];

  for (const p of bindSources(policy.writable, deps)) {
    command.push('--bind', p, p);
  }
  command.push('--die-with-parent');

  if (DENY === policy.network) {
    command.push('--unshare-net');
  }
  command.push('--chdir', cwd, '--', ...argv);

  return command;
};

/** The bind sources: existing paths only, no root, no duplicates. */
const bindSources = (paths: readonly string[], deps: SandboxDeps): string[] => {
  const seen: string[] = [];

  for (const p of paths) {
    if ('' === p || '/' === p || seen.includes(p)) {
      continue;
    }

    try {
      if (deps.exists(p)) {
        seen.push(p);
      }
    } catch {
      // A path that cannot be stat'ed is not bound.
    }
  }

  return seen;
};

/** Whether the command is already wrapped: its first word is a sandbox binary. */
export const isWrapped = (command: string): boolean => {
  let tokens: string[];

  try {
    tokens = shlexSplit(command);
  } catch {
    return false;
  }

  if (0 === tokens.length) {
    return false;
  }
  const name = path.basename(tokens[0] as string);

  return 'sandbox-exec' === name || 'bwrap' === name;
};

/** The refused write or host a sandbox's output reports, or null. */
export const denial = (text: string): Denial | null => {
  const permitted = OPERATION_NOT_PERMITTED.exec(text);

  if (null !== permitted) {
    const p = (permitted.groups?.path ?? '').trim();

    if ('' !== p) {
      return { message: `sandbox denied write to ${p}`, path: p, host: null };
    }
  }

  const quoted = QUOTED_PERMISSION.exec(text);

  if (null !== quoted) {
    const p = quoted[1] as string;

    return { message: `sandbox denied write to ${p}`, path: p, host: null };
  }

  const host = HOST_DENIED.exec(text);

  if (null === host) {
    return null;
  }
  const name = (host[1] as string).replace(/\.+$/, '');

  return { message: `sandbox denied network to ${name}`, path: null, host: name };
};

/** The git worktree root of a cwd, or null outside a repository or on a git error. */
export const gitWorktreeRoot = (cwd: string, deps: SandboxDeps): string | null => {
  const out = deps.git(cwd, [ 'rev-parse', '--show-toplevel' ]);

  if (null === out) {
    return null;
  }
  const trimmed = out.trim();

  return '' === trimmed ? null : trimmed;
};

/**
 * The paths a commit writes outside a linked worktree's own directory: its
 * git dir and the shared objects, plus the branch ref, its lock and its
 * reflog as files on seatbelt, as parent dirs on bwrap.
 */
export const gitLinkedWorktreePaths = (cwd: string, deps: SandboxDeps, perFile?: boolean): string[] => {
  const out = deps.git(cwd, [
    'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--symbolic-full-name', 'HEAD',
  ]);

  if (null === out) {
    return [];
  }
  const lines = splitLines(out);
  const gitDir = (lines[0] ?? '').trim();
  const commonDir = (lines[1] ?? '').trim();
  const ref = (lines[2] ?? '').trim();

  if ('' === gitDir || '' === commonDir) {
    return [];
  }
  const git = deps.realpath(gitDir);
  const common = deps.realpath(commonDir);

  if (git === common || path.dirname(git) !== path.join(common, 'worktrees')) {
    return [];
  }
  const paths = [ git, path.join(common, 'objects') ];

  if (isBranchRef(ref)) {
    const files = undefined !== perFile ? perFile : 'linux' !== deps.platform;

    paths.push(...refPaths(common, ref, files));
  }

  return paths;
};

/** Whether the ref is a branch under refs/heads with no empty or dot parts. */
const isBranchRef = (ref: string): boolean =>
  ref.startsWith('refs/heads/') && ref.split('/').every(part => '' !== part && '.' !== part && '..' !== part);

/** The ref's loose file, lock and reflog, or their parent dirs. */
const refPaths = (common: string, ref: string, perFile: boolean): string[] => {
  const loose = path.join(common, ref);
  const reflog = path.join(common, 'logs', ref);

  if (perFile) {
    return [ loose, `${loose}.lock`, reflog ];
  }

  return [ path.dirname(loose), path.dirname(reflog) ];
};

/** The writable roots, expanded to their abspath and realpath variants, deduplicated in order. */
export const expandWriteRoots = (paths: readonly string[], deps: SandboxDeps): string[] => {
  const ordered: string[] = [];

  for (const raw of paths) {
    for (const variant of pathVariants(raw, deps)) {
      if (!ordered.includes(variant)) {
        ordered.push(variant);
      }
    }
  }

  return ordered;
};

/** One path's variants: abspath, realpath, and the macOS /private twins. */
const pathVariants = (raw: string, deps: SandboxDeps): string[] => {
  const text = String(raw).trim();

  if ('' === text) {
    return [];
  }
  const expanded = path.resolve(expanduser(text));
  let resolved: string;

  try {
    resolved = deps.realpath(expanded);
  } catch {
    resolved = expanded;
  }
  const variants = [ expanded, resolved ];

  for (const item of [ expanded, resolved ]) {
    variants.push(...privateTwins(item));
  }

  return variants.filter((variant, index) => variants.indexOf(variant) === index);
};

/** macOS links /tmp and /var into /private; Seatbelt matches the real path. */
const privateTwins = (p: string): string[] => {
  if (p.startsWith('/var/') || p.startsWith('/tmp')) {
    return [ `/private${p}` ];
  }

  if (p.startsWith('/private/var/') || p.startsWith('/private/tmp')) {
    return [ p.slice('/private'.length) ];
  }

  return [];
};

/** The temp roots: the platform temp dir, its env names, then the fixed list. */
const tempRoots = (deps: SandboxDeps): string[] => {
  const roots = [ deps.tmpdir() ];

  for (const name of [ 'TMPDIR', 'TMP', 'TEMP' ]) {
    const value = deps.env(name);

    if (undefined !== value) {
      roots.push(value);
    }
  }
  roots.push(...TEMP_ROOTS);

  return roots;
};

/** The command the tool was asked to run, or null when the input names none. */
export const eventCommand = (toolInput: unknown): string | null => {
  if ('object' !== typeof toolInput || null === toolInput || Array.isArray(toolInput)) {
    return null;
  }
  const command = (toolInput as Record<string, unknown>).command;

  return 'string' === typeof command ? command : null;
};

/** The command's combined output, or null when it exited cleanly. */
export const outputText = (output: unknown, plain: unknown): string | null => {
  if ('object' !== typeof output || null === output || Array.isArray(output)) {
    return `${(plain as string | number | null) || ''}`;
  }
  const record = output as Record<string, unknown>;
  const returncode = record.returncode;

  // Python's `== 0` also accepts a JSON false.
  if (0 === returncode || false === returncode) {
    return null;
  }

  return `${(record.stdout as string | number | null) || ''}\n${(record.stderr as string | number | null) || ''}`;
};

/**
 * The hint for a refused write or host: what the sandbox denied and who can
 * allow it. Null for unwrapped, clean or unmatched output; never a retry.
 */
export const hint = (command: string | null, output: unknown, plain: unknown, deps: SandboxDeps): string | null => {
  if (null === command || !isWrapped(command)) {
    return null;
  }
  const text = outputText(output, plain);

  if (null === text) {
    return null;
  }
  const found = denial(text);

  if (null === found) {
    return null;
  }
  const config = path.join(deps.stateDir, 'config.toml');
  const fix = null !== found.host
    ? `The user can set network = "allow" in ${config}.`
    : `The user can add the folder to writable_paths in ${config}.`;

  return `${found.message}. ${fix} Ask them; do not retry the command another way.`;
};
