# mistty-theme-patcher (TypeScript twin), documented

## Setup

Install from the hub root: `python3 scripts/install.py --lang javascript mistty-theme-patcher`, then start a new Vibe session and type `/patch-theme`. Nothing below was run against the installed binary: the plugin patches the installed Vibe binary in place, and this binary stays untouched. Every command below ran against a synthetic Mach-O fixture copy in a temp dir, built by `tests/mach-o-fixture.ts`.

## A fixture run

`node bin/patcher.ts --path <tmpdir>/vibe-rs --list` (exit 0, 600 lines) prints the theme table, one JSON object per row, sorted by stored name:

```
[
 {
  "name": "al-paper",
  "stored": "al-paper",
  "dark": false,
  "colors": [
   "7D462F",
   "845342",
```

`node bin/patcher.ts --path <tmpdir>/vibe-rs --apply al-paper --victim solarized-light` prints, on stdout:

```
backup written: <tmpdir>/vibe-rs.bak
  solarized-light -> al-paper\u0001\u0001\u0001\u0001\u0001\u0001\u0001 (15 bytes, 1 pooled copies, row 0x225)
  warning: 'al-paper' is 7 byte(s) shorter than 'solarized-light'; padded with 7 invisible U+0001 so the name keeps the victim's length
patch written
```

`node bin/patcher.ts --path <tmpdir>/vibe-rs --check` (exit 0) then lists all 23 rows with `al-paper` in place of `solarized-light`, and `--restore` (exit 0) puts the backup back. The codesign step that follows "patch written" runs only on such a temp copy; in this sandbox it refuses the synthetic fixture, so the example is documented on the fixture rather than run live.

## The parity test

`node --test plugins/javascript/mistty-theme-patcher/tests` from the hub root prints 12 passing tests, including the four parity tests that run the same fixture bytes through the Python CLI and `bin/patcher.ts`:

```
✔ parity: --list prints the same stdout and exit code
✔ parity: --check prints the same stdout and exit code
✔ parity: a bad flag exits 2 with empty stdout on both twins
✔ parity: patchBytes matches the Python in-memory patch by sha256
ℹ tests 12
ℹ pass 12
ℹ fail 0
```

## Why it works this way

The twin is a port, not a rewrite: same tools, same descriptions, same stdout and exit codes, pinned by the parity tests, so the two plugins stay interchangeable under one install name. The patch itself is a length-preserving in-place row swap in the binary's theme table, because Vibe ships no theme slot beyond its built-ins and a byte-identical layout survives re-signing and pooled copies of the row. Node builtins only, so the plugin runs wherever Node 24 runs, with no npm install.
