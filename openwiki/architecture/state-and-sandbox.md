---
type: architecture
title: State and sandbox rules
description: Where plugin state may live, and how the mistty-sandbox hook wraps shell commands with a writable_paths config.
tags: [state, sandbox, config]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-25T19:19:40.793Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-a139933da13fd53945ecf523
    resource: repo://plugins/python/mistty-sandbox/hooks/sandbox.py
generated: { by: "vibe", at: "2026-11-25T19:19:40.793Z" }
---

# State and sandbox rules

Two state locations, by lifetime:

- Per session and per subagent: Vibe's plugin data folder, exposed to hooks and
  MCP servers as `PLUGIN_DATA`.
- Beyond a session: `~/.vibe/mistty-hub/<plugin>/`, the hub state root. This is
  where cross-session state goes, for example the sandbox config and the
  openwiki plugin's npm cache and OpenWiki config dir.

The `mistty-sandbox` plugin wraps approved shell commands in an OS sandbox
(sandbox-exec on macOS, bwrap on Linux). It is off until enabled in
`$VIBE_HOME/mistty-hub/sandbox/config.toml` (default
`~/.vibe/mistty-hub/sandbox/config.toml`) with `enabled = true`, plus optional
`writable_paths = ["~/extra"]` and `network = "deny"`. The cwd and its git
worktree are always writable; `writable_paths` entries are expanded with `~`
and added on top.
