# mistty-memory

Keeps the user's rules and facts per repo, under `~/.vibe/mistty-hub/memory/`. At session start the current repo's and global rules go to the model once, most seen first; before each main-session turn, matching records go as context, ranked by BM25 and sent once per session. Capture auto-writes scored candidates during the soak and logs every decision to `measures.jsonl`; set `capture_auto_write: false` in `config.json` to keep candidates waiting for `accept`.

The model stores a record through the `memory` skill, which runs `python3 bin/mistty-memory.py add|list|forget`. You can run it too; `report` and `eval` are CLI commands. A rule can carry a check (`--check-reply`, `--check-tool`, `--check-path`): a match denies the tool call, sends the reply back, and logs a rule denial. `report` summarizes the store and measures; `eval` scores capture, duplicates and rule adherence against label files. `import <index.md>` turns each `- ` line of a markdown index into a record, as a dry run until `--apply`. Stage 2 adds the Mistral client foundation (`lib/mistral.py`): EU endpoint default, key from `MISTRAL_API_KEY` or `config.json`, 30 EUR daily budget, cache under `cache/mistral/`, and secret-free `model_call` rows in `measures.jsonl`; no hook calls a model yet.

Install from the hub root: `python3 scripts/install.py mistty-memory`, then start a new session. Needs `python3` on the PATH. Tests: `python3 -m unittest discover tests` in this folder. Kept and lost from the 2.x memory module: [PORT.md](PORT.md).

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.
