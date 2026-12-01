---
type: plugin
title: mistty-herdr deep dive
description: How mistty-herdr tells a herdr pane whether the session is working, blocked or idle, and how the pane is released on exit.
tags: [mistty-herdr, hooks, herdr, state]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T10:20:51.817Z
sources:
  - id: openwiki-source-0b2bc89ac1dc5173c45ee225
    resource: repo://plugins/python/mistty-herdr/ai.mistral.vibe/hooks.toml
  - id: openwiki-source-41644c6433a8b484a51ceb9c
    resource: repo://plugins/python/mistty-herdr/EXAMPLES.md
  - id: openwiki-source-1cbc9809dfbeec63723cf4b7
    resource: repo://plugins/python/mistty-herdr/hooks/herdr_report.py
  - id: openwiki-source-f32210a4c43f9fb12e562430
    resource: repo://plugins/python/mistty-herdr/README.md
generated: { by: "vibe", at: "2026-11-27T10:20:51.817Z" }
---

# mistty-herdr

mistty-herdr tells your herdr pane what the Vibe session is doing: working
while a turn runs, blocked on an approval or a question, idle when the turn
ends. It attaches `vibe --resume <id>` so herdr can bring the session back,
and releases the pane when you quit.

## File map

| Side | Files |
| --- | --- |
| Python | `hooks/herdr_report.py` (216 lines, all four events) |
| TypeScript | `hooks/herdr-report.ts` (entry), `lib/herdr.ts` (decision), `types/event.ts`, `types/state.ts`, `constants/report.ts`, `utils/event.ts`, `utils/state.ts` |

## Hooks

Four bindings, one entry script each side:

| Hook | Type | Does |
| --- | --- | --- |
| `herdr-working` | `pre_agent` | The root session reports `working`, with the resume argv |
| `herdr-resumed` | `post_tool` | A pane left `blocked` returns to `working` |
| `herdr-notification` | `notification` | An approval or a question reports `blocked`, with the message |
| `herdr-release` | `session_end` | `herdr pane release-agent` when the user quits |

Outside a herdr pane, no `HERDR_ENV=1`, every hook exits at once.

## The report contract and the state file

The hook speaks the herdr self-report contract: `herdr pane report-agent`
with a state of `working`, `blocked` or `idle`, the argv that resumes the
session, and `herdr pane release-agent` when the user quits.

Each hook call is a fresh process, so the pane's last report lives in a small
state file keyed by pane id, one JSON file per pane under
`~/.vibe/mistty-hub/herdr/`. `PLUGIN_DATA` cannot hold it: it is per session,
and a subagent gets its own. A sequence number orders reports, and the resume
argv is rebuilt only when the session id changes; herdr rejects resume argv
holding apostrophes or control characters, so the session id must match a
safe pattern first.

## Who moves the pane

Only the root session moves the pane between `working` and `idle`; a
subagent's turn leaves the pane as it was. A notification blocks the pane, a
following tool call unblocks it.

## Fail-open

A report must never disturb a turn: every failure exits 0 with empty stdout.

## Tests and install

Python twin: `python3 -m unittest discover tests` in the plugin folder.
TypeScript twin: `node --test plugins/javascript/mistty-herdr/tests` from
the hub root. Both answer the fixture corpus under
`plugins/fixtures/mistty-herdr/`: `report/` events for each hook outcome and
`state/` files for the pane's last report. Known pane gaps on Vibe 3.1.4 are
listed in the plugin's `GAPS.md`.

Install: `python3 scripts/install.py mistty-herdr`, then start a new Vibe
session.

## Examples

A worked demo lives at `plugins/python/mistty-herdr/EXAMPLES.md`. A session
started with `HERDR_ENV=1` but no herdr pane runs a full turn and answers
cleanly: without the pane variables the hook exits before calling herdr, the
fail-open path shown live. Inside a real herdr pane the same hook drives the
report contract the shared fixtures pin: working on turn start, blocked on an
approval or question, idle when the turn ends, and release-agent on quit.
