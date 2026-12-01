# mistty-sandbox (TypeScript twin)

Runs each bash and process.start command inside an OS sandbox: `sandbox-exec` on macOS, `bwrap` on Linux. Reads stay open. Writes go to the session folder, its git worktree, temp dirs and the paths you add. A missing binary runs the command unsandboxed and says so. Same plugin name and toolNamespace as the Python twin, so installing one replaces the other.

Install: `python3 scripts/install.py --lang javascript mistty-sandbox`. Node builtins only; git is spawned read-only to find the worktree. Tests, from the hub root: `node --test plugins/javascript/mistty-sandbox/tests`

Off until you turn it on, in `$VIBE_HOME/mistty-hub/sandbox/config.toml`: `enabled = true`, plus `writable_paths = ["~/extra"]` and `network = "deny"` if you want them. The twin parses that file's TOML subset (top-level `key = value` with booleans, strings, numbers and arrays); a damaged file keeps the wrap off, like the Python twin's tomllib failure.

| What changed in the twin | Detail | Where |
| --- | --- | --- |
| Node floor | below 26.13.1 the wrap entry answers `the sandbox hook failed; the command ran unsandboxed` and the hint entry exits silently, matching each hook's own failure mode | `hooks/wrap.ts:61`, `hooks/hint.ts:16`, `shared/javascript/node-floor.ts` |
| Entries always run their main | each entry ends in a try/catch around a bare `await main()`, no import.meta guard | `hooks/wrap.ts:89`, `hooks/hint.ts:34` |
| Shared fixtures | hook and lib cases under `plugins/fixtures/mistty-sandbox/`; the PATH given to the hooks holds only the fixture's fake binaries, so which binary exists is deterministic | `plugins/fixtures/mistty-sandbox/hook/wrap-off.json`, `plugins/fixtures/mistty-sandbox/lib/wrap-darwin-sandbox-exec.json` |
| Both fixture runners | Python runs every fixture through the real hooks in a subprocess and the lib calls in-process; the TS twin runs the same files through the entries with `process.execPath` and the module directly | `plugins/python/mistty-sandbox/tests/test_fixtures.py`, `plugins/javascript/mistty-sandbox/tests/fixtures.test.ts` |
| State file byte-identity | the seatbelt profile the wrap writes is checked byte-for-byte in `expect_files` | `plugins/fixtures/mistty-sandbox/lib/wrap-darwin-sandbox-exec.json` |

A wrapped command no longer matches your allowlist, so with bash on `ask` every shell call asks.
