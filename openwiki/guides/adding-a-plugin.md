---
type: guide
title: Adding a plugin
description: The AGENTS.md conventions for a new plugin, from folder and manifest to commit format.
tags: [guide, conventions, commits]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-25T19:19:40.793Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
generated: { by: "vibe", at: "2026-11-25T19:19:40.793Z" }
---

# Adding a plugin

1. Create `plugins/python/<name>/` (and `plugins/javascript/<name>/` for a JS
   twin with the same name and toolNamespace).
2. Write `plugin.json`: Agent Plugins 1.0 `$schema`, `name` equal to the
   folder, semver `version`, and the `ai.mistral.vibe` extension with
   `schemaVersion` 1 and `toolNamespace` = name with `-` as `_`.
3. Add `ai.mistral.vibe/hooks.toml` if the plugin needs hooks; hook scripts
   are stdlib Python 3.12 and read the project from the hook input's `cwd`.
4. Add `skills/<skill>/SKILL.md` and a `README.md` of 10 lines or fewer.
5. Run `python3 scripts/build.py` before every commit; CI runs it too and
   fails on a bad manifest.
6. Commit as `type(domain): subject`, one imperative line under 70 characters,
   where the domain is the plugin name. No body, no trailers.

Rules that must hold go in `pre_tool` hooks. One feature per plugin: a plugin
never needs another one installed.
