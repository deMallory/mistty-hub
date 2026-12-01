---
type: architecture
title: Plugin layout and language twins
description: The plugins/<lang>/<name>/ folder contract, the javascript-twin rule, its extracted module folders, and how shared code is vendored into _shared/.
tags: [layout, plugins, shared]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T10:20:51.817Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-63a71e2f902fe8af78df2089
    resource: repo://plugins/javascript/mistty-gates/ai.mistral.vibe/hooks.toml
  - id: openwiki-source-2441747a213209b12f4505eb
    resource: repo://plugins/python/mistty-style/EXAMPLES.md
  - id: openwiki-source-4810cabd6920d0d3d216089c
    resource: repo://scripts/build.py
generated: { by: "vibe", at: "2026-11-27T10:20:51.817Z" }
---

# Plugin layout and language twins

One folder per language per plugin. A plugin lives under `plugins/python/<name>/`
and a JavaScript rewrite goes under `plugins/javascript/<name>/` with the same
folder name, manifest `name`, and `toolNamespace`, so one twin replaces the
other in `~/.vibe/plugins/<name>`.

A python plugin folder holds:

| Path | Holds |
| --- | --- |
| `plugin.json` | Agent Plugins 1.0 manifest with an `ai.mistral.vibe` block, schemaVersion 1, toolNamespace = name with `-` as `_` |
| `ai.mistral.vibe/hooks.toml` | Hook bindings |
| `hooks/` | Hook scripts |
| `skills/<skill>/SKILL.md` | Skills |
| `README.md` | What it does and how to install, 10 lines or fewer |
| `EXAMPLES.md` | A worked example: setup, a transcript excerpt from a real run or the plugin's fixtures, why it works this way |

A JavaScript twin holds the same manifest, hook bindings and README, plus its
modules split by concern:

| Path | Holds |
| --- | --- |
| `hooks/` | Entry points only. `hooks.toml` names each by exact path |
| `types/` | Types and interfaces shared by two or more modules |
| `constants/` | Exported constant values: wording tables, names, limits, patterns |
| `utils/` | Pure helpers. Dependencies injected, no fs, env or stdin at import time |
| `lib/` | Domain modules: decision logic, stores, engines |
| `bin/`, `mcp/`, `tests/` | CLI and MCP entry files, and the `node --test` suite |

Two rules keep the split honest. A folder ships only when it holds a real
extracted file, so a small twin stays flat instead of carrying empty scaffolding.
And an entry file never moves from the path its `hooks.toml` row names: Vibe
resolves `${PLUGIN_ROOT}/hooks/<file>.ts` at load time, so the refactor that
introduced these folders moved decision modules to `lib/` and left every entry
path in place.

Code shared between plugins lives in `shared/python/` and `shared/javascript/`.
`scripts/build.py` copies a plugin's language tree into its `_shared/`, because
Vibe has no shared-library slot between plugins; only plugins with hooks ship a
copy. `scripts/build.py` enforces the twin rule: a javascript plugin without a
same-named python twin with equal name and toolNamespace fails the build.
