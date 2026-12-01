---
type: reference
title: Plugin inventory
description: Every plugin folder in the hub, what it does, its hook set, twin coverage, and its deep-dive page.
tags: [reference, plugins]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T18:36:13.449Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-6f7f21be4b1e7a5c31219200
    resource: repo://plugins/python/mistty-hub/README.md
  - id: openwiki-source-b68c0249068a9d2b9afe5c87
    resource: repo://plugins/python/mistty-hub/skills/hub/SKILL.md
  - id: openwiki-source-2441747a213209b12f4505eb
    resource: repo://plugins/python/mistty-style/EXAMPLES.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
generated: { by: "vibe", at: "2026-11-28T18:36:13.449Z" }
---

# Plugin inventory

Twelve plugin folders ship today, each one feature, each working alone. Every
one has a deep-dive page under [plugins/](../plugins/) in this wiki.

| Plugin | What it does | Hooks | JS twin | Deep dive |
| --- | --- | --- | --- | --- |
| `mistty-checks` | Sends a turn back when its final answer claims what the turn did not do; inspects every edited file | 4 | Yes | [checks](../plugins/mistty-checks.md) |
| `mistty-decisions` | Keeps a decision log you ratify or reverse | 1 | Yes | [decisions](../plugins/mistty-decisions.md) |
| `mistty-gates` | Blocks source edits until you approve the plan | 2 | Yes | [gates](../plugins/mistty-gates.md) |
| `mistty-herdr` | Reports session state to a herdr pane | 4 | Yes | [herdr](../plugins/mistty-herdr.md) |
| `mistty-hub` | The hub front door: /hub menu and /hub-tooling back office over the other plugins | 0 | No | [hub](../plugins/mistty-hub.md) |
| `mistty-memory` | Recalls the notes that match each message; the model saves new ones | 1 | Yes | [memory](../plugins/mistty-memory.md) |
| `mistty-sandbox` | Runs approved shell commands in an OS sandbox | 2 | Yes | [sandbox](../plugins/mistty-sandbox.md) |
| `mistty-skills` | Eight repo skills: design docs, ADRs, tests, mutation checks, style, CI, orchestration, Rust lessons | 0 | No | [skills](../plugins/mistty-skills.md) |
| `mistty-style` | Adds voice and writing rules to every prompt | 1 | Yes | [style](../plugins/mistty-style.md) |
| `mistty-theme-patcher` | Installs hub themes into the official Vibe binary | 0 | No | [theme-patcher](../plugins/mistty-theme-patcher.md) |
| `mistty-tmux` | Shows the session state in the tmux pane border | 4 | Yes | [tmux](../plugins/mistty-tmux.md) |
| `openwiki` | Wraps the OpenWiki CLI: wiki retrieval and page-lifecycle MCP tools plus its agent skill | 0 | Yes | [openwiki](../plugins/openwiki.md) |

Each lives under `plugins/python/<name>/`; a JavaScript twin sits under
`plugins/javascript/<name>/` with the same name and toolNamespace, so one
twin replaces the other in `~/.vibe/plugins/<name>`. The plugins without a
twin yet, mistty-hub, mistty-skills and mistty-theme-patcher, ship no hook
scripts.

Every python plugin folder also carries an `EXAMPLES.md`: a worked example
with setup, a transcript excerpt from a real run or the plugin's fixtures,
and why the plugin works that way. Each deep dive above has an Examples
section walking its demo.

Eight of the twelve share one fixture corpus per plugin under
`plugins/fixtures/`, answered by both language twins and compared by exit
code and parsed JSON; the skills-only plugins, mistty-hub, mistty-theme-patcher
and openwiki have no hook fixtures. The root README's plugin table lists the
same twelve, synced with `plugins/python/`.
