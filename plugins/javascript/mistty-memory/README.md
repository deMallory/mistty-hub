# mistty-memory (TypeScript twin)

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.

Keeps the user's rules and facts per repo, under `~/.vibe/mistty-hub/memory/`. Before each main-session turn, the records that match the message go to the model as context, ranked by BM25. Same plugin name and toolNamespace as the Python twin, so installing one replaces the other.

Install: `python3 scripts/install.py --lang javascript mistty-memory`, then start a new session. Store records with `node ~/.vibe/plugins/mistty-memory/bin/mistty-memory.ts add|list|forget`. Node builtins only, Node 24.1 or newer.

Tests, from the hub root: `node --test plugins/javascript/mistty-memory/tests` and `python3 -m unittest discover -s plugins/python/mistty-memory/tests`; the shared fixtures in `plugins/fixtures/mistty-memory/` run through both twins, and the parity test pins the records.jsonl bytes on the ASCII fixtures; whitespace folding, code-point budgets, decimal-digit number flips, and `~user` expansion are aligned across twins, while `normalize` can still differ on Unicode characters newer than one runtime's tables.
