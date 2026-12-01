/**
 * The picker state: which screen is up, and the keys that move it.
 * Rendering lives in lib/screen.ts. This file has no ANSI and no IO.
 */

/** The screen the next key applies to. Installing is owned by the entry, between review and done. */
export type Phase = 'plugins' | 'detail' | 'language' | 'review' | 'done';

/** One picker. `selected` is never mutated in place. */
export type Picker = {
  readonly phase: Phase;
  readonly cursor: number;
  readonly twin: number;
  readonly selected: ReadonlySet<string>;
  readonly query: string;
  readonly typing: boolean;
  readonly notice: string;
};

/** A key the reducer understands. */
export type KeyAction =
  | { readonly kind: 'up' }
  | { readonly kind: 'down' }
  | { readonly kind: 'space' }
  | { readonly kind: 'enter' }
  | { readonly kind: 'esc' }
  | { readonly kind: 'backspace' }
  | { readonly kind: 'slash' }
  | { readonly kind: 'install' }
  | { readonly kind: 'browse' }
  | { readonly kind: 'char'; readonly char: string };

/** What the entry should do after the state update. */
export type Effect = 'stay' | 'quit' | 'install' | 'browse' | 'close';
