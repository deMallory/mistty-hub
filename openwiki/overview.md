---
type: overview
title: Overview
description: What the MISTTy hub is, the one-feature-per-plugin rule, and how plugins install into Mistral Vibe.
tags: [overview, install]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T18:36:13.449Z
sources:
  - resource: repo://installer/README.md
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-7a548cb6501e40e1994e45cf
    resource: repo://installer/package.json
  - id: openwiki-source-f52105e5d1aa2a81d4a8c947
    resource: repo://plugins/python/mistty-hub/plugin.json
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
generated: { by: "vibe", at: "2026-11-28T18:36:13.449Z" }
---

# Overview

The MISTTy hub is a set of small plugins for Mistral Vibe 3.1.4 and later.
Each plugin ports a single feature from MISTTy, a fork of Vibe, so it runs in
the official CLI. Pick the plugins you want; each works alone.

Twelve plugins live here today: checks, decisions, gates, herdr, hub, memory,
sandbox, skills, style, theme-patcher, tmux and openwiki. The `mistty-hub`
plugin adds the `/hub` and `/hub-tooling` slash commands. Nine of them also
ship a TypeScript twin under `plugins/javascript/<name>/` that replaces the
python one when installed; see
[Plugin layout and language twins](architecture/plugin-layout.md) for the
folder contract both languages follow.

Install from a clone with `./install.sh` or `python3 scripts/install.py
<name>` (or no names for all), which copies the plugin into
`~/.vibe/plugins/`, then start a new Vibe session. A Node installer with an
animated picker lives in `installer/` and ships as the npm package
`mistty-hub` (`npx mistty-hub` once published); see
[Build checks and install](architecture/build-and-install.md) and
[The installer picker TUI](architecture/installer-picker.md). See
[Plugin inventory](reference/plugins.md) for the list.

The rules that shape every plugin live in `AGENTS.md`; the short version:
one feature per plugin, hooks in stdlib Python, state that outlives a session
under `~/.vibe/mistty-hub/<plugin>/`, and `python3 scripts/build.py` before
every commit.
