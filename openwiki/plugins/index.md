# Files

- [mistty-checks deep dive](mistty-checks.md) - How mistty-checks sends a turn back when its final answer claims work the turn did not do, and how it inspects every edited file.
- [mistty-decisions deep dive](mistty-decisions.md) - How mistty-decisions logs the calls no human answered, how you ratify or reverse them, and how a reversed line rides back to the session.
- [mistty-gates deep dive](mistty-gates.md) - How mistty-gates refuses edits until you approve out of band: modes and gates, the per-project state file, the pre_tool decision flow, shell edit detection, secrets, fail-closed rules, and the mistty-gov CLI.
- [mistty-herdr deep dive](mistty-herdr.md) - How mistty-herdr tells a herdr pane whether the session is working, blocked or idle, and how the pane is released on exit.
- [mistty-hub](mistty-hub.md)
- [mistty-memory deep dive](mistty-memory.md) - How mistty-memory stores the user's rules per repo, recalls the matching ones with BM25 before each turn, and keeps both language twins byte-identical.
- [mistty-sandbox deep dive](mistty-sandbox.md) - How mistty-sandbox wraps approved shell commands in an OS sandbox on macOS and Linux, what stays writable, and how the model learns of a refusal.
- [mistty-skills](mistty-skills.md)
- [mistty-style deep dive](mistty-style.md) - How mistty-style injects the voice rules into every user message as model-only context, and ships the full rules as a knowledge page.
- [mistty-theme-patcher deep dive](mistty-theme-patcher.md) - How mistty-theme-patcher writes the hub's themes into the official Vibe binary by overwriting built-in theme rows, and how to get the stock binary back.
- [mistty-tmux deep dive](mistty-tmux.md) - How mistty-tmux shows the session's working, blocked or idle state in the tmux pane border, with pane options and a per-pane state file.
- [openwiki deep dive](openwiki.md) - How the openwiki plugin wraps the OpenWiki CLI as a Vibe MCP server, keeps it warm under the hub state root, and drives the generated wiki's page lifecycle.
