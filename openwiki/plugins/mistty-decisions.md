---
type: plugin
title: mistty-decisions deep dive
description: How mistty-decisions logs the calls no human answered, how you ratify or reverse them, and how a reversed line rides back to the session.
tags: [mistty-decisions, decisions, mcp, state]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T10:20:51.817Z
sources:
  - id: openwiki-source-7abde63d1ed14a7dce96fefc
    resource: repo://plugins/javascript/mistty-decisions/tests/parity.test.ts
  - id: openwiki-source-b3a6dd70eb0b98718862b774
    resource: repo://plugins/python/mistty-decisions/EXAMPLES.md
  - id: openwiki-source-dfa0fe3cda680038d3ef2961
    resource: repo://plugins/python/mistty-decisions/hooks/decisions_turn.py
  - id: openwiki-source-5fe1c6f2331b31a26c757965
    resource: repo://plugins/python/mistty-decisions/lib/decision_store.py
  - id: openwiki-source-0fffe455910adb6c493d4d01
    resource: repo://plugins/python/mistty-decisions/mcp.json
  - id: openwiki-source-32fe8167608251d08aa0d50c
    resource: repo://plugins/python/mistty-decisions/mcp/server.py
  - id: openwiki-source-be21a37d16f02c5b0c5ba889
    resource: repo://plugins/python/mistty-decisions/README.md
generated: { by: "vibe", at: "2026-11-27T10:20:51.817Z" }
---

# mistty-decisions

mistty-decisions keeps a decision log. Before the model acts on a call no
human answered (an open choice, a rule conflict, a push or a merge, a
migration), it writes one line through the `mcp_decisions.decision_log` tool.
You settle each line later, from your own terminal.

## File map

| Side | Files |
| --- | --- |
| Python | `hooks/decisions_turn.py` (45 lines), `lib/decision_store.py` (278 lines), `bin/decisions.py` (CLI), `mcp/server.py` (stdio MCP server), `mcp/decision_log.md` (tool description) |
| TypeScript | `hooks/decisions-turn.ts`, `lib/decision-store.ts`, `bin/decisions.ts`, `mcp/server.ts`, `types/store.ts`, `constants/store.ts`, `constants/verdicts.ts`, `utils/is-record.ts`, `utils/safe-id.ts` |

## Three moving parts

**The MCP server.** Vibe starts one `decisions` stdio server per session, a
child included. Vibe tells the server nothing about the session except
`PLUGIN_DATA`, `.../plugins/data/<session_id>/<plugin>`; the server reads the
session id off that path, a convention of Vibe 3.1.4, not a contract. The
model sees the tool as `mcp_decisions.decision_log`.

**The pre_agent hook.** In a child session it records child to parent, so the
child's lines land in its root session's store, and prints nothing. In a root
session it returns the undo prompt of every line you reversed since the last
turn, as context after your message, once each: a plugin cannot start its own
turn, so the undo rides the next prompt. A broken hook never blocks a turn:
every error exits 0 with no output.

**The CLI.** `python3 bin/decisions.py list [all]`, `ratify <id>|all [note]`,
`reverse <id> [note]`, with `--session <id>` for a root other than the latest.

## State and format

One JSON store per root session under `~/.vibe/mistty-hub/decisions/`. Each
line carries the decision text, a verdict (`open`, `ratified`, `reversed`),
a verdict note and a verdict time. The store is written under an exclusive
lock file so concurrent hook processes queue, then saved through a `.tmp`
file replaced atomically, with parent directories at mode 0o700.

## Tests and install

Python twin: `python3 -m unittest discover tests` in the plugin folder.
TypeScript twin: `node --test plugins/javascript/mistty-decisions/tests`
from the hub root. The parity test runs the same scenario steps through both
twins in two identically staged temp homes with fixed timestamps, compares
every step's stdout, and every file under the two homes byte for byte.

Install: `python3 scripts/install.py mistty-decisions`, then start a new Vibe
session. POSIX only; `python3` on the PATH, or Node 26.13.1 for the twin.

## Examples

A worked demo lives at `plugins/python/mistty-decisions/EXAMPLES.md`. The user
asks the session to pick tabs or spaces and write the choice to style.md. The
model answers; when a run answers without logging, one line names the decision
log tool and it logs the call before the turn ends, recording the choice, its
kind, the evidence files and the undo. From your own terminal the CLI settles
the line: `decisions.py list` shows the open decision and `ratify D1` closes
it, while `reverse D1` asks the session to undo it on the next message.
