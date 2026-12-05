---
name: hub-tooling
description: The mistty-hub back office. Probe every hub plugin's live state on this machine, one probe per plugin, and emit one table with state, what it buys you and where to tweak. Load when the user types /hub-tooling or asks what the installed mistty plugins are doing right now.
user-invocable: true
---

# The back office

1. Find the hub root as the `/hub` skill does: the session cwd when it is the
   hub checkout, else the folder holding `plugins/` and `scripts/install.py`.
   Each plugin's README.md and EXAMPLES.md under it carry the buys-you line.
2. A plugin missing from `~/.vibe/plugins/` is normal: report "not installed"
   plus its buys-you line, and probe nothing.
3. Probe the installed ones, in this order, each against its own store. Use
   the exact fallback wording when a probe comes back empty; never guess.
   - mistty-memory: `python3 ~/.vibe/plugins/mistty-memory/bin/mistty-memory.py --cwd <session cwd> list`. Fallback: the CLI itself prints "no records".
   - mistty-decisions: `python3 ~/.vibe/plugins/mistty-decisions/bin/decisions.py list` for open lines, `list all` for the settled ones. Fallback: "No open decisions."
   - mistty-gates: never probe it from bash. The guard refuses any bash command naming its CLI or its state dir, whatever quotes it carries. The mode rides the session banner when the gate is on. Otherwise the state is "mode unknown, run the mode command in your terminal" and the tweak tells the user to run `mistty-gov status` there, typed by them.
   - mistty-sandbox: read `~/.vibe/mistty-hub/sandbox/config.toml`: enabled, writable_paths, network. Fallback: "not configured, sandbox off".
   - mistty-theme-patcher: call `mcp_theme_patcher.list_themes` when the tool is in the session. A row whose stored name is longer than its name is a patched-in theme, the padding bytes mark it. Fallback: "not installed".
   - openwiki: from the hub checkout read `openwiki/.last-update.json` (updatedAt, status) and count `pages` in `openwiki/.page-manifest.json`. Fallback: "no wiki".
   - mistty-herdr: list `~/.vibe/mistty-hub/herdr/` and read the small per-pane JSON files there. Fallback: "no panes reported".
   - mistty-ledger: read `~/.vibe/mistty-hub/mistty-ledger/config.json` (url, model, fallback url and model; never print a key) and count the files in its `sessions/`. Fallback: "no url, ledger off".
   - mistty-tmux: inside tmux run `tmux show-options -p -v '@mistty_state'`; tmux answering "invalid option" means no state is set. Fallback: "outside tmux".
   - mistty-style, mistty-checks, mistty-skills: nothing persisted, the state is per session. No probe; one benefit line each.
4. Emit ONE report: a markdown table, one row per plugin, columns State |
   What it buys you | Where to tweak. The buys-you line is one sentence from
   the plugin's README or EXAMPLES.md in the hub checkout. The tweak names
   the config file or CLI command that changes the behavior, not the plugin
   folder.
5. End the report with one line per plugin the user might want to change,
   naming the exact file or command.
6. Never write, install, patch or ratify anything. This skill is read-only.
