/**
 * The picker reducer: keys in, the next state out. No terminal, no clock.
 * Buttons on the screens are captions for Enter and Escape, so this never
 * moves a second focus. The catalog gates its filter behind a slash, and
 * the reading sheet keeps the same cursor the catalog moved.
 */

import { SELECT_ONE } from '../constants/messages.js';
import type { Lang } from '../types/args.js';
import type { Effect, KeyAction, Picker } from '../types/picker.js';
import type { Card, Row } from '../types/screen.js';

/** A fresh picker, sitting on the plugin list with nothing selected. */
export const initialPicker = (): Picker => ({
  phase: 'plugins',
  cursor: 0,
  twin: 0,
  selected: new Set<string>(),
  query: '',
  typing: false,
  notice: '',
});

/** Where each query letter lands in `name`, or null when the name does not hold it. */
export const matchAt = (name: string, query: string): readonly number[] | null => {
  const found: number[] = [];
  let at = 0;

  for (const letter of query) {
    const index = name.indexOf(letter, at);

    if (-1 === index) {
      return null;
    }
    found.push(index);
    at = index + 1;
  }

  return found;
};

/** The rows whose names hold `query` as a subsequence, in the order given. */
export const matching = (rows: readonly Row[], query: string): readonly Row[] =>
  rows.filter(row => null !== matchAt(row.name, query));

/**
 * The one language every selected plugin ships.
 * Two shared languages still need a choice. None means the step must ask.
 */
const sharedLang = (rows: readonly Row[], selected: ReadonlySet<string>): Lang | null => {
  const chosen = rows.filter(row => selected.has(row.name));

  if (0 === chosen.length) {
    return null;
  }
  const common = ([ 'python', 'javascript' ] as const).filter(lang => chosen.every(row => row.langs.includes(lang)));

  return 1 === common.length ? common[ 0 ] ?? null : null;
};

/** The card index of `lang`, or the first card when the list does not hold it. */
const twinOf = (cards: readonly Card[], lang: Lang): number => {
  const index = cards.findIndex(card => card.lang === lang);

  return 0 > index ? 0 : index;
};

/** A stay: the same state, nothing for the entry to do. */
const stay = (state: Picker): { readonly state: Picker; readonly effect: Effect } => ({ state, effect: 'stay' });

/** Up or down inside the current matches, without leaving a notice behind. */
const move = (state: Picker, action: KeyAction, last: number): { readonly state: Picker; readonly effect: Effect } => {
  const cursor = 'up' === action.kind
    ? Math.max(0, state.cursor - 1)
    : Math.min(last, state.cursor + 1);

  return { state: { ...state, cursor, notice: '' }, effect: 'stay' };
};

/** Space: pick or drop the cursor row. */
const toggle = (state: Picker, list: readonly Row[]): { readonly state: Picker; readonly effect: Effect } => {
  const name = list[ state.cursor ]?.name;

  if (undefined === name) {
    return stay(state);
  }
  const selected = new Set(state.selected);

  if (selected.has(name)) {
    selected.delete(name);
  } else {
    selected.add(name);
  }

  return { state: { ...state, selected, notice: '' }, effect: 'stay' };
};

/** `i`: to review, or to the language step when the picks share no twin. */
const installKeys = (state: Picker, rows: readonly Row[], cards: readonly Card[]): { readonly state: Picker; readonly effect: Effect } => {
  if (0 === state.selected.size) {
    return { state: { ...state, notice: SELECT_ONE }, effect: 'stay' };
  }

  const shared = sharedLang(rows, state.selected);

  if (null !== shared) {
    return { state: { ...state, phase: 'review', twin: twinOf(cards, shared), notice: '' }, effect: 'stay' };
  }

  return { state: { ...state, phase: 'language', notice: '' }, effect: 'stay' };
};

/** The catalog while typing: every letter refines, Enter keeps, Escape clears. */
const typingKeys = (state: Picker, action: KeyAction, last: number): { readonly state: Picker; readonly effect: Effect } => {
  if ('char' === action.kind) {
    if (!/^[\w-]$/.test(action.char)) {
      return stay(state);
    }

    return { state: { ...state, query: `${state.query}${action.char}`, cursor: 0, notice: '' }, effect: 'stay' };
  }

  if ('install' === action.kind) {
    return { state: { ...state, query: `${state.query}i`, cursor: 0, notice: '' }, effect: 'stay' };
  }

  if ('browse' === action.kind) {
    return { state: { ...state, query: `${state.query}o`, cursor: 0, notice: '' }, effect: 'stay' };
  }

  if ('backspace' === action.kind) {
    if ('' === state.query) {
      return stay(state);
    }

    return { state: { ...state, query: state.query.slice(0, -1), cursor: 0, notice: '' }, effect: 'stay' };
  }

  if ('enter' === action.kind) {
    return { state: { ...state, typing: false, notice: '' }, effect: 'stay' };
  }

  if ('esc' === action.kind) {
    return { state: { ...state, query: '', typing: false, cursor: 0, notice: '' }, effect: 'stay' };
  }

  if ('up' === action.kind || 'down' === action.kind) {
    return move(state, action, last);
  }

  return stay(state);
};

/** The catalog with the filter closed or kept: letters wait for the slash. */
const catalogKeys = (
  state: Picker,
  action: KeyAction,
  list: readonly Row[],
  rows: readonly Row[],
  cards: readonly Card[],
  last: number,
): { readonly state: Picker; readonly effect: Effect } => {
  if (state.typing) {
    return typingKeys(state, action, last);
  }

  if ('slash' === action.kind) {
    return { state: { ...state, typing: true, cursor: 0, notice: '' }, effect: 'stay' };
  }

  if ('up' === action.kind || 'down' === action.kind) {
    return move(state, action, last);
  }

  if ('space' === action.kind) {
    return toggle(state, list);
  }

  if ('install' === action.kind) {
    return installKeys(state, rows, cards);
  }

  if ('enter' === action.kind) {
    if (undefined === list[ state.cursor ]?.name) {
      return stay(state);
    }

    return { state: { ...state, phase: 'detail', notice: '' }, effect: 'stay' };
  }

  if ('esc' === action.kind) {
    if ('' !== state.query) {
      return { state: { ...state, query: '', cursor: 0, notice: '' }, effect: 'stay' };
    }

    return { state, effect: 'quit' };
  }

  return stay(state);
};

/** The reading sheet: the cursor row is the sheet's subject. */
const sheetKeys = (
  state: Picker,
  action: KeyAction,
  list: readonly Row[],
  rows: readonly Row[],
  cards: readonly Card[],
  last: number,
): { readonly state: Picker; readonly effect: Effect } => {
  if ('up' === action.kind || 'down' === action.kind) {
    return move(state, action, last);
  }

  if ('space' === action.kind) {
    return toggle(state, list);
  }

  if ('install' === action.kind) {
    return installKeys(state, rows, cards);
  }

  if ('esc' === action.kind) {
    return { state: { ...state, phase: 'plugins', notice: '' }, effect: 'stay' };
  }

  if ('browse' === action.kind) {
    return { state, effect: 'browse' };
  }

  return stay(state);
};

/** The next state, plus what the entry should do besides repainting. */
export const reduce = (state: Picker, action: KeyAction, rows: readonly Row[], cards: readonly Card[]):
{ readonly state: Picker; readonly effect: Effect } => {
  if ('done' === state.phase) {
    return 'enter' === action.kind || 'esc' === action.kind
      ? { state, effect: 'close' }
      : { state, effect: 'stay' };
  }

  if ('review' === state.phase) {
    if ('enter' === action.kind) {
      return { state, effect: 'install' };
    }

    if ('esc' === action.kind) {
      const back = null === sharedLang(rows, state.selected) ? 'language' : 'plugins';

      return { state: { ...state, phase: back }, effect: 'stay' };
    }

    return { state, effect: 'stay' };
  }

  if ('language' === state.phase) {
    if ('up' === action.kind) {
      return { state: { ...state, twin: Math.max(0, state.twin - 1) }, effect: 'stay' };
    }

    if ('down' === action.kind) {
      const last = Math.max(0, cards.length - 1);

      return { state: { ...state, twin: Math.min(last, state.twin + 1) }, effect: 'stay' };
    }

    if ('enter' === action.kind) {
      return { state: { ...state, phase: 'review' }, effect: 'stay' };
    }

    if ('esc' === action.kind) {
      return { state: { ...state, phase: 'plugins' }, effect: 'stay' };
    }

    return { state, effect: 'stay' };
  }

  const list = matching(rows, state.query);
  const last = Math.max(0, list.length - 1);

  if ('detail' === state.phase) {
    return sheetKeys(state, action, list, rows, cards, last);
  }

  return catalogKeys(state, action, list, rows, cards, last);
};
