---
type: plugin
title: mistty-style deep dive
description: How mistty-style injects the voice rules into every user message as model-only context, and ships the full rules as a knowledge page.
tags: [mistty-style, hooks, voice, knowledge]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T10:20:51.817Z
sources:
  - id: openwiki-source-c5b3bbf9f817a91a36910b4c
    resource: repo://plugins/javascript/mistty-style/constants/reminder.ts
  - id: openwiki-source-5aebe60b9897c820d81a515f
    resource: repo://plugins/python/mistty-style/ai.mistral.vibe/hooks.toml
  - id: openwiki-source-791851c76cef7bd056e32480
    resource: repo://plugins/python/mistty-style/ai.mistral.vibe/knowledge/voice/KNOWLEDGE.md
  - id: openwiki-source-2441747a213209b12f4505eb
    resource: repo://plugins/python/mistty-style/EXAMPLES.md
  - id: openwiki-source-d4410893debc55b798a066ad
    resource: repo://plugins/python/mistty-style/hooks/style_reminder.py
generated: { by: "vibe", at: "2026-11-27T10:20:51.817Z" }
---

# mistty-style

mistty-style gives Vibe a plain, direct writing voice: short replies that
lead with the result. Two pieces carry it: a `pre_agent` reminder that rides
every user message, and the full rules as the `voice` knowledge page.

## File map

| Side | Files |
| --- | --- |
| Python | `hooks/style_reminder.py` (35 lines), `ai.mistral.vibe/knowledge/voice/KNOWLEDGE.md` |
| TypeScript | `hooks/style-reminder.ts` (21 lines, the entry), `constants/reminder.ts` (the wording table, moved out of hooks by the 2026-11 refactor) |

## The hook

`style-reminder`, `pre_agent`, `match = "main"`: root sessions only, because
a subagent writes for its parent, not for the person. Vibe runs `pre_agent`
once per user message, so the reminder rides each message instead of sitting
once in a system prompt a long session drifts away from.

The hook answers with `additional_context` and no system message: the
transcript would show a notice on every message. The reminder is a short form
of the rules, a few lines naming the knowledge page for the full text: lead
with the result, short sentences, no hedges without evidence, problems first,
no filler, tables for two or more items, end on the point.

## The knowledge page

`ai.mistral.vibe/knowledge/voice/KNOWLEDGE.md` holds the full voice rules,
loaded as knowledge by Vibe, so the model can read the whole standard when a
reply needs it.

## Tests and install

Python twin: `python3 -m unittest discover tests` in the plugin folder.
TypeScript twin: `node --test plugins/javascript/mistty-style/tests` from
the hub root. Both answer the fixture corpus under
`plugins/fixtures/mistty-style/`.

Install: `python3 scripts/install.py mistty-style`, then start a new Vibe
session.

## Examples

A worked demo lives at `plugins/python/mistty-style/EXAMPLES.md`. Asked for a
two-paragraph announcement of a demo project, the session answers in the voice:
result first, short sentences, no filler, ending on what the person decides.
The reminder rides each user message through the pre_agent hook, so the voice
holds over a long session instead of drifting from a system prompt, and a
subagent never sees it.
