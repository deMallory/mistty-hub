# mistty-theme-patcher, documented

## Setup

Install from the hub root: `python3 scripts/install.py mistty-theme-patcher`, then start a new Vibe session and type `/patch-theme`. Nothing below was run for this example: the plugin patches the installed Vibe binary in place, and this binary stays untouched.

## The flow

`/patch-theme` opens a modal. It offers the four bundled themes, `al-paper`, `al-pit`, `amber`, `amber-dark`, multi-select on, and asks which installed theme each one overwrites. The victims it offers by name are `solarized-light`, `textual-light`, `flexoki`, `monokai`, plus Other; the names come from `mcp_theme_patcher.list_themes`, which reads the compiled theme table first.

Confirming calls `mcp_theme_patcher.patch_theme` once per selected pair. Each patch overwrites one built-in theme row in `vibe-rs`, 96 bytes on arm64: flags, a name pointer and length, then the 19 colors from `lib/themes.json`. A shorter name is padded with invisible U+0001 bytes to the victim's exact length, so no pointer moves; the modal warns when that applies. The binary is re-signed and launch-checked.

Restart Vibe afterwards so the colors repaint. The new names resolve even before the restart, because the padding keeps the table's byte layout intact. `mcp_theme_patcher.restore_themes` returns the stock binary.

## Why it works this way

Vibe ships no theme slot beyond its built-ins, so the only way in is the binary's own theme table, and a length-preserving in-place row swap is the smallest change that survives re-signing and every pooled copy of the row. That is also why this example is documented rather than run: the patch edits the installed binary, and a demo that did it live would leave the machine modified.
