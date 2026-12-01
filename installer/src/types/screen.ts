/** The screen types: data the picker renders, free of ANSI and of IO. */

import type { Lang } from './args.js';

/** One plugin row: its name, its one-line description, and the twins it ships. */
export type Row = { readonly name: string; readonly description: string; readonly langs: readonly Lang[] };

/** One language twin and how many plugins ship it. */
export type Card = { readonly lang: Lang; readonly count: number };

/** What the reading sheet shows for one plugin, read once per session. */
export type SheetData = {
  readonly lead: string;
  readonly shownAt: string | null;
  readonly binds: readonly string[] | null;
  readonly folder: string;
  readonly url: string;
};

/** The plugin list, already filtered, plus the viewport size. */
export type PickerModel = {
  readonly rows: readonly Row[];
  readonly cursor: number;
  readonly selected: ReadonlySet<string>;
  readonly installed: ReadonlySet<string>;
  readonly fullCount: number;
  readonly query: string;
  readonly typing: boolean;
  readonly notice: string;
  readonly width: number;
  readonly height: number;
};

/** The reading sheet under a short list, plus the viewport size. */
export type SheetModel = {
  readonly rows: readonly Row[];
  readonly cursor: number;
  readonly selected: ReadonlySet<string>;
  readonly installed: ReadonlySet<string>;
  readonly fullCount: number;
  readonly sheet: SheetData;
  readonly width: number;
  readonly height: number;
};

/** The language step. `active` is the twin Enter will install. */
export type LanguageModel = {
  readonly cards: readonly Card[];
  readonly active: number;
  readonly width: number;
  readonly height: number;
};

/** The review step. `note` is empty when there is nothing extra to say. */
export type ReviewModel = {
  readonly names: readonly string[];
  readonly heldBack: number;
  readonly destination: string;
  readonly note: string;
  readonly width: number;
  readonly height: number;
};

/** The copy. `spin` replaces the mark on the active row. `active` is -1 when nothing is spinning. */
export type InstallModel = {
  readonly names: readonly string[];
  readonly active: number;
  readonly processed: number;
  readonly failed: ReadonlySet<string>;
  readonly spin: string;
  readonly width: number;
  readonly height: number;
};

/** The done screen. */
export type DoneModel = {
  readonly names: readonly string[];
  readonly destination: string;
  readonly width: number;
  readonly height: number;
};
