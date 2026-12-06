# mistty-pilot

One command for the steering pilot. It freezes a pool of tasks behind a sha256 stamp and writes exactly one outcome record per task, refusing an id outside the pool, a second record, or a pool whose stamp no longer matches.

Install from the hub root: `python3 scripts/install.py mistty-pilot`, then run `python3 bin/mistty-pilot.py` from the plugin folder. The store is `<home>/mistty-hub/mistty-pilot`, the same home order the other mistty plugins use.

`freeze --pilot g8 --approved-by "you" --tasks tasks.json` writes `pool.json`. `label <task>` prints the steers the task received, read from the steer plugin's `steers.jsonl`. `task-outcome <task> success|failure --proof-kind ... --proof-ref ...` writes one ledger line. `kill-line` prints the three S10 lines. `verify` recomputes the stamp and probes each pool worktree.

The pool's real task ids come from your freeze. The plugin adds no core change and no hook.
