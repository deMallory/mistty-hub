# openwiki, live

## Setup

Install from the hub root: `python3 scripts/install.py openwiki`, then start a new Vibe session. Install pins `openwiki@0.9.0` under `~/.vibe/mistty-hub/openwiki/pkg` and warms it; needs Node.js 22.22.0 or newer.

## The demo

Point the session at a repo that carries a generated wiki, with the repo root named:

```text
> Search the mistty-hub wiki (root /path/to/mistty-hub)
  for how mistty-gates refuses edits.
```

The session log shows the search going through the plugin's MCP server:

```text
tools.mcp_openwiki.openwiki_search({
  root: '/path/to/mistty-hub',
  query: 'How does the mistty-gates plugin refuse source edits until the
  user approves the plan? Edit denial mechanism, gates, modes.',
  limit: 10 })
```

The answer comes back as the wiki's own words, with the page named:

```text
  Secrets (.env, .pem, keys) are refused in every mode but dev, even reads. A
  crash in gate.py denies the call; a damaged state file fails closed to
  review. strict is unset, so a timeout never denies with the gate off.
  Source: wiki page openwiki/plugins/mistty-gates.md.
```

The table above that paragraph lists what each mode refuses, work through dev, straight from the page.

## Why it works this way

The wiki is plain Markdown under `<repo>/openwiki/`, so search is local and the answer can cite its page; the model says which page it read, and you can open it. The stdio server starts from the pinned install through `mcp/run.sh`, which keeps state under `~/.vibe/mistty-hub/openwiki` and adds Node to the PATH, so the first session start beats Vibe's 10 second MCP timeout instead of falling back to a cold `npx`.
