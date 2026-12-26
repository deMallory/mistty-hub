/**
 * One project's gate state: the on-disk format, and the store that reads and
 * writes it. Byte-identical to the Python twin's state file: same folder,
 * same hashed file name, same four keys, same indent-2 JSON. All side
 * effects sit behind StateDeps, so tests feed an in-memory store; only the
 * entry reads the environment.
 */

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { real } from '../_shared/edit-detect.ts';
import { ALIASES, DEFAULT_MODE, GATES, MODES } from '../constants/modes.ts';
import { LEASE_SECONDS } from '../constants/wordings.ts';
import { defined } from '../utils/defined.ts';
import type { GateState, GateVariant, Mode } from '../types/gate-state.ts';

const STATE_HASH_CHARS = 16;
const HEX_RADIX = 16;
const HEX_DIGITS = 4;
const MILLIS_PER_SECOND = 1000;
const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 10000;
const LOCK_POLL_MS = 5;
const LOCK_WORD_BYTES = 4;

// The lease lifetime belongs to the wording that names it; the store reads it
// here, so a caller that already holds the store needs one import.
export { LEASE_SECONDS };

const heldLocks = new Set<string>();

const isEexist = (error: unknown): boolean =>
  isRecord(error) && 'EEXIST' === error.code;

/** Sleeps synchronously so the lock retry runs on the main thread. */
const sleepMs = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(LOCK_WORD_BYTES)), 0, 0, ms);
};

/**
 * Holds an O_EXCL lock file until the returned release runs. A stale lock from
 * a crashed holder is broken after LOCK_STALE_MS; a nested acquire in this
 * process is a no-op.
 */
const acquireFileLock = (lockPath: string): (() => void) => {
  if (heldLocks.has(lockPath)) {
    return () => undefined;
  }

  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + LOCK_WAIT_MS;

  for (;;) {
    try {
      writeFileSync(lockPath, '', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      heldLocks.add(lockPath);

      return () => {
        heldLocks.delete(lockPath);

        try {
          unlinkSync(lockPath);
        } catch {
          // Already removed; release is idempotent enough.
        }
      };
    } catch (error) {
      if (!isEexist(error)) {
        throw error;
      }

      try {
        if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) {
          unlinkSync(lockPath);
        }
      } catch {
        // The lock vanished between stat and unlink; retry the create.
      }

      if (Date.now() > deadline) {
        throw new Error(`could not lock ${lockPath}`);
      }

      sleepMs(LOCK_POLL_MS);
    }
  }
};

/**
 * The side-effecting steps StateStore calls. home is the resolved state
 * folder; the file functions default to the real node:fs wrappers and realpath
 * to the shared prefix-resolving real().
 */
export interface StateDeps {
  home: string;
  readFile: (path: string) => string;
  writeFileAtomic: (path: string, text: string) => void;
  rename: (from: string, to: string) => void;
  remove: (path: string) => void;
  realpath: (path: string) => string;
  exists: (path: string) => boolean;
  lock: (path: string) => () => void;
}

/** Named collaborators for the store: the home is required, the rest default. */
export interface StateStoreOptions {
  home: string;
  deps?: Partial<Omit<StateDeps, 'home'>>;
}

/** Parses a mode name, honoring aliases; null when the closed set has no such mode. */
export const parseMode = (name: string): Mode | null => {
  const key = name.trim().toLowerCase();
  const resolved = ALIASES[key] ?? key;

  return MODES.find(mode => mode === resolved) ?? null;
};

/** Builds the one variant a mode has from the encoded form. */
export const decodeGate = (mode: Mode, approved: string[], rootCause: string): GateVariant => {
  if ('work' === mode) {
    return { mode, approved };
  }

  if ('debug' === mode) {
    return { mode, approved, rootCause };
  }

  if ('investigate' === mode) {
    return { mode, approved };
  }

  return { mode };
};

/** The gates the variant has opened; the fieldless variants have none. */
export const approvedOf = (state: GateState): string[] =>
  'approved' in state.gate ? state.gate.approved : [];

/** The recorded root cause, in debug mode; empty in every other mode. */
export const rootCauseOf = (state: GateState): string =>
  'debug' === state.gate.mode ? state.gate.rootCause : '';

/**
 * The on-disk form: the same four keys in the same order the format has
 * always used.
 */
export const encodedState = (state: GateState): Record<string, unknown> => ({
  project: state.project,
  mode: state.gate.mode,
  approved: approvedOf(state),
  root_cause: rootCauseOf(state),
});

/** The state file name for a project key: the first hash chars of its real path. */
export const hashProject = (project: string): string =>
  createHash('sha256').update(project).digest('hex').slice(0, STATE_HASH_CHARS);

/** Expands a leading tilde like Path.expanduser. */
const expanduser = (path: string): string =>
  path.startsWith('~') ? join(homedir(), path.slice(1)) : path;

/**
 * The state folder for a VIBE_HOME value. Pure: the caller reads the
 * environment, this function only resolves.
 */
export const stateHome = (vibeHome: string | undefined): string => {
  const base = vibeHome ? expanduser(vibeHome) : join(homedir(), '.vibe');

  return join(base, 'mistty-hub', 'gates');
};

/** JSON text in the state file's exact on-disk form: indent 2, non-ASCII escaped. */
const dumpState = (value: unknown): string =>
  JSON.stringify(value, null, 2).replace(/[^\x00-\x7f]/g, ch => {
    const hex = ch.charCodeAt(0).toString(HEX_RADIX).padStart(HEX_DIGITS, '0');

    return `\\u${hex}`;
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

const isErrno = (error: unknown): error is NodeJS.ErrnoException =>
  isRecord(error) && 'code' in error;

/**
 * Reads and writes the gate state files. One store per home; the entry
 * builds it once from the environment.
 */
export class StateStore {
  readonly #deps: StateDeps;

  constructor(options: StateStoreOptions) {
    this.#deps = { ...StateStore.defaults(), home: options.home, ...defined(options).deps };
  }

  static defaults(): Omit<StateDeps, 'home'> {
    return {
      readFile: path => readFileSync(path, 'utf8'),
      writeFileAtomic: (path, text) => {
        const folder = dirname(path);

        mkdirSync(folder, { recursive: true, mode: 0o700 });
        const temp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;

        try {
          writeFileSync(temp, text, { encoding: 'utf8', mode: 0o600 });
          renameSync(temp, path);
        } catch (error) {
          try {
            unlinkSync(temp);
          } catch {
            // The temp file never landed; nothing to clean.
          }
          throw error;
        }
      },
      rename: (from, to) => {
        renameSync(from, to);
      },
      remove: path => {
        unlinkSync(path);
      },
      realpath: real,
      exists: path => existsSync(path),
      lock: path => acquireFileLock(`${path}.lock`),
    };
  }

  /** The resolved state folder this store reads and writes. */
  get home(): string {
    return this.#deps.home;
  }

  /**
   * The project's real path: the key the state file name hashes. Resolved by
   * the realpath dep alone; a path it cannot resolve throws, and the envelope
   * fails closed.
   */
  projectKey(folder: string): string {
    return this.#deps.realpath(folder);
  }

  /** The state file for a project key. */
  statePath(project: string): string {
    return join(this.#deps.home, `${hashProject(project)}.json`);
  }

  /**
   * Loads the project's state, or null when the gate is off. Off means no
   * state file or the explicit off marker; the marker never loads as a
   * damaged state. A damaged file fails closed, in the strictest mode, with
   * a stderr line, until rewritten.
   */
  load(folder: string): GateState | null {
    const deps = this.#deps;
    const project = this.projectKey(folder);
    let raw: unknown;

    try {
      raw = JSON.parse(deps.readFile(this.statePath(project)));
    } catch (error) {
      if (isErrno(error) && 'ENOENT' === error.code) {
        return null;
      }

      // The damaged-state line is a stderr diagnostic; stdout stays the reply channel.
      process.stderr.write(`unreadable gate state, failing closed: ${error instanceof Error ? error.message : String(error)}\n`);
      raw = null;
    }

    if (!isRecord(raw)) {
      return { project, gate: decodeGate('review', [], '') };
    }

    if (true === raw.off) {
      // The explicit off marker reads as off, exactly like no file.
      return null;
    }

    const mode = parseMode(String(raw.mode ?? '')) ?? 'review';
    const approvedRaw = raw.approved;
    const approved = Array.isArray(approvedRaw)
      ? approvedRaw.filter((gate): gate is string => 'string' === typeof gate && GATES.some(known => known === gate))
      : [];
    const rootCause = 'string' === typeof raw.root_cause ? raw.root_cause : '';

    return { project, gate: decodeGate(mode, approved, rootCause) };
  }

  /**
   * Writes the state file atomically: temp file in the same folder, then
   * rename, so a hook never reads half a file. Returns the path written.
   */
  save(state: GateState): string {
    const path = this.statePath(state.project);

    this.#deps.writeFileAtomic(path, dumpState(encodedState(state)));

    return path;
  }

  /**
   * Pins the gate off: writes the explicit off marker instead of deleting.
   * The marker is written even when no state file existed, so a fresh folder
   * stays off across sessions. Returns true when a mode was set, false when
   * the gate was already off (no file or the marker).
   */
  remove(folder: string): boolean {
    const project = this.projectKey(folder);
    const existed = null !== this.load(folder);

    // Write then rename, so a hook never reads half a file.
    this.#deps.writeFileAtomic(this.statePath(project), dumpState({ project, off: true }));

    return existed;
  }

  /**
   * Applies the default mode once, only when no state file exists at all.
   * An off marker, a damaged file or any set mode is kept untouched. Returns
   * the state written, or null when the folder was already configured.
   */
  ensureDefault(folder: string): GateState | null {
    if (this.has(folder)) {
      return null;
    }

    const state: GateState = { project: this.projectKey(folder), gate: decodeGate(DEFAULT_MODE, [], '') };

    this.save(state);

    return state;
  }

  /** Whether a state file exists for the folder. */
  has(folder: string): boolean {
    return this.#deps.exists(this.statePath(this.projectKey(folder)));
  }

  /** The one lease file a project has, beside its state file. */
  leasePath(project: string): string {
    return this.statePath(project).replace(/\.json$/, '.yes.json');
  }

  /** Live lease entries from the project's lease file, old or new format. */
  #leaseEntries(project: string): { class: string; created: number }[] {
    let raw: unknown;

    try {
      raw = JSON.parse(this.#deps.readFile(this.leasePath(project)));
    } catch {
      return [];
    }

    let items: unknown[];

    if (isRecord(raw) && Array.isArray(raw.leases)) {
      items = raw.leases;
    } else if (isRecord(raw) && 'class' in raw) {
      items = [ raw ];
    } else {
      return [];
    }
    const now = Date.now() / MILLIS_PER_SECOND;

    return items.flatMap(item => {
      if (!isRecord(item) || 'string' !== typeof item.class) {return []}
      const created = item.created;

      if ('number' !== typeof created || !Number.isFinite(created)) {return []}

      if (now - created > LEASE_SECONDS) {return []}

      return [ { class: item.class, created } ];
    });
  }

  /** Writes lease entries in the old single shape or the combined shape. */
  #writeLeaseEntries(project: string, entries: { class: string; created: number }[]): void {
    const path = this.leasePath(project);
    const payload = 1 === entries.length
      ? { project, class: (entries[0] as { class: string }).class, created: (entries[0] as { created: number }).created }
      : { project, leases: entries };

    this.#deps.writeFileAtomic(path, dumpState(payload));
  }

  /**
   * Writes the user's yes for one class, keeping other live yeses. Leases
   * share one file per project, so several yeses can stand together and a
   * compound command needs one for every shared class it reaches.
   */
  grantLease(project: string, cls: string): string {
    const path = this.leasePath(project);
    const release = this.#deps.lock(path);

    try {
      const entries = this.#leaseEntries(project).filter(entry => entry.class !== cls);

      entries.push({ class: cls, created: Date.now() / MILLIS_PER_SECOND });
      this.#writeLeaseEntries(project, entries);
    } finally {
      release();
    }

    return path;
  }

  /**
   * Whether a live, unused yes for this class stands at the lease path. A
   * missing, damaged or foreign lease reads as no lease, so the gate asks.
   */
  leased(folder: string, cls: string): boolean {
    return this.#leaseEntries(this.projectKey(folder)).some(entry => entry.class === cls);
  }

  /** Takes every named lease for one call, or none of them. */
  consumeLeases(folder: string, classes: readonly string[]): boolean {
    const project = this.projectKey(folder);
    const path = this.leasePath(project);
    let release: () => void;

    try {
      release = this.#deps.lock(path);
    } catch {
      return false;
    }

    try {
      const entries = this.#leaseEntries(project);
      const wanted = [ ...new Set(classes) ];
      const live = new Set(entries.map(entry => entry.class));

      if (wanted.some(cls => !live.has(cls))) {return false}
      const remaining = entries.filter(entry => !wanted.includes(entry.class));

      if (0 === remaining.length) {
        try {
          this.#deps.rename(path, `${path}.used`);
        } catch {
          return false;
        }

        return true;
      }

      try {
        this.#writeLeaseEntries(project, remaining);
      } catch {
        return false;
      }

      return true;
    } finally {
      release();
    }
  }

  /**
   * Takes the lease for one call: true for the call that consumed it. The
   * `.used` file stays behind and never reads as a lease.
   */
  consumeLease(folder: string, cls: string): boolean {
    return this.consumeLeases(folder, [ cls ]);
  }
}
