# mistty-gates

Modes and gates for Vibe: source edits are refused until you approve, from your own terminal.

Install: `python3 scripts/install.py mistty-gates`, then `alias mistty-gov='python3 ~/.vibe/plugins/mistty-gates/bin/mistty-gov.py'`. Stdlib only. Tests, from the hub root: `python3 -m unittest discover -s plugins/python/mistty-gates/tests`. After install the `approve` shim sits on PATH, so `!approve plan` opens the plan gate from the prompt; `approve` takes one or more gates.

In the folder you start Vibe in: `mistty-gov mode work`, then `mistty-gov approve` once the plan is right. `status` shows the gates; `off` turns them off; `yes <class>` releases one call that reaches past the session's own worktree, for 120 seconds. A folder never configured starts in `work`; `off` sticks across sessions until you set a mode. The model reads the enforced mode through the read-only `mistty_mode` tool; only you change it. The modes and the seven shared classes: [MODES.md](MODES.md).

A model that writes the state file through an obfuscated shell command gets past the gate; keep bash on ask.

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.
