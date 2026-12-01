---
type: architecture
title: Hooks and session lifecycle
description: Which hooks Vibe 3.1.4 gives plugins, when they bind, the read-only plugin copy, and the PLUGIN_ROOT/PLUGIN_DATA contract.
tags: [hooks, lifecycle, plugin-root]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-25T19:19:40.793Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-b111c8f555604907a4bf6f1e
    resource: repo://scripts/install.py
generated: { by: "vibe", at: "2026-11-25T19:19:40.793Z" }
---

# Hooks and session lifecycle

Vibe runs hooks from a read-only copy of the plugin, so hook scripts read the
project folder from the `cwd` field of their stdin JSON, never from the process
environment. `PLUGIN_ROOT` points at the read-only plugin copy and
`PLUGIN_DATA` at the session's writable data folder.

What Vibe 3.1.4 gives a plugin, and what the hub does with it:

| Vibe gives | The hub |
| --- | --- |
| `pre_tool`: allow, deny, or rewrite, with no ask | Denies until you approve out of band |
| `pre_agent`: add context once per message | Injects rules, style, recalled memory |
| `post_agent`: retry a turn, 3 times at most | Runs end-of-turn checks there |
| Per-session plugin data | State that must outlive a session goes in `~/.vibe/mistty-hub/` |

House rules: hook scripts use the Python 3.12 standard library only, because
Vibe runs them with the system `python3`. A rule that must hold goes in
`pre_tool`, because the model can ignore a `post_agent` retry. In a subagent, a
`post_agent` hook allows at once, since a retry replaces the parent's report.

Hooks bind when a session starts, so after installing or updating a plugin,
start a new Vibe session.
