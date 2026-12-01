/**
 * The patcher's shapes: one bundled theme spec, one Mach-O section, one row
 * of the compiled theme table, the CLI's parsed arguments, and the pieces of
 * one applied theme's report. Types import nothing local.
 */

/** A theme key in lib/themes.json. */
export type ThemeKey = 'al-paper' | 'al-pit' | 'amber' | 'amber-dark';

/** One bundled theme: display name, dark flag, 19 slot colors as hex. */
export interface ThemeSpec {
  name: string;
  dark?: boolean;
  colors: string[];
}

/** The bundled themes, keyed by name in the JSON file. */
export type Themes = Record<string, ThemeSpec>;

/** One Mach-O section: segment, name, vaddr, size, file offset. */
export interface Section {
  seg: string;
  name: string;
  addr: number;
  size: number;
  offset: number;
}

/** One parsed theme row, as the list command reports it. */
export interface RowInfo {
  name: string;
  stored: string;
  dark: boolean;
  colors: string[];
}

/** The CLI's arguments after parsing. */
export interface CliArgs {
  path?: string;
  themes?: string;
  list: boolean;
  apply?: string;
  victim?: string;
  check: boolean;
  restore: boolean;
}

/** One applied theme's report: the line the CLI prints. */
export interface PatchReport {
  victim: string;
  shown: string;
  bytes: number;
  copies: number;
  row: number;
  warning: string;
}
