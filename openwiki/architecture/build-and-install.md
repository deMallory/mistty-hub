---
type: guide
title: Build checks and install
description: What scripts/build.py validates before every commit and CI run, how install.sh and scripts/install.py land plugins into Vibe's plugin folder, and the Node installer in installer/ that ships as the npm package mistty-hub.
tags: [build, install, scripts, ci, installer]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T18:36:13.449Z
sources:
  - resource: repo://install.sh
  - resource: repo://installer/package.json
  - resource: repo://installer/scripts/sync-plugins.mjs
  - resource: repo://installer/src/cli.ts
  - resource: repo://.github/workflows/ci.yml
  - resource: repo://README.md
  - id: openwiki-source-0f93ab47141f2d1e6df113ba
    resource: repo://installer/src/lib/add.ts
  - id: openwiki-source-4810cabd6920d0d3d216089c
    resource: repo://scripts/build.py
  - id: openwiki-source-b111c8f555604907a4bf6f1e
    resource: repo://scripts/install.py
generated: { by: "vibe", at: "2026-11-28T18:36:13.449Z" }
---

# Build checks and install

Two stdlib-only scripts at the repo root keep the plugin set loadable, and a
zero-dependency Node installer in `installer/` ships the same choices as the
npm package `mistty-hub`.

## scripts/build.py

`python3 scripts/build.py [names...]` vendors each plugin's language tree from
`shared/<lang>/` into the plugin's `_shared/` (only plugins with hooks get a
copy) and then checks every manifest against the parts of the Agent Plugins 1.0
contract that Vibe 3.1.4 enforces at load time, so a broken plugin fails here
instead of as a live-session diagnostic.

Checks per plugin:

- `plugin.json` parses; `$schema` is the exact Agent Plugins 1.0 URL; `name`
  equals the folder name and matches Vibe's name rule; `version` is semver.
- The `ai.mistral.vibe` extension exists with `schemaVersion` 1 and
  `toolNamespace` equal to the folder name with `-` turned into `_`.
- `ai.mistral.vibe/hooks.toml` has only known keys, known hook types, unique
  names, and `${PLUGIN_ROOT}/...` command references that point at real files.
- A plugin under `plugins/javascript/` has a twin folder of the same name under
  `plugins/python/` with the same manifest name and toolNamespace.
- A JavaScript twin's imports point down its module layers, `types/`,
  `constants/`, `utils/`, `lib/`, then the entries: an import that reaches
  up, or outside the plugin, fails the build.

A named plugin also pulls in its twin from the other language tree, so both
paths run the same checks. It prints one line per problem and exits 1 if there
is any. AGENTS.md requires running it before every commit; CI runs it too.

## scripts/install.py

`python3 scripts/install.py [--lang python|javascript] [--link] [--uninstall]
[--list] [names...]` installs plugins into `$VIBE_HOME/plugins/<name>`
(default `~/.vibe/plugins/<name>`), as a copy, or as a symlink to this clone
with `--link`. `--lang` picks which language twin to install, python by
default, so one twin replaces the other. With no names it installs every plugin
in the chosen tree. `--list` shows what is installed and which language each
copy came from (inferred from hook file suffixes, so a hookless plugin shows
`unknown`). `--uninstall` removes the named plugins.

Installing runs the build first. After an install or update, start a new Vibe
session: hooks bind when a session starts, and an open session keeps the old
ones.

After copying, install.py runs the plugin's `bin/post-install.sh` once if it
ships an executable one, with the same `VIBE_HOME`. A post-install failure
warns and does not fail the install: the plugin still lands, it just starts
cold. The openwiki plugin uses this to pin its CLI package under
`~/.vibe/mistty-hub/openwiki/` so its MCP server starts warm.

## install.sh

`./install.sh <plugin|all> [--lang python|javascript]` is the bootstrap entry
point. With a name it passes straight through to `scripts/install.py`; with
no arguments it prints a numbered menu of every plugin plus a language menu,
then execs `scripts/install.py` with the choice. It refuses to run from a
bare copy of the script (no `scripts/install.py` next to it).

## The Node installer: installer/

`installer/` is the npm package `mistty-hub` (bin `mistty-hub` ->
`dist/cli.js`, engines node >=22, zero runtime dependencies, exact-pinned
devDependencies with a committed lockfile). `node installer/dist/cli.js` opens
the animated picker; `... add <plugin|all> [--lang] [-a vibe] [--source]`
installs without a TTY; `... demo-anim [--once]` plays the animation reel.
Source resolution walks up from the cwd looking for a hub checkout
(`plugins/` + `scripts/install.py`), then falls back to the `plugins/` tree
bundled into the tarball by `scripts/sync-plugins.mjs` on `prepack`, so
`npx mistty-hub` works outside a clone. The picker's design is documented in
<!-- openwiki: broken internal link [/openwiki/architecture/installer-picker.md] link "/openwiki/architecture/installer-picker.md" is root-absolute, which no real consumer resolves against the repository root (not a coding agent reading the page, not GitHub's Markdown renderer, not a local viewer); use a path relative to this file instead. Fix the href or restore the target, then delete this comment. -->
[the installer picker TUI](/openwiki/architecture/installer-picker.md).

CI runs `python3 scripts/build.py` (manifests job) and `npm ci && npm test`
in `installer/` on every pull request.
