# mistty-headless

Pins worker terms in every session, subagents included. When a prompt mentions "workers", "headless" or "lite workers", a `pre_agent` hook adds one rule as model-only context: those terms mean headless sessions in a `mistty workers` host (no pane, steered with `list_sessions`, `send_to_session`, `read_session`), never subagents. "Lite workers" means a fresh host on the same worker model. The hook never blocks a turn.

Install from the hub root: `python3 scripts/install.py mistty-headless`, then start a new session. Needs `python3` on the PATH. Examples: [EXAMPLES.md](EXAMPLES.md).

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.
