---
type: plugin
title: mistty-tmux deep dive
description: How mistty-tmux shows the session's working, blocked or idle state in the tmux pane border, with pane options and a per-pane state file.
tags: [mistty-tmux, hooks, tmux, state]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T10:20:51.817Z
sources:
  - id: openwiki-source-5d99ebfdd4efc46e2be47d3f
    resource: repo://plugins/python/mistty-tmux/ai.mistral.vibe/hooks.toml
  - id: openwiki-source-508f9bfd8cda641170d1f2a8
    resource: repo://plugins/python/mistty-tmux/EXAMPLES.md
  - id: openwiki-source-988665dbafc73b61e7df370f
    resource: repo://plugins/python/mistty-tmux/hooks/tmux_state.py
  - id: openwiki-source-694e41aeb87f77eee74a149f
    resource: repo://plugins/python/mistty-tmux/README.md
generated: { by: "vibe", at: "2026-11-27T10:20:51.817Z" }
---

# mistty-tmux

mistty-tmux shows what the Vibe session is doing in the tmux pane border:
working while a turn runs, blocked on an approval or a question, idle when
the turn ends. It sets the pane options `@mistty_state` and `@mistty_resume`
(`vibe --resume <id>`) through the `tmux` binary, and unsets both when the
session ends. Needs tmux 3.1 or newer, when pane options arrived.

## File map

| Side | Files |
| --- | --- |
| Python | `hooks/tmux_state.py` (223 lines, all four events) |
| TypeScript | `hooks/tmux-state.ts` (entry), `lib/tmux.ts` (decision), `types/{event,state}.ts`, `constants/tmux.ts`, `utils/event.ts` |

## Hooks

| Hook | Type | Does |
| --- | --- | --- |
| `tmux-working` | `pre_agent` | The root session reports `working` on its pane |
| `tmux-resumed` | `post_tool` | A pane left `blocked` returns to `working` |
| `tmux-notification` | `notification` | An approval or a question reports `blocked` |
| `tmux-clear` | `session_end` | Unsets both pane options |

## The pane protocol

The hook writes `tmux set-option -p -t <pane>` for `@mistty_state` and
`@mistty_resume`, so a `pane-border-format` can show them. Show the state on
the border in `~/.tmux.conf`:

    set -g pane-border-status top
    set -g pane-border-format ' #{?@mistty_state,#{@mistty_state},} '

Each hook call is a fresh process, so the pane's last report lives in a
small JSON state file per pane id under `~/.vibe/mistty-hub/mistty-tmux/`,
with the pane id made filename-safe first.

## Guards

Outside tmux, no `TMUX` or `TMUX_PANE` in the environment, the hook exits at
once and never calls tmux. A subagent never writes the pane. Every tmux call
runs with a 1-second timeout, so a hung tmux server cannot stall a turn. Any
failure exits 0 with empty stdout.

## Tests and install

Python twin: `python3 -m unittest discover tests` in the plugin folder.
TypeScript twin: `node --test plugins/javascript/mistty-tmux/tests` from
the hub root. Both answer the fixture corpus under
`plugins/fixtures/mistty-tmux/`.

Install: `python3 scripts/install.py mistty-tmux`, then start a new Vibe
session inside tmux, with `python3` and `tmux` on the PATH.

## Examples

A worked demo lives at `plugins/python/mistty-tmux/EXAMPLES.md`. With the
pane-border format from the setup, the border reads `working` mid-turn and
`idle` after the answer, shown by polling the `@mistty_state` pane option live
around a word-count prompt. An approval or question shows `blocked`, and
quitting clears it. Only the root session moves the pane, so a subagent never
writes the border, and outside tmux the hook exits at once.
