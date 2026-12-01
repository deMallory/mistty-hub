/**
 * The installer screens, pure: data in, ANSI lines out. Every frame is
 * exactly `height` lines, and every line is exactly `width` cells. Content
 * starts under the title. Spare rows sit above the hint.
 *
 * One row is a quiet cursor, an amber mark, the name, and one clause.
 * The clause clips on a word. A later step replaces the body. It does not
 * draw a card over the list.
 *
 * On a colored background, segments end with a scoped reset. A full reset
 * or a background-off inside a line punches a hole in the fill.
 */

import { ACCENT, INK, PIT, SECONDARY } from '../constants/palette.js';
import { LOAD_THEM, NO_MATCH } from '../constants/messages.js';
import { matchAt } from './picker.js';
import type { DoneModel, InstallModel, LanguageModel, PickerModel, ReviewModel, Row, SheetModel } from '../types/screen.js';
import { bgSpan, keepBold, keepFg, link, mark } from '../utils/ansi.js';

/** One hint group: a key with its verb, or a plain phrase that owns no key. */
type HintGroup = { readonly key: string; readonly verb: string } | { readonly plain: string };

/** The catalog with the filter closed. */
const HINT_CATALOG: readonly HintGroup[] = [
  { key: 'up/down', verb: 'move' },
  { key: 'space', verb: 'toggle' },
  { key: '/', verb: 'filters' },
  { key: 'enter', verb: 'reads' },
  { key: 'i', verb: 'installs' },
];

/** The catalog while typing. `type` is a verb here, not a key. */
const HINT_TYPING: readonly HintGroup[] = [
  { plain: 'type refines' },
  { key: 'esc', verb: 'clears' },
  { key: 'enter', verb: 'keeps the matches' },
];

/** The catalog while typing, with nothing left to read. */
const HINT_NO_MATCH: readonly HintGroup[] = [
  { plain: 'type refines' },
  { key: 'esc', verb: 'clears' },
];

/** The catalog with a kept filter. */
const HINT_KEPT: readonly HintGroup[] = [
  { key: 'up/down', verb: 'move' },
  { key: 'space', verb: 'toggle' },
  { key: 'esc', verb: 'clears the filter' },
  { key: 'enter', verb: 'reads' },
];

/** The sheet under the list. */
const HINT_SHEET: readonly HintGroup[] = [
  { key: 'esc', verb: 'closes' },
  { key: 'space', verb: 'toggles' },
  { key: 'i', verb: 'installs' },
  { key: 'o', verb: 'opens in browser' },
];

/** The language step. */
const HINT_LANGUAGE: readonly HintGroup[] = [
  { key: 'up/down', verb: 'chooses' },
  { key: 'enter', verb: 'continues' },
  { key: 'esc', verb: 'back' },
];

/** The review step. */
const HINT_REVIEW: readonly HintGroup[] = [
  { key: 'enter', verb: 'installs' },
  { key: 'esc', verb: 'back' },
];

/** The copy. */
const HINT_INSTALLING: readonly HintGroup[] = [
  { key: 'esc', verb: 'cancels the remaining plugins' },
];

/** The done screen. */
const HINT_DONE: readonly HintGroup[] = [
  { key: 'enter', verb: 'closes' },
];

/** The language facts beside each twin, in card order. */
const LANG_FACT: Readonly<Record<string, string>> = {
  python: 'stdlib hooks',
  javascript: 'node tests',
};

/** The language names as the step shows them. */
const LANG_LABEL: Readonly<Record<string, string>> = {
  python: 'Python',
  javascript: 'JavaScript',
};

/** The name column. The longest plugin name in the hub is 20 cells. */
const NAME_COL = 22;

/** Cells a lane spends on its cursor, mark and the spaces around them. */
const LANE_CHROME = 6;

/** SGR color and OSC 8 links take no cells. */
const ZERO_WIDTH = /\x1b\]8;[^\x07\x1b]*(?:\x1b\\|\x07)|\x1b\[[0-9;]*m/g;

/** The cell text of a line, with color and links removed. */
const cells = (text: string): string => text.replace(ZERO_WIDTH, '');

/** A string's cell count. SGR and OSC 8 links are zero width. Ambiguous glyphs count as one cell. */
export const visible = (text: string): number => cells(text).length;

/** Plain text clipped to `max` cells. */
const clip = (text: string, max: number): string => {
  if (0 >= max) {
    return '';
  }

  if (text.length <= max) {
    return text;
  }

  if (1 === max) {
    return '…';
  }

  return `${text.slice(0, max - 1)}…`;
};

/** A README clause with markdown links reduced to their labels. */
const clauseText = (text: string): string => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

/** Plain text clipped to `max` cells, breaking on a space when one fits. */
const clipWords = (text: string, max: number): string => {
  const plain = clauseText(text);

  if (0 >= max) {
    return '';
  }

  if (plain.length <= max) {
    return plain;
  }

  if (1 === max) {
    return '…';
  }
  const cut = plain.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  const base = 0 < space ? cut.slice(0, space).trimEnd() : cut;

  return `${base}…`;
};

/** `text` padded or clipped to exactly `width` cells. Clipping drops color. */
const fit = (text: string, width: number): string => {
  const gap = width - visible(text);

  if (0 <= gap) {
    return `${text}${' '.repeat(gap)}`;
  }

  return clip(cells(text), width);
};

/** One full-width line on the pit. */
const ground = (text: string, width: number): string => bgSpan(PIT, fit(text, width));

/** A blank pit line. */
const blank = (width: number): string => ground('', width);

/**
 * One blank between two components, taken from rows the text does not use.
 * A short frame keeps the text and skips the blank.
 */
const claim = (left: { n: number }): boolean => {
  if (0 >= left.n) {
    return false;
  }
  left.n -= 1;

  return true;
};

/** The title row: diamond and name on the left, the screen name on the right. */
const titleLine = (label: string, width: number): string => {
  const left = `${keepFg(SECONDARY, '◆')} ${keepFg(INK, 'mistty-hub')}`;
  const right = keepFg(SECONDARY, label);
  const gap = width - visible(left) - visible(right);

  return ground(0 <= gap ? `${left}${' '.repeat(gap)}${right}` : left, width);
};

/** One hint group: the key bold amber, the verb resting, one space between. */
const hintPart = (group: HintGroup): string =>
  'key' in group
    ? `${keepBold(ACCENT, group.key)} ${keepFg(SECONDARY, group.verb)}`
    : keepFg(SECONDARY, group.plain);

/** The hint row. Groups sit three spaces apart; a narrow frame shows fewer. */
const hintLine = (groups: readonly HintGroup[], width: number): string => {
  const parts = groups.map(hintPart);
  const joined = (kept: readonly string[]): string => kept.join('   ');

  while (1 < parts.length && width < visible(joined(parts))) {
    parts.pop();
  }

  return ground(fit(joined(parts), width), width);
};

/** A fact under the rows, aligned with the name column. */
const factLine = (text: string, hex: string, width: number): string => ground(keepFg(hex, clip(`     ${text}`, width)), width);

/**
 * One list row. The cursor is `>` in the resting color. The mark is amber.
 * Names stay ink, except the letters the query matched, which turn amber.
 * `mark` is a single cell, or a space when the row is idle.
 */
const lane = (cursor: boolean, glyph: string, name: string, clause: string, width: number, hits: readonly number[] = []): string => {
  const nameRoom = Math.max(1, Math.min(NAME_COL, width - LANE_CHROME));
  const cursorText = cursor ? keepFg(SECONDARY, '>') : ' ';
  const markText = ' ' === glyph ? ' ' : keepFg(ACCENT, clip(glyph, 1));
  const shown = clip(name, nameRoom);
  const colored = paintName(shown, hits);
  const padded = `${colored}${' '.repeat(Math.max(0, nameRoom - shown.length))}`;
  const head = ` ${cursorText} ${markText} ${padded} `;
  const room = Math.max(0, width - visible(head));

  return ground(`${head}${keepFg(SECONDARY, clipWords(clause, room))}`, width);
};

/** A name with the matched letters in accent and the rest in ink. */
const paintName = (name: string, hits: readonly number[]): string => {
  if (0 === hits.length) {
    return keepFg(INK, name);
  }
  const hot = new Set(hits);
  const parts: string[] = [];

  for (let index = 0; index < name.length;) {
    const accent = hot.has(index);
    let run = '';

    while (index < name.length && hot.has(index) === accent) {
      run += name[ index ];
      index += 1;
    }
    parts.push(keepFg(accent ? ACCENT : INK, run));
  }

  return parts.join('');
};

/** The filter line: a resting hint when closed, the query and its block while typing, a held query when kept. */
const filterLine = (model: PickerModel, width: number): string => {
  if (!model.typing && '' === model.query) {
    return ground(keepFg(SECONDARY, '/ filter the hub'), width);
  }

  if (model.typing) {
    return ground(fit(`${keepFg(SECONDARY, '/')} ${keepFg(INK, model.query)}${mark(PIT, ACCENT, PIT, ' ')}`, width), width);
  }

  return ground(keepFg(SECONDARY, `/ ${model.query}`), width);
};

/** The hint row for the catalog, by filter state. */
const catalogHint = (model: PickerModel): readonly HintGroup[] => {
  if (model.typing) {
    return 0 === model.rows.length ? HINT_NO_MATCH : HINT_TYPING;
  }

  return '' === model.query ? HINT_CATALOG : HINT_KEPT;
};

/** Title, body from the top, spare pit, hint on the last row. */
const shell = (label: string, body: readonly string[], hint: readonly HintGroup[], width: number, height: number): string[] => {
  const lines: string[] = [ titleLine(label, width) ];
  const room = Math.max(0, height - 2);

  for (const line of body.slice(0, room)) {
    lines.push(line);
  }

  while (lines.length < height - 1) {
    lines.push(blank(width));
  }
  lines.push(hintLine(hint, width));

  return lines.slice(0, height);
};

/** The first visible row, so the cursor stays inside the window. */
const windowStart = (cursor: number, rows: number, count: number): number => {
  if (0 >= rows || count <= rows) {
    return 0;
  }

  return Math.min(count - rows, Math.max(0, cursor - rows + 1));
};

/** The row mark: a check for what is already on disk, a bullet for what this session picked. */
const markOf = (name: string, installed: ReadonlySet<string>, picked: ReadonlySet<string>): string => {
  if (installed.has(name)) {
    return '✓';
  }

  return picked.has(name) ? '●' : ' ';
};

/**
 * `1 to 12 of 12   ·   2 installed   ·   1 picked`: the visible window of the
 * current list, then the counts over the whole catalog.
 */
const statusText = (model: PickerModel, start: number, visible: number, notice: string): string => {
  const counts = `${model.installed.size} installed   ·   ${model.selected.size} picked`;

  if ('' !== notice) {
    return notice;
  }

  if (0 === model.rows.length || 0 === visible) {
    return `0 of ${model.fullCount}   ·   ${counts}`;
  }
  const from = start + 1;
  const to = start + Math.min(visible, model.rows.length - start);

  return `${from} to ${to} of ${model.fullCount}   ·   ${counts}`;
};

/** How many plugin rows fit once the filter and the status have a line each. */
const rowBudget = (height: number, count: number): { readonly filter: boolean; readonly status: boolean; readonly rows: number } => {
  const budget = Math.max(0, height - 2);
  const keepRow = 0 < count && 0 < budget;
  let rest = budget - (keepRow ? 1 : 0);
  const filter = 0 < rest;

  if (filter) {
    rest -= 1;
  }
  const status = 0 < rest;

  if (status) {
    rest -= 1;
  }

  return { filter, status, rows: Math.min(count, (keepRow ? 1 : 0) + rest) };
};

/** Step 1. The list is one line per plugin. */
export const pickerFrame = (model: PickerModel): string[] => {
  const { width, height } = model;
  const plan = rowBudget(height, model.rows.length);
  const cursor = Math.min(model.cursor, Math.max(0, model.rows.length - 1));
  const start = windowStart(cursor, plan.rows, model.rows.length);
  const room = Math.max(0, height - 2);
  const content = (plan.filter ? 1 : 0) + plan.rows + (plan.status ? 1 : 0);
  const left = { n: room - content };
  const gapStatus = plan.status && (plan.filter || 0 < plan.rows) && claim(left);
  const gapFilter = plan.filter && 0 < plan.rows && claim(left);
  const gapTitle = 0 < content && claim(left);
  const body: string[] = [];

  if (gapTitle) {
    body.push(blank(width));
  }

  if (plan.filter) {
    body.push(filterLine(model, width));
  }

  if (gapFilter) {
    body.push(blank(width));
  }

  for (let index = 0; index < plan.rows; index += 1) {
    const row: Row | undefined = model.rows[ start + index ];

    if (undefined === row) {
      break;
    }
    body.push(lane(
      start + index === cursor,
      markOf(row.name, model.installed, model.selected),
      row.name,
      row.description,
      width,
      matchAt(row.name, model.query) ?? [],
    ));
  }

  if (gapStatus) {
    body.push(blank(width));
  }

  if (plan.status) {
    let notice = model.notice;

    if ('' === notice && 0 === model.rows.length) {
      notice = NO_MATCH;
    }
    const text = statusText(model, start, plan.rows, notice);
    const colored = '' === notice ? keepFg(SECONDARY, text) : keepFg(ACCENT, text);

    body.push(ground(colored, width));
  }

  return shell('Catalog', body, catalogHint(model), width, height);
};

/** The sheet block: five cells in from the left, five from the right. */
const BLOCK_IN = 5;

/** The sheet's label column. Values start right after it. */
const LABEL_COL = 12;

/** Plain text wrapped on spaces; a word wider than the room breaks by force. */
const wrapWords = (text: string, width: number): readonly string[] => {
  if (0 >= width) {
    return [ '' ];
  }
  const lines: string[] = [];
  let line = '';

  for (const word of text.split(' ')) {
    let piece = word;

    while (piece.length > width) {
      if ('' !== line) {
        lines.push(line);
        line = '';
      }
      lines.push(piece.slice(0, width));
      piece = piece.slice(width);
    }

    if ('' === line) {
      line = piece;
    } else if (line.length + 1 + piece.length <= width) {
      line = `${line} ${piece}`;
    } else {
      lines.push(line);
      line = piece;
    }
  }

  if ('' !== line || 0 === lines.length) {
    lines.push(line);
  }

  return lines;
};

/** A URL wrapped after the last slash that fits, hard-broken when none fits. */
const wrapUrl = (url: string, width: number): readonly string[] => {
  if (0 >= width) {
    return [ '' ];
  }
  const lines: string[] = [];
  let rest = url;

  while (rest.length > width) {
    const cut = rest.slice(0, width);
    const slash = cut.lastIndexOf('/');

    if (0 <= slash) {
      lines.push(rest.slice(0, slash + 1));
      rest = rest.slice(slash + 1);
    } else {
      lines.push(cut);
      rest = rest.slice(width);
    }
  }

  if ('' !== rest || 0 === lines.length) {
    lines.push(rest);
  }

  return lines;
};

/** One sheet fact: its label, its color, and its wrapped value lines. */
type Fact = { readonly label: string; readonly accent: boolean; readonly href: string | null; readonly value: string[] };

/** The facts under the description, in sheet order, hooks first, the page last. */
const sheetFacts = (model: SheetModel, row: Row, valueW: number): readonly Fact[] => {
  const facts: Fact[] = [];
  const data = model.sheet;

  if (null !== data.shownAt) {
    facts.push({ label: 'shown at', accent: false, href: null, value: [ ...wrapWords(data.shownAt, valueW) ] });
  }

  if (null !== data.binds) {
    facts.push({ label: 'binds', accent: false, href: null, value: [ ...wrapWords(data.binds.join(', '), valueW) ] });
  }

  facts.push({ label: 'languages', accent: false, href: null, value: [ ...wrapWords(row.langs.join(', '), valueW) ] });
  facts.push({ label: 'folder', accent: false, href: null, value: [ ...wrapWords(data.folder, valueW) ] });
  facts.push({ label: 'OpenWiki', accent: true, href: data.url, value: [ ...wrapUrl(data.url, valueW) ] });

  return facts;
};

/** The rule over the sheet: one full-width row of dashes in accent. */
const ruleLine = (width: number): string => ground(keepFg(ACCENT, '-'.repeat(width)), width);

/** The sheet header: the name in ink, the state word resting at the block's right edge. */
const sheetHead = (model: SheetModel, row: Row, blockW: number, width: number): string => {
  let state = '';

  if (model.installed.has(row.name)) {
    state = 'Installed';
  } else if (model.selected.has(row.name)) {
    state = 'Picked';
  }

  if ('' === state) {
    return ground(`${' '.repeat(BLOCK_IN)}${keepFg(INK, clip(row.name, blockW))}`, width);
  }
  const name = clip(row.name, Math.max(1, blockW - state.length - 1));
  const gap = Math.max(1, blockW - name.length - state.length);

  return ground(`${' '.repeat(BLOCK_IN)}${keepFg(INK, name)}${' '.repeat(gap)}${keepFg(SECONDARY, state)}`, width);
};

/** One fact line: the label in its column, the value after it, continuations under the value. */
const factRow = (fact: Fact, index: number, width: number): string => {
  const head = 0 === index ? keepFg(SECONDARY, fact.label.padEnd(LABEL_COL)) : ' '.repeat(LABEL_COL);
  const value = fact.value[ index ] ?? '';
  const color = fact.accent ? ACCENT : INK;
  const painted = keepFg(color, value);
  const shown = null !== fact.href && '' !== value ? link(fact.href, painted) : painted;

  return ground(`${' '.repeat(BLOCK_IN)}${head}${shown}`, width);
};

/**
 * The reading sheet. The list stays above it: the cursor row and as many
 * neighbors as the catalog's working area leaves. The sheet and the list
 * together replace the filter, list and status block; the spare pit stays.
 * When that is still too tall, neighbors drop to the cursor row, then fact
 * lines from the bottom, then description lines from the end. One blank
 * line sits between the header and the description while any of it remains.
 * Further blanks, under the title, between the list and the rule, and
 * between the description and the facts, use only rows the text leaves free.
 */
/** Neighbor rows a sheet lists beside the reading row. */
const SHEET_NEIGHBORS = 3;

export const sheetFrame = (model: SheetModel): string[] => {
  const { width, height } = model;
  const blockW = Math.max(1, width - 2 * BLOCK_IN);
  const valueW = Math.max(1, blockW - LABEL_COL);
  const count = model.rows.length;
  const cursor = Math.min(model.cursor, Math.max(0, count - 1));
  const row: Row | undefined = model.rows[ cursor ];

  if (undefined === row) {
    return shell('Catalog', [], HINT_CATALOG, width, height);
  }

  const desc = '' === model.sheet.lead ? [] : wrapWords(model.sheet.lead, blockW);
  const facts = sheetFacts(model, row, valueW);
  const factLines = facts.reduce((sum, fact) => sum + fact.value.length, 0);

  const budget = Math.max(0, height - 2);
  const working = 2 + Math.min(model.fullCount, Math.max(0, budget - 2));
  const from = Math.max(0, cursor - 1);
  const to = Math.min(count - 1, cursor + 1);
  const neighbors = Math.min(SHEET_NEIGHBORS, working - (2 + desc.length + factLines));
  const listLen = Math.max(1, Math.min(to - from + 1, neighbors));
  const listStart = Math.max(from, cursor - listLen + 1);
  const listEnd = Math.min(to, listStart + listLen - 1);

  const keptDesc = [ ...desc ];
  const keptFacts = facts.map(fact => ({ ...fact }));

  const factCount = (): number => keptFacts.reduce((sum, fact) => sum + fact.value.length, 0);

  const total = (): number =>
    listLen + 2 + (0 < keptDesc.length ? 1 : 0) + keptDesc.length + factCount();

  while (total() > budget) {
    const last = keptFacts[ keptFacts.length - 1 ];

    if (undefined !== last && 0 < last.value.length) {
      last.value.pop();

      if (0 === last.value.length) {
        keptFacts.pop();
      }
      continue;
    }

    if (0 < keptDesc.length) {
      keptDesc.pop();
      continue;
    }

    break;
  }

  if (0 < keptDesc.length && keptDesc.length < desc.length) {
    const last = keptDesc[ keptDesc.length - 1 ] ?? '';

    keptDesc[ keptDesc.length - 1 ] = last.length < blockW ? `${last}…` : `${last.slice(0, blockW - 1)}…`;
  }

  const left = { n: budget - total() };
  const gapFacts = 0 < factCount() && claim(left);
  const gapList = claim(left);
  const gapTitle = claim(left);
  const body: string[] = [];

  if (gapTitle) {
    body.push(blank(width));
  }

  for (let index = listStart; index <= listEnd; index += 1) {
    const line: Row | undefined = model.rows[ index ];

    if (undefined === line) {
      break;
    }
    body.push(lane(index === cursor, markOf(line.name, model.installed, model.selected), line.name, line.description, width));
  }

  if (gapList) {
    body.push(blank(width));
  }

  body.push(ruleLine(width));
  body.push(sheetHead(model, row, blockW, width));

  if (0 < keptDesc.length) {
    body.push(blank(width));
  }

  for (const line of keptDesc) {
    body.push(ground(`${' '.repeat(BLOCK_IN)}${keepFg(INK, line)}`, width));
  }

  if (gapFacts) {
    body.push(blank(width));
  }

  for (const fact of keptFacts) {
    for (let index = 0; index < fact.value.length; index += 1) {
      body.push(factRow(fact, index, width));
    }
  }

  return shell(row.name, body, HINT_SHEET, width, height);
};

/** Step for the twin, asked only when the selection does not already share one. */
export const languageFrame = (model: LanguageModel): string[] => {
  const { width } = model;
  const total = model.cards.reduce((max, card) => Math.max(max, card.count), 0);
  const rows = model.cards.map((card, index) => lane(
    index === model.active,
    index === model.active ? '●' : ' ',
    LANG_LABEL[ card.lang ] ?? card.lang,
    `${card.count} of ${total} · ${LANG_FACT[ card.lang ] ?? ''}`,
    width,
  ));
  const left = { n: Math.max(0, model.height - 2) - rows.length };
  const body = 0 < rows.length && claim(left) ? [ blank(width), ...rows ] : rows;

  return shell('Language', body, HINT_LANGUAGE, width, model.height);
};

/** The chosen names, where they will land, and how many stay off. */
export const reviewFrame = (model: ReviewModel): string[] => {
  const { width } = model;
  const stay = 1 === model.heldBack ? '1 plugin stays off.' : `${model.heldBack} plugins stay off.`;
  const facts = [ factLine(`Into ${model.destination}`, SECONDARY, width), factLine(stay, SECONDARY, width) ];

  if ('' !== model.note) {
    facts.push(factLine(model.note, ACCENT, width));
  }
  const room = Math.max(0, model.height - 2);
  const names = model.names.slice(0, Math.max(0, room - facts.length)).map(name => lane(false, '●', name, '', width));
  const left = { n: room - names.length - facts.length };
  const gapFacts = 0 < names.length && 0 < facts.length && claim(left);
  const gapTitle = 0 < names.length + facts.length && claim(left);
  const body = [
    ...(gapTitle ? [ blank(width) ] : []),
    ...names,
    ...(gapFacts ? [ blank(width) ] : []),
    ...facts,
  ];

  return shell('Review', body, HINT_REVIEW, width, model.height);
};

/** The copy. The spinner glyph is passed in, so this file does not own the clock. */
export const installFrame = (model: InstallModel): string[] => {
  const { width } = model;
  const count = factLine(`${model.processed} of ${model.names.length}`, SECONDARY, width);
  const room = Math.max(0, model.height - 2);
  const nameRoom = Math.max(0, room - 1);
  const focus = 0 <= model.active ? model.active : Math.max(0, model.processed - 1);
  const start = windowStart(focus, nameRoom, model.names.length);
  const shown = Math.min(nameRoom, Math.max(0, model.names.length - start));
  const left = { n: room - shown - 1 };
  const gapCount = claim(left);
  const gapTitle = claim(left);
  const body: string[] = [];

  if (gapTitle) {
    body.push(blank(width));
  }

  for (let index = 0; index < nameRoom; index += 1) {
    const name = model.names[ start + index ];

    if (undefined === name) {
      break;
    }
    const at = start + index;
    let glyph = ' ';

    if (at < model.processed) {
      glyph = model.failed.has(name) ? '!' : '✓';
    } else if (at === model.active) {
      glyph = model.spin;
    }

    body.push(lane(false, '' === glyph ? ' ' : glyph, name, '', width));
  }

  if (gapCount) {
    body.push(blank(width));
  }
  body.push(count);

  return shell('Installing', body, HINT_INSTALLING, width, model.height);
};

/** The closing screen. The lead line is the one the user acts on. */
export const doneFrame = (model: DoneModel): string[] => {
  const { width, height } = model;
  const lead = ground(keepFg(INK, clip(LOAD_THEM, width)), width);
  const where = factLine(`Into ${model.destination}`, SECONDARY, width);
  const room = Math.max(0, height - 2);
  const names = model.names.slice(0, Math.max(0, room - 2)).map(name => lane(false, '✓', name, '', width));
  const left = { n: room - 2 - names.length };
  const gapNames = 0 < names.length && claim(left);
  const gapWhere = claim(left);
  const gapTitle = claim(left);
  const body = [
    ...(gapTitle ? [ blank(width) ] : []),
    lead,
    ...(gapNames ? [ blank(width) ] : []),
    ...names,
    ...(gapWhere ? [ blank(width) ] : []),
    where,
  ];

  return shell('Done', body, HINT_DONE, width, height);
};
