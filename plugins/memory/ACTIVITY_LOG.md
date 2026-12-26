# mistty-memory activity log

Append newest first. One entry per meaningful action, with date, branch/commit when known,
proof and Linear reference.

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
