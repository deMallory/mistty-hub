# mistty-checks (TypeScript twin)

Sends a turn back when its final answer claims what the turn did not do: "tests pass" with no test run or after a failing one, a fix said to be verified with no `mutation:` record, a number or sha no tool input or output of the turn carried, a causal claim with no reviewer pass, files changed after the last test run, or an announced action with no result. The record also counts the turn's approvals from the session journal and the two read fields. At most 2 send-backs per turn, one question each; subagent turns are never sent back. Same plugin name and toolNamespace as the Python twin, so installing one replaces the other.

After each `write_file` or `edit`, it checks the file: Python is compiled through `python3` on the PATH and, when `ruff` is on the PATH, linted for undefined names; Rust `Regex::new` literals are scanned for syntax the regex crate rejects. Findings reach the model only.

Install: `python3 scripts/install.py --lang javascript mistty-checks`, then start a new session. Node builtins only. Tests, from the hub root: `node --test plugins/javascript/mistty-checks/tests`

| What changed in the twin | Detail | Where |
| --- | --- | --- |
| Node floor | below 24.1.0 the entries exit 0 with no output, like every other error here: a broken check never blocks a turn | `hooks/turn-checks.ts`, `hooks/check-edit.ts`, `shared/javascript/node-floor.ts` |
| Entries always run their main | each entry ends in a try/catch around a bare `await main()`, no import.meta guard | `hooks/turn-checks.ts:40`, `hooks/check-edit.ts:50` |
| Shared fixtures | turn and edit cases under `plugins/fixtures/mistty-checks/`, each step's expected record file text included so both twins write byte-identical state | `plugins/fixtures/mistty-checks/turn/claim-denied.json` |
| Both fixture runners | Python runs every fixture through the real hooks in a subprocess; the TS twin runs the same files through the entries with `process.execPath`, with a PATH holding only a `python3` symlink so the compile check is deterministic | `plugins/python/mistty-checks/tests/test_fixtures.py`, `plugins/javascript/mistty-checks/tests/fixtures.test.ts` |

The per-session record lives in `$VIBE_HOME/mistty-hub/checks/<session>.json` with the folder mode 0700 and the file mode 0600, written through a unique temp file and replaced atomically, and pruned of files untouched for 30 days. The reviewer check calls `task` with agent `reviewer`, which asks for approval unless `reviewer` sits in `[tools.task] allowlist` in your config. A quoted phrase, or one after a negation in its sentence, is not a claim.
