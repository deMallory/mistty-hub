# openwiki

Wraps [OpenWiki](https://github.com/langchain-ai/openwiki) as a Vibe plugin: its stdio MCP server exposes wiki search, read, and page-lifecycle tools, and its agent skill ships under `skills/openwiki/`.

Needs Node.js 22.22.0 or newer. Install pins `openwiki@0.9.0` into `~/.vibe/mistty-hub/openwiki/pkg` (install.py runs `bin/post-install.sh`, which calls `bin/warm.sh`), and `mcp/run.sh` starts that pinned binary, so the first session start beats Vibe's 10 s MCP startup timeout. To warm by hand, run `bin/warm.sh` from a terminal; with a cold cache `run.sh` falls back to `npx`.

Install from the hub root with `python3 scripts/install.py openwiki`, then start a new Vibe session.

OpenWiki state (credentials, config, the pinned install, the npm cache) lives in `~/.vibe/mistty-hub/openwiki` via `mcp/run.sh` and `bin/warm.sh`. The wiki itself is Markdown in `<repo>/openwiki/`.

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.
