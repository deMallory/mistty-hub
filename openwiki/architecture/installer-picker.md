---
type: "Reference"
title: "The installer picker TUI"
openwiki_generated: true
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T18:36:13.449Z
sources:
  - id: openwiki-source-7a548cb6501e40e1994e45cf
    resource: repo://installer/package.json
  - id: openwiki-source-f7ffab3bbc7178066ddcad9c
    resource: repo://installer/src/cli.ts
  - id: openwiki-source-6f1262da59993e8d2004745f
    resource: repo://installer/src/constants/palette.ts
  - id: openwiki-source-1dbcbb1c86034282401194b2
    resource: repo://installer/src/constants/spinners.ts
  - id: openwiki-source-3ae881474f39d052c53d39c9
    resource: repo://installer/src/lib/anim.ts
  - id: openwiki-source-900ce14c45a9bf541cc9efaf
    resource: repo://installer/src/lib/screen.ts
generated: { by: "vibe", at: "2026-11-28T18:36:13.449Z" }
---


# The installer picker TUI

`node installer/dist/cli.js` opens a three-step picker in the terminal:
plugin toggles, language twin, review and install. It needs a real TTY and
runs on node >=22 with zero runtime dependencies; the only devDependencies
are exact-pinned TypeScript and @types/node with a committed lockfile.

## Flow

1. **plugins**: every hub plugin as a row with a letter tile (`❬M❭`), bold
   name, clipped description and a slider pill (`(━━━●)` on, `(●━━━)` off).
   Arrow keys move, space toggles, typing filters the list live (status bar
   shows `/query · n matches · k selected`), esc clears the filter.
2. **language**: a modal box over the still-visible plugin list, with radio
   cards for the python/javascript twins and their plugin counts.
3. **install**: a modal review of the picks and destination; enter runs the
   copy with a spinner, then a progress bar, then a drawn check and a done
   screen. The process pauses stdin and exits by itself afterwards.

## Rendering model

`lib/screen.ts` is pure: every function takes data in and returns ANSI
strings, one frame per step, all frames the same height, so the cursor-up
rewrite in `lib/anim.ts` (`swapInPlace`) never leaves stale rows. Steps 2 and
3 are centered modal overlays spliced into the base frame at cell offsets
(`modalOverlay`), harlequin-style. On colored backgrounds, segments end with
scoped resets (`keepFg`, `bgSpan`) instead of full resets, or the background
dies mid-line.

## Palette and animation data

`constants/palette.ts` maps the Paper design tokens (amber ramp) to 24-bit
ANSI hex values; `constants/spinners.ts` vendors all 18 spinner sets (213
frames) from gunnargray-dev/unicode-animations v1.0.3 as raw data, no
dependency. `lib/anim.ts` plays braille spinners, progress bars with eighth
ramps, row slides, toggle flips, fade ramps and the check draw at their
recorded intervals.

## Testing

`npm test` builds then runs the node:test suites over the pure renderers
(frame shapes, palette codes, modal splicing, spinner data). Manual flow
test against a throwaway home: `VIBE_HOME=/tmp/dummy-home node
installer/dist/cli.js`. `node installer/dist/cli.js demo-anim --once` plays
the animation reel for recording.
