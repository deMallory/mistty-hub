# mistty-memory (TypeScript twin)

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.

Keeps the user's rules and facts per repo, under `~/.vibe/mistty-hub/memory/`. At session start, current repo and global rules go once, most seen first; before each main-session turn, matching records go as context, ranked by BM25 and sent once per session. Capture auto-writes scored candidates during the soak (set `capture_auto_write: false` in `config.json` for candidates waiting for `accept`) and logs decisions to `measures.jsonl`.

The `memory` skill runs `node ~/.vibe/plugins/mistty-memory/bin/mistty-memory.ts add|list|forget`; `report [--json]` summarizes the store and measures, and `eval` scores capture, duplicates and rule adherence against label files. Same plugin name and toolNamespace as the Python twin, so installing one replaces the other. Stage 2 adds the Mistral client foundation (`lib/mistral.ts`): EU endpoint default, key from `MISTRAL_API_KEY` or `config.json`, 30 EUR daily budget, cache under `cache/mistral/`, and secret-free `model_call` rows in `measures.jsonl`. Stage 3A adds optional capture shadow mode: set `{"capture_classifier": "shadow"}` in `config.json` to log typed classifier candidates to `shadow.jsonl` without changing the store; `eval` also scores shadow capture. The default is off, so no hook calls a model.

Install: `python3 scripts/install.py --lang javascript mistty-memory`, then start a new session. Node builtins only, Node 24.1 or newer. Tests, from the hub root: `node --test plugins/javascript/mistty-memory/tests` and `python3 -m unittest discover -s plugins/python/mistty-memory/tests`; shared fixtures and parity tests cover both twins.
