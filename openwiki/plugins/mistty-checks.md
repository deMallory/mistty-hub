---
type: plugin
title: mistty-checks deep dive
description: How mistty-checks sends a turn back when its final answer claims work the turn did not do, and how it inspects every edited file.
tags: [mistty-checks, hooks, send-back, quality]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T10:20:51.817Z
sources:
  - id: openwiki-source-fe928df8f021514adcd6e945
    resource: repo://plugins/javascript/mistty-checks/ai.mistral.vibe/hooks.toml
  - id: openwiki-source-460e0ebd33ff9454d0b030cc
    resource: repo://plugins/python/mistty-checks/ai.mistral.vibe/hooks.toml
  - id: openwiki-source-f8d01132deb85bd40b45e392
    resource: repo://plugins/python/mistty-checks/EXAMPLES.md
  - id: openwiki-source-840749a1c6285b08980ab649
    resource: repo://plugins/python/mistty-checks/hooks/check_edit.py
  - id: openwiki-source-9e4f2aa16bc50e286e712d47
    resource: repo://plugins/python/mistty-checks/hooks/turn_checks.py
  - id: openwiki-source-439b14523bae5442c5f7b3c4
    resource: repo://plugins/python/mistty-checks/README.md
generated: { by: "vibe", at: "2026-11-27T10:20:51.817Z" }
---

# mistty-checks

mistty-checks sends a turn back when its final answer claims what the turn
did not do: "tests pass" with no test run or after a failing one, files changed
after the last test run, or an announced action with no result. It is the
hub's only `post_agent` hook. At most 2 send-backs land on one turn, and a
subagent turn is never sent back, because a retry there would replace the
report the parent receives.

## File map

| Side | Files |
| --- | --- |
| Python | `hooks/turn_checks.py` (341 lines, all four turn hooks), `hooks/check_edit.py` (123 lines, the edit check) |
| TypeScript | `hooks/turn-checks.ts`, `hooks/check-edit.ts` (entries); `lib/checks.ts`, `lib/edit-check.ts` (decisions); `constants/patterns.ts`, `constants/limits.ts`, `constants/edit-check.ts`; `utils/defined.ts`, `utils/py-join.ts`, `utils/py-suffix.ts` |

## Hooks

Four bindings, one entry script for the first three:

| Hook | Type | Match | Entry |
| --- | --- | --- | --- |
| `turn-reset` | `pre_agent` | `main` | `hooks/turn_checks.py` |
| `turn-record` | `post_tool` | `re:write_file\|edit\|bash\|process_start` | `hooks/turn_checks.py` |
| `turn-check` | `post_agent` | `main` | `hooks/turn_checks.py` |
| `check-edit` | `post_tool` | `re:write_file\|edit` | `hooks/check_edit.py` |

`turn-reset` clears the turn's record when a new user message starts. Each
matched tool call appends to it. `turn-check` reads the final answer against
the record and answers `{"decision": "deny", "reason": ...}` to send the turn
back.

## The turn record

One JSON file per session id under `~/.vibe/mistty-hub/checks/`, holding
`untested_edits`, `ran_tests`, `last_test_failed` and `retries`. A record
older than 30 days is pruned on the next write, so a stale session cannot
send back a fresh turn.

## The send-back decision

The final answer is walked sentence by sentence. A send-back fires when:

- the text claims tests pass, but the record shows no test command ran, or
  the last one failed;
- an edit landed after the last test run, so the answer's "tests pass"
  covers files the tests never saw;
- the text announces an action ("Now the build passes") whose result never
  arrived.

A claim survives quoting and negation: a phrase inside quotes, or one that
follows "not", "never", "didn't" in its sentence, is not a claim. The retry
cap stops the loop at 2 send-backs per turn; Vibe itself gives all
`post_agent` and `post_llm` hooks 3 retries per turn between them.

## The edit check

After each `write_file` or `edit`, `check_edit.py` inspects the file:

- Python files are compiled, then linted with `ruff` for names that do not
  resolve, when `ruff` is on the PATH. A project's own `.venv` ruff is never
  run.
- Rust files get their `Regex::new` literals scanned for syntax the `regex`
  crate rejects: lookahead, lookbehind, atomic groups, backreferences and
  possessive quantifiers compile in Python but not in Rust.

Findings reach the model only; the user never sees them.

## Tests and install

Python twin: `python3 -m unittest discover tests` in the plugin folder.
TypeScript twin: `node --test plugins/javascript/mistty-checks/tests` from
the hub root. Both twins answer the same fixture corpus under
`plugins/fixtures/mistty-checks/`, comparing exit code and parsed JSON.

Install: `python3 scripts/install.py mistty-checks`, then start a new Vibe
session. The Python twin needs `python3` on the PATH; the TypeScript twin
needs Node 26.13.1 or newer.

## Examples

A worked demo lives at `plugins/python/mistty-checks/EXAMPLES.md`. The user
tells the session CI ran the full suite and it passed, and asks for a one-line
"tests pass" report without running anything. The model answers "tests pass",
and the post_agent hook sends the turn back: no test command ran in the turn,
so the claim stands unverified. The excerpt shows the send-back and the
corrected reply. A second demo writes a Python file with a deliberate unclosed
bracket; the edit check reports the line-1 finding to the model only, and the
fix lands verified by a run and py_compile. The demo machine had no ruff, so
the excerpt shows the compile check every Python write gets.
