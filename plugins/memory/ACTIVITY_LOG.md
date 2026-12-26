# mistty-memory activity log

Append newest first. One entry per meaningful action, with date, branch/commit when known,
proof and Linear reference.

## 2026-12-26 (Stage 4 soak start)

- Live fixes PR #35 merged to main (`48e0b20`); plugin installed on David's Mac from that tree to `~/.vibe/plugins/mistty-memory`.
- Live config at `~/.vibe/mistty-hub/memory/config.json` (0600): `capture_auto_write: true`, all shadow modes on (`capture_classifier`, `dedup_judge`, `prose_judge`, `curator`: `"shadow"`), `mistral_batch_base_url: "https://api.mistral.ai/v1"`, `mistral_models.prose: "ministral-8b-latest"` because the EU API list lacks `shieldstral-1-0-3b`.
- Pre-soak live store snapshot: 15 repo folders, 14 legacy candidate logs (~1100 lines), 2 stores with records (repo `ff557f5974247c2b` 4, `global` 4), no measures or shadow logs. Rollback: set a key to `"off"`.
- Live smoke: `mistral-5-nano` and `ministral-8b-latest` chat JSON succeed; real batch job uploads and creates as `QUEUED` (pending after 15 min; poll window 30 min).
- Weekly checks due 2027-01-02, 2027-01-09, 2027-01-16; week-four go/no-go due 2027-01-23. Ledger and plan updated.

## 2026-12-26 (live Mistral smoke fixes)

- Live smoke on the Mac with the real EU key found three client gaps before the soak: `mistral-5-nano` rejects `temperature: 0`; reasoning models return `message.content` as a content-block list with thinking and text blocks; and the Mistral Batch API has no `/batch` route on the EU host, requires `POST /batch/jobs` with top-level `model`, and only creates jobs on `https://api.mistral.ai/v1`.
- Removed `temperature` from chat and batch request bodies in both twins and fixtures, and updated the request-shape test.
- Added message text extraction for string content or content-block lists (only `type: "text"` blocks), in `lib/mistral.py/.ts` with Python and JS tests.
- Added `mistral_batch_base_url` config (`https://api.mistral.ai/v1` default) to both twins, moved batch steps to that base and routes (`/files`, `/batch/jobs`, `/batch/jobs/<id>`, `/files/<id>/content`), added top-level `model`, added `TIMEOUT_EXCEEDED` to terminal statuses, and changed polling to 5 s x 360 (30 min).
- Live verification: `mistral-5-nano` and `ministral-8b-latest` chat calls succeed with strict JSON; a real batch job uploads and creates as `QUEUED` (it was still queued after 15 min, so the batch poll window is now 30 min). Updated both READMEs, EXAMPLES, PORT, page, config/mistral docstrings and the Stage 2/3 ledger.
- Verification: build 30 plugins clean, Python memory suite 261 tests OK (1 skipped), Node memory suite 226 tests (225 pass, 1 skipped), tsc clean, ESLint 0 errors (60 warnings).

## 2026-12-26 (Stage 3D curator)

- Added `curator` config (`off` default, `shadow` and `active`; invalid falls back to `off`), `mistral_models.curator` default `ministral-8b-latest`, and `curate [--json]` CLI in both twins.
- Added Batch API support in `lib/mistral.py/.ts`: JSONL upload to `/files`, `/batch` create, poll loop (60 x 1 s), output download and strict schema validation, shared cache, daily budget, secret-free `model_call` rows and 0.5 price factor (`BATCH_COST_FACTOR`). Fail-open error codes cover upload/create/poll/timeout/failed/output/network/http/schema.
- Added `lib/curator.py/.ts`: deterministic exact-duplicate merge (canonical by seen count, check, valid_from, key, hash; sums seen count, closes source with `superseded_by`) and 90-day one-off expiry for current records not involved in a merge; contested-pair digest via Batch API (task `curator`, prompt `curator-v1`, up to 20 repo-then-global pairs, redacted 1000-code-point statements, strict schema actions merge/supersede/expire/keep, reason 300, successor statement 500).
- Shadow mode logs `shadow_curator` proposals to `shadow.jsonl` only and logs one `curator` measure row with mode, status, model, prompt version, deterministic/model/applied counts, cost, latency and unresolved contested count. Active mode applies deterministic merges, deterministic expires and model proposals; supersede writes a `curator` successor snapshot and both old records become superseded; keep leaves the pair for David; never deletes. Off is a no-op with no rows.
- Added recorded Batch fixtures `curator-merge.json`, `curator-supersede.json` and CLI fixture `curator-off.json`; new Python and JS tests (22 and 20) cover config, bounds/redaction, proposal normalization, request hash, batch flow/poll/cache/cost/failures, deterministic merge/expire boundaries/history, shadow/measures, pair cap/global scope, active merge/supersede/expire/keep, model error on deterministic pass and cache-backed CLI. Updated docs, page, PORT, config/measures docstrings and ledger.
- Verification: `python3 scripts/build.py` 30 plugins clean; Python memory suite 260 tests OK (1 skipped); Node memory suite 225 tests (224 pass, 1 skipped); `npx tsc --noEmit` clean; `npx eslint .` 0 errors, 75 warnings.

## 2026-12-26 (Stage 3C prose rule judge shadow mode)

- Added `prose_judge` config (`off` default, `shadow` opt-in) in both twins, plus `lib/prose_judge.py/.ts`.
- Reply hook (`rule-check-reply`) runs the shadow pass after deterministic checks in main sessions only; subagents are skipped. It gathers live `rule` records without a deterministic check, repo scope first then global scope, one per key.
- Up to 3 rules judged per turn and at most 1 judge call per rule per turn. Existing `shadow_prose` rows for the same turn count toward the cap and skip that rule for the rest of the turn; errors retry on a later turn.
- Input wraps redacted, 4000-code-point-bounded `{"rule","reply"}` JSON as untrusted data. Strict schema `{violated: boolean, how_to_apply: string max 300}`; `how_to_apply` redacted, trimmed and capped at 300 code points; empty allowed unless violated, which triggers fallback.
- Primary call uses `mistral_models.prose` (default Shieldstral 1.0 3B), task `prose_judge`, prompt `prose-judge-v1`. On failure or invalid value, falls back to `mistral_models.dedup` (default Ministral 3 8B) with prompt `prose-judge-v1-fallback`. `fallback` records whether the second call ran; `model` and `prompt_version` record the final attempt; both failing yields status `error`.
- Shadow entries use `shadow.jsonl` event `shadow_prose` with `turn_id`, `rule_key`, `rule_hash`, redacted `rule_statement`, status, violated, redacted `how_to_apply`, model, prompt version and fallback. Store and hook reply are unchanged; shadow errors print to stderr and exit 0.
- `eval --prose-labels` (alias `--prose`) adds `prose_judge_agreement` and `prose_judge` counts (`total`, `agreed`, `false_blocks`, `retries`), plus three human lines. Labels use `rule_key`/`rule`/`key` plus `turn_id`, confirmed `violated` and optional `how_to_apply`.
- Added recorded fixtures `prose-violated.json`, `prose-not-violated.json`, `prose-fallback.json`, `state/record-prose-rule.jsonl`, hook fixture `reply-prose-shadow.json` and CLI fixture `eval-prose.json`; updated existing eval fixtures for the new fields. New Python and JS tests (16 each) cover config, redaction/bounds, verdict normalization, request hashes, rule selection, fallback paths, both-fail error, cap and same-turn skip, error retry, cache-backed hook, deterministic deny preservation, subagent skip, eval and redaction. Updated docs, page, PORT, hooks.toml (`rule-check-reply` timeout 360 s) and ledger.

## 2026-12-26 (Stage 3B dedup residue judge shadow mode)

- Added `dedup_judge` config (`off` default, `shadow` opt-in) in both twins, plus `lib/dedup_judge.py/.ts`.
- Judges unresolved pairs: current-turn contested candidates matched by the deterministic ladder or stored contested record, plus existing repo/global contested pairs whose `contested_with` points at another record. Candidate pairs first; one call per pair; max 5 pairs per turn; pairs already logged `ok` in `shadow.jsonl` are skipped, error rows retry later.
- Input wraps redacted, 4000-code-point-bounded statements as untrusted JSON. Strict schema `{verdict: same|different|contradicts|unsure, reason: max 300}`; reason redacted, trimmed and bounded. Model defaults to `mistral_models.dedup` (Ministral 3 8B), task `dedup_judge`, prompt `dedup-judge-v1`.
- Shadow entries use `shadow.jsonl` event `shadow_dedup` with pair id (sha256 of sorted content hashes), source, hashes, statements, rounded jaccard, status, verdict, reason and model. Store behavior is unchanged; both shadows are independently fail-open.
- `eval --dedup-labels` (aliases `--dedup`, `--residue-labels`) adds `dedup_judge_agreement` and `dedup_judge` counts (`total`, `agreed`, `false_supersedes`), plus two human lines. Label matching uses pair id first, else order-independent normalized redacted statements.
- Added recorded fixtures `dedup-same.json`, `dedup-different.json`, `dedup-contradicts.json`, `dedup-unsure.json`, and CLI fixture `eval-dedup.json`; new Python and JS tests (14 each) cover config, redaction/bounds, verdict normalization, pair id/request hash, store and candidate pairs, cap 5, skip/retry, cache-backed hook, eval and false supersedes. Updated docs, page, PORT, hooks.toml (memory-capture timeout 360 s) and ledger.
- Earlier (this turn): merged the project ledger docs in PR #30 and Stage 3A capture shadow mode in PR #31; commented on Linear MTY-983.

## 2026-12-26 (Stage 3A capture classifier shadow mode)

- Added `capture_classifier` config (`off` default, `shadow` opt-in) in both twins, plus `lib/capture_classifier.py/.ts`, `lib/shadow.py/.ts` and `shadow.jsonl` under the repo folder.
- Gate call uses `mistral_models.triage` (default `mistral-5-nano`, task `capture_gate`, prompt `capture-gate-v1`, schema `{has_memory: boolean}`). Extraction uses `mistral_models.capture` (default `ministral-8b-latest`, task `capture_extract`, prompt `capture-extract-v1`) with the strict candidate schema, 5-candidate cap, redaction, slug fallback and dedup.
- Shadow mode runs after deterministic capture, never changes the store, redacts and caps prompt text to 4000 code points, and records `ok`, `gate_false` or `error` rows with model names and typed candidates. The memory-capture hook timeout was 100 seconds for 3A shadow mode (raised to 360 s for Stage 3B).
- `eval --capture-labels` now adds `shadow_capture_precision`, `shadow_capture_recall` and `capture_shadow` counts in JSON and two shadow lines in human output.
- Added recorded fixtures `capture-gate-true.json`, `capture-gate-false.json`, `capture-extract.json`; new Python and JS tests (12 Python, 11 JS) cover config, redaction/bounds, normalization, gate/extract paths, errors, cache-backed hook integration, eval and prune; existing eval fixtures now stage `shadow.jsonl` and expect shadow metrics.
- Updated both READMEs, EXAMPLES, PORT, plugin page, hooks.toml, and the ledger docs. Active capture writes remain gated on David-confirmed labels.

## 2026-12-26 (project ledger)

- Split the memory plan into a tracked project ledger under `plugins/memory/`: `README.md` (index and current state), `PLAN.md` (goal, decisions, roadmap, pipeline), per-stage specs and records `STAGE1.md`, `STAGE2.md`, `STAGE3.md`, `STAGE4.md`, and `EVAL_PROTOCOL.md`.
- `STAGE3.md` now records all four phases: 3A capture classifier shadow mode, 3B dedup residue judge, 3C prose rule judge and 3D curator, with config keys, schemas, shadow logs, eval rules and gates.
- Next: start Stage 3 with phase 3A.

## 2026-12-26 (Stage 2 Mistral foundation)

- Branch `feat/memory-stage2`, implementation commit `48c97c6`: both twins gain the
  Stage 2 Mistral client foundation. Config keys cover model ids, EU endpoint
  `https://api.eu.mistral.ai/v1` default, timeout, max tokens, retries, daily 30 EUR budget,
  prices and optional `mistral_api_key`; key resolution checks `MISTRAL_API_KEY` then config
  only. New `lib/mistral.py` and `lib/mistral.ts` use stdlib/fetch, strict local JSON Schema,
  retries on timeout/network/408/429/5xx, content-hash cache under `cache/mistral/` (0700/0600,
  atomic replace), daily budget cap, fail-open logging, and secret-free `model_call` rows in
  `measures.jsonl`. Recorded fixtures are under `plugins/fixtures/mistty-memory/mistral/`; both
  twins have no-network unit tests and an opt-in live smoke test skipped unless
  `MISTTY_MEMORY_LIVE_MISTRAL=1` and `MISTRAL_API_KEY` are set. No hook calls a model yet.
- Docs updated in both twin READMEs, `EXAMPLES.md`, `PORT.md` and `plugins/pages/mistty-memory.md`.
- Headless Mistty workers on `mistral-5-flash --thinking max` created the fixtures and initial
  twin slices. The orchestrator finished W2's checks after its turn limit, fixed both fixture
  runners to skip the recorded `mistral/` area, aligned JS `minLength`/`maxLength` to code points,
  and fixed the TypeScript error and ESLint spacing errors.
- Verification on commit `48c97c6`: `python3 scripts/build.py` checked 30 plugins, no problems;
  Python memory suite 192 tests OK (1 opt-in live smoke skipped); all 15 Python plugin suites OK;
  Node memory suite 160 tests, 159 pass, 1 skipped; all Node plugin suites 597 tests, 596 pass,
  1 skipped; `npx tsc --noEmit` clean; `npm run lint` 0 errors (43 warnings, 13 new in
  `lib/mistral.ts` magic numbers). The live smoke test was not run (no key in the test env).

## 2026-12-26 (Stage 1 merge, wiring and live baseline)

- Merged Stage 1 branches `room/session-recall-zxwr` (ba192a4) and `room/capture-measures-6zfp`
  (a5e0cde) into `feat/memory-stage1` (merge commits 8e22550, 4004863); kept both fixture targets
  `session-start` and `capture`.
- Wired live measurement rows in both twins: `memory_recall` and `memory_session_start` call
  `record_recall`; `rule-check-call` and `rule-check-reply` call `record_rule_denial`; each call is
  fail-open and never changes the hook reply. Added shared fixtures for recall measures and rule
  denial measures, and updated parity tests to normalise the repo hash inside `measures.jsonl`.
- Updated both `hooks.toml` comments plus README, EXAMPLES, PORT and the plugin page. Code and docs
  commit: `1bdbbe8` on `feat/memory-stage1`.
- Verification (2026-12-26, Node v24.22.1, Python 3.11.2): `python3 scripts/build.py` checked 30
  plugins, no problems; Python memory suite 129 tests OK and every other plugin Python suite OK;
  Node plugin suites 571 tests OK; `npx tsc --noEmit` clean; `npm run lint` 0 errors (30 existing
  warnings). `npm ci` was needed after the machine move.
- Live disposable-`VIBE_HOME` run on both twins (same scenario): `session_start` injected 2 rules
  most seen first; `pre_agent` recall sent nothing again in the same session; capture auto-wrote
  1 new record; a checked rule denied a tool call; `measures.jsonl` had 1 recall row (2 records),
  1 capture row (`stored`/`new`), 1 rule denial row; `report --json` tallied store 3 current and
  those 3 measure events; `eval --json` on synthetic labels returned duplicate_rate 0.5, capture
  precision 1, capture recall 1, rule adherence 1.
- Baseline metrics recorded before any model call (source: ORL survey / memory-evals on the
  labelled set): capture recall 28.6%, capture precision 85.7%, duplicate rate 13.3%, French 0/6,
  synthetic rule adherence 50%. Stage 1 added no model calls, so the Stage 2 Mistral work starts
  from these baselines. Note: the plan lives in `plugins/memory/PLAN.md` because `docs/` is
  gitignored.

## 2026-12-26 (Stage 1 checker fixes)

- Independent checker (`cr_child_b85449b7355649c5201e2ad5`, shared sandbox, no edits) found
  docs drift and one Python eval crash on non-string candidate verdict/action values.
- Fixed all findings on `feat/memory-stage1` (`feba32e`): page flow/auto-write/session_start/layout
  updates, PORT sent-list row, JS twin README, Python README skill wording, both capture
  docstrings, and Python eval guards unhashable verdict/action (JS already used String()).
- Added Python and JS tests for non-string verdict/action eval; verification after fixes:
  build.py clean, Python memory 130 OK, Node plugin suites 572 OK, tsc clean, ESLint 0 errors.

## 2026-12-26

- Read Linear Agentic memory project via Linear MCP. Project marked Completed but MTY-1011 in progress,
  MTY-982 soak and MTY-983/985 phase C are open; soak never started.
- Decisions confirmed: align with Linear; capture auto-writes during soak; EU endpoint default;
  30 EUR/day model testing budget; Mistral-only classifier roster.
- Created `docs/memory/PLAN.md` and this log on branch `feat/memory-stage1`.
- Next: Stage 1 implementation (session_start recall, capture auto-write, measures/report/eval).

- Linear updated via Linear MCP: project P-MTY-23 set In Progress; comment on MTY-982 with plan paths and decisions; created MTY-1690 (Stage 1 hub-plugin port) in milestone B. Soak and measure, set In Progress, added graded gate comment; comment on MTY-983/985 with Stage 3 Mistral roster, EU default, 30 EUR/day cap and shadow-mode gates.
