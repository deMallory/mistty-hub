# mistty-decisions

mistty-decisions is a plugin for Mistral Vibe 3.1.4 and later that gives the agent a decision log: before it acts on a call no human answered, it writes one line, and the user later ratifies or reverses each line. Official Vibe has no such surface: a session working unattended can make an architecture call, resolve a rule conflict or push to a shared branch, and no visible line announces it. The owner built his own because the full version lives inside his 2.x fork's core, where a plugin cannot reach it, and the port keeps the model-written log, the ratify and reverse flow and the child-to-root map while losing what no plugin can carry. [1] [2]

## Why it exists

The trigger is documented in the design's own opening. Finding 12 of a thinking-log audit describes a session under a standing order to work to completion. Its issue asked it to decide whether the Unified Harness runs the context ledger. The project rules said to flag architecture calls to the user; the standing order said to keep going. The session reasoned through the conflict, made the call, and a worker spent an hour implementing it. The user learned of a product-direction call from a dispatch, not from the session. [3]

The audit named both sides. The inference was sound, and pausing to ask what the issue already delegated would defeat the order. But no visible line announced the call. The conclusion: an autonomous run needs a decision-log surface, one line per irreversible call with its evidence, or every such call either stalls the run or lands unannounced. [3]

What existed before, and what each lacked: [3]

| What | Where | Gap |
| --- | --- | --- |
| Checkpoint reports | the lab's human-in-the-loop-checkpoints design; its section A.12 is that design's own review log | Records what got done, not which calls the model made |
| Native governance journal | the 2.x fork's policy and store modules | Entries are mode changes, grants and peer moves, read only by those two modules |
| Progress reports | the model, by rule | Say "tests pass", "slice 2 done"; the design says progress belongs in a checkpoint report, which holds no call |

The 2.x fork later grew the full in-process version: a model tool `decision_log`, harness-written lines (lines the framework wrote itself for calls that ran on a stored grant), idle-turn undo prompts, and a `/mistty decision` command for the user. The port brief, the lab document that planned this port, states the reason none of it carries over: a plugin gets no bound port, no TUI or feed, and no command slot. [4] The port issue states the pull in one line: an agent that says "tests pass" without running them is caught daily by the 2.x checks; the decision log is the other half of the same trust problem, and the plugin ships it as a standalone piece. [5]

## What it does

The model writes a decision line before it acts on a call no human answered. The user later ratifies or reverses each line, from their own terminal. A reversal asks the agent to undo it in its next message. [6] [7]

The line kinds stay the design's two: irreversible, when undoing costs more than one local command, and direction, when a later reader would ask who decided. The tool description carries the two lists word for word: what earns a line before acting on it, what does not, and the rule that a standing grant is not an answer, because it said yes to a program, not to this call. [8] [9]

Getting it in place: `python3 scripts/install.py mistty-decisions` from the hub checkout, then start a new session. Needs `python3` on the PATH; POSIX only. The model sees the tool as `mcp_decisions.decision_log`; the user settles lines with `python3 bin/decisions.py list`, then `ratify <id>` or `reverse <id>`. [1] [10]

What it costs: one extra tool call per logged decision, one small JSON file per root session under `~/.vibe/mistty-hub/decisions/`, and nothing else. The tool never blocks the turn, and the hook adds context only when a reversal is pending. [7] [12]

The plugin's own demo, from its EXAMPLES file, shows the loop from the user's terminal: [2]

```text
$ python3 ~/.vibe/plugins/mistty-decisions/bin/decisions.py list
D1 [direction] Picked 4-space indentation over tabs for this project and wrote it to style.md. (model, 10:45)
$ python3 ~/.vibe/plugins/mistty-decisions/bin/decisions.py ratify D1
D1 ratified.
```

The skill tells the model the other half: name every line still open, with its id, in the final report of a task. [11]

## How it works

```mermaid
flowchart TD
  U["User sends a message"] --> H["decisions-turn hook<br/>pre_agent, timeout 10"]
  H --> S{"event names a parent session?"}
  S -- "yes, a child" --> M["write child to parent in roots.json<br/>print nothing"]
  S -- "no, a root" --> P["read pending undo prompts,<br/>mark each asked"]
  P --> C["additional_context: the undo prompts"]
  T["Model acts on a call no human answered"] --> L["MCP tool mcp_decisions.decision_log"]
  L --> A["check arguments,<br/>resolve the root through roots.json"]
  A --> W["append the line to the root's store<br/>under an exclusive lock"]
  W --> R["reply the new id and the open count"]
  X["User, in their own terminal"] --> LU["decisions.py list / list all"]
  X --> RA["ratify id or all"]
  X --> RV["reverse id, sets undo pending"]
  RV --> N["next user message carries the undo prompt"]
  N --> H
```

**The one hook.** A single binding, `decisions-turn`, on `pre_agent`, timeout 10, no matcher, so it runs in root sessions and subagents alike. The file carries one job per session kind: in a child it writes the child to parent into `roots.json`, the map file the tool reads to find the root's store, and prints nothing; in a root it returns the undo prompts, each marked asked so it goes out once. It sets `sys.dont_write_bytecode`, because a bytecode cache in the installed folder breaks Vibe's pin (its read-only copy of the plugin). A broken hook must never fail a turn: every error exits 0 with no output. [12]

**The session-id handoff.** The MCP server gets no hook event, and the plugin data folder carries no session id since Vibe 3.2.0, so the hook writes the session id to a file and the server reads it. That is the only reason the hook writes anything besides the map. [12] [7]

**The MCP tool.** `mcp.json` starts a stdio server, a side process Vibe talks to over stdin and stdout, named `decisions`, exposing one tool, `decision_log`, described by a markdown file read at start. The schema takes `kind` and `summary` as required, and `evidence`, `rejected`, `undo` as optional; evidence holds up to 3 references. The description is the contract: nine situations to log before acting, six not to log, and the standing-grant rule. [8] [9]

**The store.** One JSON store per root session under `~/.vibe/mistty-hub/decisions/`, keyed by the root session id with unsafe characters replaced by `_`. Writes hold an exclusive `flock` (a kernel file lock) on `decisions.lock` beside the store, go to a temporary file, then rename, so no other reader sees half a store. An unreadable store is moved aside as `decisions.json.bad`, an empty store loads, and the write goes on. [7]

The numbers that bound a line and the CLI's view: [7]

| Bound | Value | Effect |
| --- | --- | --- |
| Summary length | 120 characters | Longer summaries are cut with an ellipsis, not refused |
| Field length | 200 characters | Same cut for `rejected`, `undo` and each reference |
| References kept | 3 | Extra evidence is dropped silently |
| Lines kept | 200 | Past that, the oldest settled lines are deleted |
| CLI open rows | 50 | The view takes the newest 50 open lines |
| CLI settled rows | 20 | And the newest 20 settled ones |
| Id prefix | 8 characters | A shorter unique prefix resolves; an ambiguous one is refused with the matches |
| Hook timeout | 10 seconds | |

The trim has one gap worth knowing: it only removes settled lines, so a log of more than 200 open lines keeps growing. [7]

The vocabulary is closed and small: kinds `irreversible` and `direction`; verdicts `open`, `ratified`, `reversed`; undo states `none`, `pending`, `asked`. Ratifying a reversed line clears its pending undo, so one ratify fixes a wrong reverse. Reversing a line whose undo is already pending takes the newer note and asks nothing new. [7]

**The child-to-root map.** A child's line lands in its root session's store, found through `roots.json`, which the hook fills. A grandchild maps to its own parent, and the resolver walks the chain with a seen set against a loop. [7] [12]

**The CLI.** Three commands from the user's terminal: `list [all]`, `ratify <id>|all [note]`, `reverse <id> [note]`, with `--session ID` and `--yes` before the verb. Without `--session` it targets the store that changed last. An id may be quoted by its first 8 characters; an ambiguous prefix is refused with the matches. It exits 0 on success, 1 when no log exists, and 2 on a usage error; `ratify all` asks for confirmation at a terminal unless `--yes` is passed. [10]

## Why a homemade plugin

The 2.x fork's version cannot cross into a plugin, and the port brief says where the wall sits: a plugin gets no bound port, no TUI or feed, and no command slot. [4]

| Need | Why the platform does not give it |
| --- | --- |
| Write a line before acting on an unanswered call | The model tool needs the app server's bound port; the plugin ships the tool over MCP instead |
| Harness lines for calls run on a stored grant | No 3.1.4 hook sees which approval let a call run |
| An undo turn at the next idle | A plugin cannot start a turn; the undo prompt rides the user's next prompt instead |
| A command the user types | The 2.x version rides a governor command; a plugin ships no slash command |

The constraints that shaped what shipped, each stated in the hub's own rules or the plan: [13]

| Constraint | How it shaped the plugin |
| --- | --- |
| Hook scripts use the Python 3.12 standard library only; Vibe runs them with the system `python3`, with no environment to install into | The hook, the server and the CLI are stdlib only; the store needs `fcntl`, so the plugin is POSIX only |
| One feature per plugin | The decisions plugin ships without the gates, the checks or the rules |
| The plugins in this week make no model calls of their own | The plugin ships none: the tool records, the hook maps, the CLI reads |
| State that outlives a session goes in `~/.vibe/mistty-hub/<plugin>/`; `PLUGIN_DATA` cannot carry per-session state since Vibe 3.2.0 | One JSON store per root session under the state root, shared by the tool, the hook and the CLI |
| A verdict is meant to be a human act | Only the local CLI writes a verdict, so no peer and no runtime input has a route to one; nothing in the file proves the author, which is why the rule is a convention [10] |

The hub plan expects no model calls from the week's plugins, and the plugin ships none.

Why nothing cheaper exists: the sources compare only the fork and the platform, and no source weighs an existing logger or a Vibe transcript.

## How it was built

| Date | What | Shipped as |
| --- | --- | --- |
| 2026-10-23 to 10-24 | The design locked in one review round, keyed on typed approval reason kinds; one question stays open | the lab design doc [3] |
| 2026-11-24 | The hub port briefs written for two plugins, decisions first | the lab port brief [4] |
| 2026-11-26 | The lock release fixed in the TypeScript twin, where a release that did nothing left the lock file behind and stalled later writes | tracker issue, fixed same day [14] |
| 2026-11-30 | Live proof: a line logged in a live turn, ratified and reversed with the CLI, read back in a second session | tracker issue, owner-run CLI step [5] |
| 2026-12-01 | The plugin planted in the public hub; same day, ratify and reverse became a one-command flow with id prefixes and a paired undo | hub commits 3eaa8d0 and aa85720, both twins plus tests [15] |
| 2026-12-02 | The session id moved under the hub state root, in two commits, one per twin; the legacy fixture layout documented | hub commits 1d68cdd, 790b205, ac99fae [15] |
| 2026-12-03 | A lint fix so CI passes: one blank line in the twin's hook | hub commit 519d981 [15] |
| 2026-12-04 | `icon.json` and the `displayName` added so Vibe's plugin list shows the plugin | hub commit 4dd0181 [15] |

The port kept the tool, the store, the child-to-root map and the CLI. It lost five things the fork had: harness-written lines (the framework logging a call on its own), the live feed (an open count on the TUI), peer ratify (a peer session answering an approval), the slash command, and the legacy rewind (a store carried across a fork rewind). [6]

## Limits and what is still open

| Open item | State |
| --- | --- |
| Nothing makes the model log | The tool is offered, not enforced; a call the model never logs leaves no trace [9] |
| Teaching when to log | In Progress on the owner's tracker as of this page; the 2.x design's own open item is which approval kinds earn a harness line [5] |
| The trim only removes settled lines | A log of more than 200 open lines keeps growing [7] |
| Two live sessions in one home can cross | The session-id handoff is one file, written by whichever hook ran last, so the tool can write to the wrong root [7] |
| A reversal cannot start a turn | A plugin cannot start a turn; the undo rides the user's next message [6] |
| Lost against the fork | Harness-written lines, the live feed, peer ratify, the slash command and the legacy rewind [6] |
| POSIX only | The store needs `fcntl` [7] |

## Sources

Paths under `docs/research/` and `docs/design/` are in the owner's MISTTy lab repo (cli-lab, at tag `mistty-2.x-freeze` where the doc exists there, otherwise the lab's main), which is not public; every other path is in the hub repo at commit `a1395ca`.

1. hub `plugins/python/mistty-decisions/README.md`
2. hub `plugins/python/mistty-decisions/EXAMPLES.md`
3. lab `docs/design/autonomous-decision-log.md`, sections 1, 2, 5.1 and 14
4. lab `docs/research/hub-port-briefs.md`, sections 1.1 to 1.6
5. the hub port issue in the owner's tracker, and the live-proof issue
6. hub `plugins/python/mistty-decisions/PORT.md`
7. hub `plugins/python/mistty-decisions/lib/decision_store.py`
8. hub `plugins/python/mistty-decisions/mcp/`: mcp.json, server.py, decision_log.md
9. hub `plugins/python/mistty-decisions/mcp/decision_log.md`, the tool description
10. hub `plugins/python/mistty-decisions/bin/decisions.py`
11. hub `plugins/python/mistty-decisions/skills/decisions/SKILL.md`
12. hub `plugins/python/mistty-decisions/hooks/decisions_turn.py`
13. hub `AGENTS.md`, section Rules
14. the lock-release issue in the owner's tracker
15. hub git history: commits 3eaa8d0 (2026-12-01), aa85720 (2026-12-01), 1d68cdd and 790b205 (2026-12-02), ac99fae (2026-12-02), 519d981 (2026-12-03), 4dd0181 (2026-12-04)
16. hub `plugins/python/mistty-decisions/tests/` and hub `plugins/fixtures/mistty-decisions/`
17. hub `plugins/javascript/mistty-decisions/`: hooks, lib, constants, tests
18. lab `vibe/app_server/_decision_log.py`, `_decision_reversal.py`, `_harness_decision_lines.py`, `_governor/_decision_commands.py`, and `vibe/core/tools/builtins/prompts/decision_log.md`
19. lab `docs/research/mistty-as-plugin.md`, added after the freeze tag
