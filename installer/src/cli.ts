#!/usr/bin/env node
/**
 * The mistty-hub installer entry. Parses one command line, runs it, prints
 * one line per result and sets the exit code; never calls process.exit, so
 * stdout always flushes. With no arguments it opens the picker on the
 * alternate screen: plugins, language, review, then the copy, then a done
 * screen that waits for a key. The entry owns the keys and the terminal.
 * lib/screen.js renders and lib/picker.js decides. Neither knows a
 * terminal exists. The `demo-anim` command plays the animation prototypes.
 */

import { spawn } from 'node:child_process';
import * as readline from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDraw, fadeRamp, play, progressBar, rowSlide, spinnerFrame, swapInPlace, toggleFlip } from './lib/anim.js';
import { CHECK_CADENCE_MS, FADE_CADENCE_MS, PROGRESS_WIDTH, ROW_SLIDE_CADENCE_MS, SPINNER_CADENCE_MS } from './constants/anim.js';
import { SPINNERS } from './constants/spinners.js';
import { CANCELLED, INSTALL_CANCELLED, NO_SOURCE, USAGE } from './constants/messages.js';
import { installOne, listRows, readSheet, realProbe, resolveSource, runAdd, twinCounts } from './lib/add.js';
import { initialPicker, matching, reduce } from './lib/picker.js';
import { COLUMNS, contentBox, letterbox, ROWS } from './lib/place.js';
import { doneFrame, installFrame, languageFrame, pickerFrame, reviewFrame, sheetFrame } from './lib/screen.js';
import { parseArgs } from './utils/args.js';
import { vibeHome } from './utils/home.js';
import type { Lang } from './types/args.js';
import type { KeyAction, Picker } from './types/picker.js';
import type { Row, SheetData } from './types/screen.js';

/** One key press, as readline reports it. */
type Key = { readonly name?: string; readonly ctrl?: boolean; readonly meta?: boolean; readonly sequence?: string };

/** The installer package root, where the published tarball bundles plugins. */
const packageRoot = fileURLToPath(new URL('..', import.meta.url));

/** Spinner frames shown before each copy, long enough to see the glyph turn. */
const SPIN_TICKS = 6;

/** Spinner sets the demo walks, capped so a recording stays short. */
const DEMO_SETS = 6;

/** Progress bar steps in the demo ramp. */
const PROGRESS_STEPS = 12;

/** Rows the demo fade ramp covers. */
const RAMP_ROWS = 3;

/** Plays the six animation prototypes in sequence, labeled, for recording. */
const runDemoAnim = async (once: boolean): Promise<number> => {
  const label = (text: string): void => {
    process.stdout.write(`\n${text}\n`);
  };
  const rows = [ 'mistty-checks', 'mistty-style', 'mistty-hub', 'mistty-tmux' ];
  const walk = [ 0, 1, 2, rows.length - 1, 2, 1 ];

  for (let pass = 1; pass <= (once ? 1 : 2); pass += 1) {
    process.stdout.write(`pass ${pass}\n`);

    label('spinner');
    await play(Array.from({ length: 20 }, (_, i) => `${spinnerFrame(i)}  installing`), SPINNER_CADENCE_MS);

    label('spinner sets');

    for (const name of Object.keys(SPINNERS).slice(0, DEMO_SETS)) {
      const set = SPINNERS[ name ];
      const frames = Array.from({ length: set?.frames.length ?? 0 }, (_, i) => `${set?.frames[ i ] ?? ''}  ${name}`);

      await play(frames, set?.interval ?? SPINNER_CADENCE_MS);
    }

    label('progress bar');
    await play(Array.from({ length: PROGRESS_STEPS + 1 }, (_, i) => progressBar(i / PROGRESS_STEPS, PROGRESS_WIDTH)), SPINNER_CADENCE_MS);

    label('fade ramp');
    const ramp = fadeRamp(RAMP_ROWS).map(code => rows.slice(0, RAMP_ROWS)
      .map(row => ('' === code ? row : `\x1b[${code}m${row}\x1b[0m`))
      .join('\n'));

    await play(ramp, FADE_CADENCE_MS);

    label('row slide');
    await play(walk.map((active, index) => rowSlide(rows, active, walk[ index - 1 ] ?? active).join('\n')), ROW_SLIDE_CADENCE_MS);

    label('toggle flip');
    await play([ toggleFlip(false, 1), toggleFlip(true, 0), toggleFlip(true, 1) ], FADE_CADENCE_MS);

    label('check draw');
    await play([ checkDraw(0), checkDraw(1), checkDraw(2) ], CHECK_CADENCE_MS);
  }

  return 0;
};

/** A path under the user's home, shown with a leading tilde. */
const displayPath = (home: string): string => {
  const folder = `${home}/plugins`;
  const root = homedir();

  return folder.startsWith(root) ? `~${folder.slice(root.length)}` : folder;
};

/** The terminal, and the 80 by 24 frame that sits inside it. */
const viewport = (out: NodeJS.WriteStream): { width: number; height: number; columns: number; rows: number } => {
  const columns = out.columns && 0 < out.columns ? out.columns : COLUMNS;
  const rows = out.rows && 0 < out.rows ? out.rows : ROWS;
  const box = contentBox(columns, rows);

  return { columns, rows, width: box.width, height: box.height };
};

/** Paints one frame, letterboxed when the terminal is larger than 80 by 24. */
const paintOn = (
  out: NodeJS.WriteStream,
  lines: readonly string[],
  prev: string[] | null,
  columns: number,
  rows: number,
): string[] => {
  const placed = letterbox(lines, columns, rows);
  const body = null !== prev && prev.length === placed.length
    ? swapInPlace(prev, placed)
    : `\x1b[H${placed.join('\n')}\x1b[J`;

  out.write(`\x1b[?2026h${body}\x1b[?2026l`);

  return [ ...placed ];
};

/** Enters the alternate screen and hides the cursor. */
const enterScreen = (out: NodeJS.WriteStream): void => {
  out.write('\x1b[?1049h\x1b[?25l');
};

/** Restores the cursor, the primary screen, and cooked input. */
const leaveScreen = (out: NodeJS.WriteStream): void => {
  out.write('\x1b[?25h\x1b[?1049l');

  if (process.stdin.isTTY && process.stdin.isRaw) {
    process.stdin.setRawMode(false);
  }
  process.stdin.pause();
};

/** Maps one readline key onto a reducer action. Ctrl-C is not a reducer action. */
const toAction = (key: Key): KeyAction | 'ctrl' | null => {
  const name = key.name ?? '';

  if ('c' === name && true === key.ctrl) {
    return 'ctrl';
  }

  if ('up' === name || 'down' === name || 'space' === name || 'enter' === name || 'return' === name || 'escape' === name || 'backspace' === name) {
    if ('return' === name || 'enter' === name) {
      return { kind: 'enter' };
    }

    if ('escape' === name) {
      return { kind: 'esc' };
    }

    if ('up' === name || 'down' === name || 'space' === name || 'backspace' === name) {
      return { kind: name };
    }
  }

  if (undefined !== key.sequence && true !== key.ctrl && true !== key.meta) {
    if ('/' === key.sequence) {
      return { kind: 'slash' };
    }

    if ('i' === key.sequence) {
      return { kind: 'install' };
    }

    if ('o' === key.sequence) {
      return { kind: 'browse' };
    }

    if (/^[\w-]$/.test(key.sequence)) {
      return { kind: 'char', char: key.sequence };
    }
  }

  return null;
};

/** The next key, or a resize. */
const nextEvent = (out: NodeJS.WriteStream): Promise<{ kind: 'key'; key: Key } | { kind: 'resize' }> => new Promise(resolve => {
  const onKey = (_text: string, key: Key): void => {
    cleanup();
    resolve({ kind: 'key', key: key ?? {} });
  };
  const onResize = (): void => {
    cleanup();
    resolve({ kind: 'resize' });
  };
  const cleanup = (): void => {
    process.stdin.off('keypress', onKey);
    out.off('resize', onResize);
  };

  process.stdin.on('keypress', onKey);
  out.on('resize', onResize);
});

/** One key, a resize, or null when `ms` passes with neither. */
const waitEvent = (out: NodeJS.WriteStream, ms: number): Promise<Key | 'resize' | null> => new Promise(resolve => {
  const timer = setTimeout(() => {
    cleanup();
    resolve(null);
  }, ms);
  const onKey = (_text: string, key: Key): void => {
    cleanup();
    resolve(key ?? {});
  };
  const onResize = (): void => {
    cleanup();
    resolve('resize');
  };
  const cleanup = (): void => {
    clearTimeout(timer);
    process.stdin.off('keypress', onKey);
    out.off('resize', onResize);
  };

  process.stdin.on('keypress', onKey);
  out.on('resize', onResize);
});

/** Opens the picker and copies the chosen plugins. */
const runPicker = async (home: string, cwd: string): Promise<number> => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stdout.write('no terminal for the picker: name the plugin instead, e.g. mistty-hub add mistty-style\n');

    return 1;
  }

  const hubRoot = resolveSource(null, cwd, undefined, packageRoot);

  if (null === hubRoot) {
    process.stdout.write(`${NO_SOURCE}\n`);

    return 1;
  }
  const rows = listRows(hubRoot);

  if (0 === rows.length) {
    process.stdout.write('no plugins found in the hub\n');

    return 1;
  }
  const cards = twinCounts(hubRoot);
  const out = process.stdout;
  const destination = displayPath(home);

  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  enterScreen(out);

  let exitCode = 0;
  let epilogue = '';

  try {
    const outcome = await session(out, rows, cards, destination, hubRoot, home);

    exitCode = outcome.exitCode;
    epilogue = outcome.epilogue;
  } finally {
    leaveScreen(out);
  }

  if ('' !== epilogue) {
    out.write(`${epilogue}\n`);
  }

  return exitCode;
};

/** Opens `url` in the system browser. The child does not keep the installer alive. */
const openBrowser = (url: string): void => {
  if (!url.startsWith('https://')) {
    return;
  }
  let command = 'xdg-open';

  if ('win32' === process.platform) {
    command = 'cmd';
  } else if ('darwin' === process.platform) {
    command = 'open';
  }
  const args = 'win32' === process.platform ? [ '/c', 'start', '', url ] : [ url ];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });

  child.on('error', () => undefined);
  child.unref();
};

/** The plugins the home already holds, read once per session, never per paint. */
const installedNames = (rows: readonly Row[], home: string): ReadonlySet<string> =>
  new Set(rows.filter(row => realProbe.isDir(join(home, 'plugins', row.name))).map(row => row.name));

/** The picker session, already on the alternate screen. */
const session = async (
  out: NodeJS.WriteStream,
  rows: readonly Row[],
  cards: readonly { readonly lang: Lang; readonly count: number }[],
  destination: string,
  hubRoot: string,
  home: string,
): Promise<{ readonly exitCode: number; readonly epilogue: string }> => {
  let size = viewport(out);
  let picker: Picker = initialPicker();
  let note = '';
  let failures: readonly string[] = [];
  let prev: string[] | null = null;
  const installed = installedNames(rows, home);
  const sheets = new Map<string, SheetData>();

  /** The sheet data for one plugin, read from the hub once per session. */
  const sheetFor = (row: Row): SheetData => {
    const cached = sheets.get(row.name);

    if (undefined !== cached) {
      return cached;
    }
    const data = readSheet(hubRoot, row);

    sheets.set(row.name, data);

    return data;
  };

  const paint = (lines: readonly string[]): void => {
    prev = paintOn(out, lines, prev, size.columns, size.rows);
  };

  const draw = (): void => {
    size = viewport(out);
    const list = matching(rows, picker.query);

    if ('detail' === picker.phase) {
      const reading = list[ Math.min(picker.cursor, Math.max(0, list.length - 1)) ];

      if (undefined !== reading) {
        paint(sheetFrame({
          rows: list,
          cursor: picker.cursor,
          selected: picker.selected,
          installed,
          fullCount: rows.length,
          sheet: sheetFor(reading),
          width: size.width,
          height: size.height,
        }));

        return;
      }
      picker = { ...picker, phase: 'plugins' };
    }

    if ('plugins' === picker.phase) {
      paint(pickerFrame({
        rows: list,
        cursor: picker.cursor,
        selected: picker.selected,
        installed,
        fullCount: rows.length,
        query: picker.query,
        typing: picker.typing,
        notice: picker.notice,
        width: size.width,
        height: size.height,
      }));

      return;
    }

    if ('language' === picker.phase) {
      paint(languageFrame({ cards, active: picker.twin, width: size.width, height: size.height }));

      return;
    }

    if ('review' === picker.phase) {
      const names = rows.filter(row => picker.selected.has(row.name)).map(row => row.name);

      paint(reviewFrame({
        names,
        heldBack: rows.length - names.length,
        destination,
        note,
        width: size.width,
        height: size.height,
      }));

      return;
    }

    const names = rows.filter(row => picker.selected.has(row.name)).map(row => row.name);

    paint(doneFrame({ names, destination, width: size.width, height: size.height }));
  };

  draw();

  for (;;) {
    const event = await nextEvent(out);

    if ('resize' === event.kind) {
      prev = null;
      draw();
      continue;
    }
    const action = toAction(event.key);

    if ('ctrl' === action) {
      return { exitCode: 0, epilogue: CANCELLED };
    }

    if (null === action) {
      continue;
    }
    const before = picker.phase;
    const next = reduce(picker, action, rows, cards);

    picker = next.state;

    if ('review' === picker.phase && ('language' === before || 'plugins' === before || 'detail' === before)) {
      note = '';
    }

    if ('quit' === next.effect) {
      return { exitCode: 0, epilogue: CANCELLED };
    }

    if ('close' === next.effect) {
      return { exitCode: 0 === failures.length ? 0 : 1, epilogue: failures.join('\n') };
    }

    if ('browse' === next.effect) {
      const shown = matching(rows, picker.query);
      const reading = shown[ Math.min(picker.cursor, Math.max(0, shown.length - 1)) ];

      if (undefined !== reading) {
        openBrowser(sheetFor(reading).url);
      }
    }

    if ('install' === next.effect) {
      const selected = picker.selected;
      const names = rows.filter(row => selected.has(row.name)).map(row => row.name);
      const lang: Lang = cards[ picker.twin ]?.lang ?? 'python';
      const run = await copyAll(out, names, lang, hubRoot, home);

      if (run.hardStop) {
        const lines = 0 < run.installed.length ? [ `${run.installed.length} installed`, ...run.failed ] : run.failed;

        return { exitCode: 0 === run.failed.length ? 0 : 1, epilogue: 0 === lines.length ? CANCELLED : lines.join('\n') };
      }

      if (0 === run.installed.length && run.cancelled) {
        note = INSTALL_CANCELLED;
        failures = [];
        picker = { ...picker, phase: 'review' };
        prev = null;
        draw();
        continue;
      }

      if (0 === run.installed.length) {
        return { exitCode: 1, epilogue: run.failed.join('\n') };
      }
      failures = run.failed;
      picker = { ...picker, phase: 'done', selected: new Set(run.installed) };
      prev = null;
      draw();
      continue;
    }

    draw();
  }
};

/** Copies one plugin at a time, spinning between them. Escape stops the rest. */
const copyAll = async (
  out: NodeJS.WriteStream,
  names: readonly string[],
  lang: Lang,
  hubRoot: string,
  home: string,
): Promise<{
  readonly installed: readonly string[];
  readonly failed: readonly string[];
  readonly cancelled: boolean;
  readonly hardStop: boolean;
}> => {
  const installed: string[] = [];
  const failed: string[] = [];
  const failedNames = new Set<string>();
  let prev: string[] | null = null;
  const paint = (lines: readonly string[]): void => {
    const size = viewport(out);

    prev = paintOn(out, lines, prev, size.columns, size.rows);
  };
  const frame = (active: number, processed: number): void => {
    const size = viewport(out);

    paint(installFrame({
      names,
      active,
      processed,
      failed: failedNames,
      spin: spinnerFrame(0),
      width: size.width,
      height: size.height,
    }));
  };

  for (let index = 0; index < names.length; index += 1) {
    const name = names[ index ] ?? '';

    for (let tick = 0; tick < SPIN_TICKS; tick += 1) {
      const size = viewport(out);

      paint(installFrame({
        names,
        active: index,
        processed: index,
        failed: failedNames,
        spin: spinnerFrame(tick),
        width: size.width,
        height: size.height,
      }));
      const key = await waitEvent(out, SPINNER_CADENCE_MS);

      if ('resize' === key) {
        prev = null;
        continue;
      }

      if (null !== key && 'escape' === key.name) {
        return { installed, failed, cancelled: true, hardStop: false };
      }

      if (null !== key && 'c' === key.name && true === key.ctrl) {
        return { installed, failed, cancelled: true, hardStop: true };
      }
    }
    const outcome = installOne(hubRoot, name, lang, home);

    if (null === outcome || 'no-twin' === outcome.kind) {
      failedNames.add(name);
      failed.push(outcome?.message ?? `${name}: install failed`);
    } else {
      installed.push(name);
    }
    frame(-1, index + 1);
  }

  return { installed, failed, cancelled: false, hardStop: false };
};

/** Reads the command line and answers with the process exit code. */
const main = async (argv: readonly string[]): Promise<number> => {
  if (0 === argv.length) {
    return runPicker(vibeHome(process.env), process.cwd());
  }

  if ('demo-anim' === argv[ 0 ]) {
    return runDemoAnim(argv.includes('--once'));
  }

  const parsed = parseArgs(argv);

  if ('error' in parsed) {
    process.stdout.write(`${USAGE}\n`);

    return 1;
  }

  const { lines, exitCode } = runAdd(parsed.args, vibeHome(process.env), process.cwd(), packageRoot);

  for (const line of lines) {
    process.stdout.write(`${line}\n`);
  }

  return exitCode;
};

process.exitCode = await main(process.argv.slice(2));
