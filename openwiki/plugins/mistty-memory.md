---
type: plugin
title: mistty-memory deep dive
description: How mistty-memory stores the user's rules per repo, recalls the matching ones with BM25 before each turn, and keeps both language twins byte-identical.
tags: [mistty-memory, hooks, memory, bm25, state]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T10:20:51.817Z
sources:
  - id: openwiki-source-9cc249db8f8f1c75c550de98
    resource: repo://plugins/javascript/mistty-memory/tests/parity.test.ts
  - id: openwiki-source-0ab38b579995e0848fcc7b53
    resource: repo://plugins/python/mistty-memory/ai.mistral.vibe/hooks.toml
  - id: openwiki-source-78d85a1d77c806b1c7f4aa8c
    resource: repo://plugins/python/mistty-memory/EXAMPLES.md
  - id: openwiki-source-547a603335046160a6013a6c
    resource: repo://plugins/python/mistty-memory/hooks/memory_recall.py
  - id: openwiki-source-e3db883dbc6e67c183678b35
    resource: repo://plugins/python/mistty-memory/lib/memory_store.py
  - id: openwiki-source-9107db13ad5ceddd76861a41
    resource: repo://plugins/python/mistty-memory/README.md
generated: { by: "vibe", at: "2026-11-27T10:20:51.817Z" }
---

# mistty-memory

mistty-memory keeps the user's rules and facts per repo, under
`~/.vibe/mistty-hub/memory/`. Before each main-session turn, the records that
match the message go to the model as context, ranked by BM25 on their words.
A record is sent once per session.

## File map

| Side | Files |
| --- | --- |
| Python | `hooks/memory_recall.py` (recall), `lib/memory_store.py` (store, dedup ladder, ranking), `bin/mistty-memory.py` (CLI), `skills/memory/SKILL.md` (capture) |
| TypeScript | `hooks/memory-recall.ts`, `lib/memory-store.ts`, `bin/mistty-memory.ts`, `types/record.ts`, `constants/{store,record,recall,ladder}.ts`, `utils/text.ts` |

## Hooks and capture

One binding: `memory-recall`, `pre_agent`, `match = "main"`. Capture has no
hook: the model stores a record through the `memory` skill, which runs
`bin/mistty-memory.py add|list|forget`. You can run the CLI too, and
`import <index.md>` turns each `- ` line of a markdown index into a record,
as a dry run until `--apply`.

## Recall

The repo's records and the user's global records are ranked against the
prompt with BM25 (k1 1.2, b 0.75), and the best few go to the model as
additional context after the message. That context stays in the conversation,
so the hashes of records already sent are kept per session under the memory
folder and a record is never given twice. A broken recall must never block a
turn: every error exits 0 with no output.

## The store and the dedup ladder

Records live one per line in `records.jsonl` per repo, plus a `global/`
folder whose records reach every repo. Each record carries a status, and the
ladder decides what a new candidate becomes: a near-duplicate bumps the
existing record's count instead of adding a new one, and a close record with
a flipped negation or number is kept as `contested`, pointing at the record
it disputes. A forgotten record never comes back.

## Tests and install

Python twin: `python3 -m unittest discover tests` in the plugin folder.
TypeScript twin: `node --test plugins/javascript/mistty-memory/tests` from
the hub root. The parity test is the strictest check in the hub: the same
scenario steps run through both twins in two temp homes with two temp repos,
and every file under the two homes is compared byte for byte, the repo-hash
folder name normalized because the temp repos differ.

Both twins answer the fixture corpus under `plugins/fixtures/mistty-memory/`:
`cli/` runs for add, list, forget and import, `hook/` recall events, `state/`
staged record files.

Install: `python3 scripts/install.py mistty-memory`, then start a new Vibe
session.

## Examples

A worked demo lives at `plugins/python/mistty-memory/EXAMPLES.md`. The user
tells the session the project indents with tabs; the model stores the record
through the memory skill, and the next message gets the rule back as recall
context, so the answer cites the instruction, not the code. From your own
terminal the same CLI lists the record with its id and count, and forget
closes it: capture, recall and audit ride one store.
