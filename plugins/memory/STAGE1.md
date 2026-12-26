# Stage 1: measurement and live baseline

Status: done. Merged in PR #28, merge commit `5a4243b`.
Parent plan: [PLAN.md](PLAN.md). Eval rules: [EVAL_PROTOCOL.md](EVAL_PROTOCOL.md).

## Goal

Make the deterministic memory measurable and useful before any model call: measure capture, dedup, recall and rule enforcement; improve session-start recall; make capture write during the soak; keep a log for audit.

## Spec

1. `session_start` recall hook (`memory-session-start`, main sessions only): inject current repo plus global rules, ordered by `seen_count`, capped at 60 rules, 200 lines and 40,000 characters, fail-open. Share the per-session sent-hash file with `pre_agent` recall so a rule is not repeated.
2. Capture auto-write: every scored candidate runs through `Store.admit`, is logged with its verdict and action, and current records reach recall during the soak. CLI `accept` still works for legacy candidates. `capture_auto_write` defaults to true.
3. `measures.jsonl` under the memory root: append-only, mode 0600, locked. Events for capture, recall blocks and rule denials with date, repo hash, session id, counts and verdicts. No prompt text or secrets.
4. CLI `report` (human and `--json`) showing store counts, capture actions, recalls and rule denials. CLI `eval` computing duplicate rate, capture precision and recall, and rule adherence from label JSONL files.
5. Tests in both twins, shared fixture coverage, docs in README, EXAMPLES, PORT and the plugin page.

## Gate and evidence

- Both twins pass all tests; `build.py`, TypeScript and ESLint clean.
- Live disposable-`VIBE_HOME` run on both twins proves session-start injection, once-per-session recall, capture auto-write, rule denial and measures rows. `report` and `eval` return the expected tallies.
- Baseline recorded before Stage 2: capture recall 28.6%, precision 85.7%, duplicate rate 13.3%, French 0/6, synthetic rule adherence 50%.
- Artifacts: hooks `memory-session-start`, `memory-recall`, `memory-capture`, `rule-check-call`, `rule-check-reply`; `lib/measures.py/.ts`; `lib/config.py/.ts`; shared fixtures under `plugins/fixtures/mistty-memory/`; `ACTIVITY_LOG.md` entry dated 2026-12-26.
