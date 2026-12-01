---
type: plugin
title: openwiki deep dive
description: How the openwiki plugin wraps the OpenWiki CLI as a Vibe MCP server, keeps it warm under the hub state root, and drives the generated wiki's page lifecycle.
tags: [openwiki, mcp, wiki, documentation]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T10:20:51.817Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-2819c355c4aed806c4955ea8
    resource: repo://plugins/python/openwiki/bin/warm.sh
  - id: openwiki-source-f29a5a7d033a45d50e7bac61
    resource: repo://plugins/python/openwiki/EXAMPLES.md
  - id: openwiki-source-bb5b29c04950f031c7638bcb
    resource: repo://plugins/python/openwiki/mcp.json
  - id: openwiki-source-f5638f59b26fc2f83116eebf
    resource: repo://plugins/python/openwiki/mcp/run.sh
  - id: openwiki-source-e592e2f1ba72726bbfb645f3
    resource: repo://plugins/python/openwiki/README.md
generated: { by: "vibe", at: "2026-11-27T10:20:51.817Z" }
---

# openwiki

The openwiki plugin wraps the OpenWiki CLI as a Vibe plugin: its stdio MCP
server exposes wiki search, read and page-lifecycle tools, and its agent
skill ships under `skills/openwiki/`. It binds no hooks; both language twins
hold the same shell scripts, `mcp/run.sh`, `bin/warm.sh` and
`bin/post-install.sh`, and the same skill.

## The MCP server

`mcp.json` starts `bash ${PLUGIN_ROOT}/mcp/run.sh` as a stdio server. It
exposes ten tools: the retrieval side `openwiki_search`, `openwiki_read`,
`openwiki_list_workspaces` and `openwiki_list_wikis`, and the lifecycle side
`openwiki_begin`, `openwiki_submit_plan`, `openwiki_next_page`,
`openwiki_inspect_page_claims`, `openwiki_submit_page` and
`openwiki_finish`. The CLI behind them also has an interactive terminal
mode; the MCP path is the agent interface.

## Starting warm

Vibe gives an MCP server 10 seconds to start, and a cold `npx` download
loses that race. So `scripts/install.py` runs `bin/post-install.sh`, which
calls `bin/warm.sh`: it pins `openwiki@0.9.0` into
`~/.vibe/mistty-hub/openwiki/pkg` with a hub-owned npm cache, and
`mcp/run.sh` starts that pinned binary. With a cold cache `run.sh` falls
back to `npx`; warm by hand with `bin/warm.sh` from a terminal. Both scripts
find Node 22.22+ themselves: Vibe spawns servers with a minimal PATH, so
they probe nvm, volta, mise and homebrew in turn.

All OpenWiki state, credentials, config, the pinned install and the npm
cache, lives under `~/.vibe/mistty-hub/openwiki`. The wiki itself is Markdown
in `<repo>/openwiki/`, committed with the repository.

## The wiki and its lifecycle

The generated `openwiki/` folder is an evidence index for agents, not
required startup reading: retrieval happens just-in-time, when the user asks
or when source inspection leaves an important uncertainty. The maintenance
process is the resumable page-job lifecycle: `begin` opens or resumes a
durable run, `submit_plan` fixes the page set, then `next_page` and
`submit_page` walk the queue, one researched Markdown page per job, each
page carrying frontmatter and each material claim citing `repo://` evidence
with line spans, and `finish` validates, indexes and persists. A run
interrupted mid-flight stays on disk and resumes; the repo's `AGENTS.md`
carries the standing rules, including never hand-editing generated pages.

## Install

From the hub root: `python3 scripts/install.py openwiki`, then start a new
Vibe session. Needs Node.js 22.22.0 or newer.

## Examples

A worked demo lives at `plugins/python/openwiki/EXAMPLES.md`. Asked to search
the hub wiki for how mistty-gates refuses edits, the session calls
`openwiki_search` through the plugin's MCP server and answers in the wiki's
own words, naming the page it read. The server starts from the pinned install
through `mcp/run.sh`, which keeps state under the hub state root and puts Node
on the PATH, so the first session start beats Vibe's MCP timeout instead of
falling back to a cold npx.
