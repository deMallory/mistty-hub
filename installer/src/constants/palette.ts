/**
 * The installer palette, as 24-bit hex. The screen fills every cell: the pit
 * is the ground, ink is the name, secondary is the resting text, amber is
 * the step, the on-pill, the active row's accent, and the check.
 */

/** The ground painted behind every cell. */
export const PIT = '#110C14';
/**
 * A field dot. Ground mixed 36 percent of the way toward ink, the band's tint.
 * 17 + (239 - 17) * 0.36, and the same for the other channels.
 */
export const FIELD = '#615954';
/** Main text. */
export const INK = '#EFE3C6';
/** Descriptions, hints, empty step segments, the off pill. */
export const SECONDARY = '#948A9C';
/** Amber ramp stop kept for callers that still name the old muted gold. */
export const MUTED = '#CEA253';
/** Amber ramp stop for rules and the off-pill track. */
export const BORDER = '#6D4F2D';
/** The accent: diamond, filled step, on-pill, check. */
export const ACCENT = '#FEAE36';
/** The active row background. */
export const ACTIVE_BG = '#6D4F2D';
/** The on-toggle knob. */
export const TOGGLE_BLACK = '#1B120E';
/** The off-toggle knob on a dark ground. */
export const OFF_KNOB = '#A35F21';
/** Amber ramp stop, the old title bar. */
export const TITLEBAR_BG = '#451E0D';
