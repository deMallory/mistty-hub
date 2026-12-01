---
type: plugin
title: mistty-theme-patcher deep dive
description: How mistty-theme-patcher writes the hub's themes into the official Vibe binary by overwriting built-in theme rows, and how to get the stock binary back.
tags: [mistty-theme-patcher, themes, mcp, binary-patching]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T10:20:51.817Z
sources:
  - id: openwiki-source-6ec42b7411f97cab9962563a
    resource: repo://plugins/python/mistty-theme-patcher/EXAMPLES.md
  - id: openwiki-source-478e765215ad0f49e44c9628
    resource: repo://plugins/python/mistty-theme-patcher/lib/patcher.py
  - id: openwiki-source-e36c7ea89d5efcda40aae691
    resource: repo://plugins/python/mistty-theme-patcher/lib/themes.json
  - id: openwiki-source-9ee3d81e2a3a57c830f00670
    resource: repo://plugins/python/mistty-theme-patcher/README.md
  - id: openwiki-source-9994f32bd232b3a8c5e2c461
    resource: repo://plugins/python/mistty-theme-patcher/skills/patch-theme/SKILL.md
generated: { by: "vibe", at: "2026-11-27T10:20:51.817Z" }
---

# mistty-theme-patcher

mistty-theme-patcher installs the hub's themes, al-paper, al-pit, amber and
amber-dark, into the official Vibe binary. `/patch-theme` opens a modal
picker; the patch overwrites one built-in theme row in `vibe-rs`, pads the
name to the same byte length, re-signs, and launch-checks. Python only, no
JavaScript twin yet, no hooks: a skill plus an MCP server.

## File map

| Files | Role |
| --- | --- |
| `skills/patch-theme/SKILL.md` | The user-invocable `/patch-theme` modal picker |
| `mcp/server.py` | The stdio server behind `mcp_theme_patcher` |
| `lib/patcher.py` | The patch mechanics, stdlib only |
| `lib/themes.json` | The four theme specs, 19 colors each |
| `docs/theme/vibe-theme-plan.md` | The plan and the rulings the values follow |

## The mechanics

Verified on Vibe 3.1.4, arm64 Mach-O: each theme row in `vibe-rs` is 96
bytes, flags, a name pointer and length, then 19 colors. The patch writes the
new row in place. Every theme name is padded with U+0001 to the victim's
exact byte length, so renames are length-preserving: they land in every
pooled copy without moving a pointer, and a process started before the patch
still reads the new names. macOS re-signs the binary ad hoc; the patch
launch-checks the binary before reporting success.

Only true-color rows ship; the 256 and 16-color picks stay in MISTTy.

## The tools

`mcp_theme_patcher.list_themes`, `patch_theme` and `restore_themes`. The
skill drives them; `restore_themes` returns the stock binary.

## When to run it

Run `/patch-theme` after any Vibe update, which reinstalls the stock binary.
Restart Vibe afterwards so colors repaint; names resolve even without a
restart.

## Install

From the hub root: `python3 scripts/install.py mistty-theme-patcher`, start
a new session, run `/patch-theme`.

## Examples

A documented example lives at
`plugins/python/mistty-theme-patcher/EXAMPLES.md`, not a live run: the plugin
overwrites the installed Vibe binary's theme rows in place, so a live demo
would leave the machine modified. The flow is walked from the plugin's own
files: the `/patch-theme` modal with its four bundled themes and victim names
read from the compiled table, the 96-byte row swap on arm64, the name padded
with U+0001 bytes to the victim's exact length so no pointer moves, the
re-sign and launch check, and `restore_themes` returning the stock binary.
