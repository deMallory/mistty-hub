# mistty-ledger (TypeScript twin)

Carries context across turns: `post_agent` writes one ledger entry for the finished turn through a model you pick, `pre_agent` adds the entries that match the new request as context. Same plugin name and toolNamespace as the Python twin, so installing one replaces the other.

Install: `python3 scripts/install.py --lang javascript mistty-ledger`, then start a new session. Node builtins only. Tests, from this folder: `node --test`

Config, `MISTTY_LEDGER_URL`, the endpoint keys (env first, then Vibe's keyring), the `fallback` endpoint, the prompts, the reply texts and the state files under `<vibe-home>/mistty-hub/mistty-ledger/` match the Python twin byte for byte; see [its README](../../python/mistty-ledger/README.md). Shared fixtures: `plugins/fixtures/mistty-ledger/`. Every failure exits 0 with empty stdout, so the ledger never blocks a turn.

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.
