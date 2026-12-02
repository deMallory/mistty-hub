# mistty-decisions fixtures

Shared inputs for both twins' fixture runners (`plugins/python/mistty-decisions/tests/test_fixtures.py`
and the TypeScript twin's `tests/fixtures.test.ts`).

`server/*.json` set `"env": { "PLUGIN_DATA": "/vibe-home/logs/data/<session>/mistty-decisions" }` on
purpose: they simulate legacy pre-3.2.0 per-session PLUGIN_DATA layouts, and each twin's harness
translates that env into the 3.2.0 handoff (`mistty-hub/decisions/session-id` under VIBE_HOME)
before spawning the server.
