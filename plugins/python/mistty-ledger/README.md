# mistty-ledger

Carries context across long sessions. When a turn ends, `post_agent` writes one ledger entry for it through a model of your choice. When a turn starts, `pre_agent` adds the entries that match the new request as context. Below a token threshold, estimated from the transcript, nothing runs.

Set the model in `~/.vibe/mistty-hub/mistty-ledger/config.json`: `url` (an OpenAI-compatible chat endpoint) and `model`, plus `api_key_env_var` for a hosted model: the variable holding its bearer key, else the key Vibe stored under that name in the OS keyring. An optional `fallback` object (`url`, `model`, `api_key_env_var`) is called only when the first endpoint does not answer. `MISTTY_LEDGER_URL` overrides `url`. With no url the plugin stays off and says so once per session.

Install from the hub root: `python3 scripts/install.py mistty-ledger`, then start a new session. Needs `python3` on the PATH. Examples: [EXAMPLES.md](EXAMPLES.md).

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.
