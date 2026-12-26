# mistty-memory development plan

Status: active, started 2026-12-26.
Linear: Agentic memory project, P-MTY-23 (b93b73e2-5d76-4afd-bc8b-76c6a307ea3e).
Companion log: [ACTIVITY_LOG.md](ACTIVITY_LOG.md).

## Goal

Continue the mistty-memory hub plugin from the survey (Research/mistty/agent-memory-survey.md)
and the Linear project: keep a typed, keyed, per-repo memory with a deterministic write gate and
enforcer, measure it in a four-week soak, then add Mistral-only small classifiers for capture,
dedup residue, prose-rule judging and curation. Never let a model delete a record.

## Decisions (2026-12-26)

- Work is aligned with Linear project P-MTY-23 and its issues MTY-982/983/985/1011/1024.
- Capture auto-writes during the soak (`capture_auto_write` default on; candidate log still records
  every scored line and action for measurement).
- EU Mistral inference endpoint is the default when model calls are added.
- Model testing budget: 30 EUR per day.
- Mistral models only for all model calls. No OpenAI, Anthropic or other providers.
- Model roster: Mistral 5 Nano or Ministral 3 3B for cheap triage; Ministral 3 8B for typed
  capture and dedup residue; Shieldstral 1.0 3B first for prose rules, Ministral 3 8B JSON fallback;
  Batch API (50% cheaper) for offline evals and curation. No fine-tuning first (Classifier Factory
  and fine-tuning docs are deprecated).
- Python hooks stay Python 3.12 stdlib only; JS twin uses Node >= 24.1.0 and existing layering.
- One feature = Python and JS twins, tests, fixtures, docs/page/PORT update, one branch/PR.

## Stages and gates

### Stage 1: Phase B measurement and live baseline (current, no model calls)

Deliverables:
1. `session_start` recall hook (`memory-session-start`, main only): current repo + global rules,
   ordered by `seen_count`, capped at 60 rules / 200 lines / 40,000 characters, fail-open.
   It shares the per-session sent-hash file with pre_agent recall so a rule is not repeated.
2. Capture auto-write: every scored candidate runs through `Store.admit`, is logged with its
   verdict/action, and current records reach recall during soak. CLI `accept` still works for
   legacy candidates.
3. `measures.jsonl` under the memory root: append-only, 0600, locked. Events for capture, recall
   blocks and rule denials, with date, repo hash, session id, counts and verdicts. No prompt text
   or secrets.
4. CLI `report` (human and `--json`) showing store counts, capture actions, recalls and rule denials;
   CLI `eval` computing duplicate rate, capture precision/recall and rule adherence from label
   JSONL files with documented formats, printing numbers and `--json`.
5. Tests in both twins, fixture coverage, docs (README/PORT/page) and soak run instructions.

Gate S1:
- Both twins pass all tests; build.py, tsc, ESLint clean.
- Live store test on a disposable VIBE_HOME proves session_start + pre_agent once-per-session,
  capture auto-write, measures rows, report and eval numbers.
- Baseline metrics recorded in ACTIVITY_LOG before Stage 2 starts. No model call may merge before
  this gate passes.

### Stage 2: Mistral integration foundation

- Config under the memory root: model ids, EU base URL (`https://api.mistral.ai` + EU regional
  setting), timeout, daily budget; API key from env `MISTRAL_API_KEY` or secret config only.
- Stdlib HTTP client (Python urllib, JS fetch), strict JSON-schema parse, retries, cache by content
  hash, fail-open, per-call logging in measures.jsonl (model, prompt version, latency, tokens, cost).
- Recorded fixtures for CI; opt-in live smoke test.
- Gate: no network needed for unit tests; failure/timeout/bad-JSON tests pass; key/secrets absent
  from store and logs.

### Stage 3: Classifiers, each in shadow mode first

1. Capture classifier: Mistral 5 Nano / Ministral 3 3B gate, Ministral 3 8B typed extraction
   (`type`, `scope`, `subject`, statement, why/how). Target recall well above 28.6% baseline at
   precision >= 85% on David-confirmed labels, French included.
2. Dedup residue judge: Ministral 3 8B on Jaccard 0.7-0.9 and contested pairs. Output
   `same | different | contradicts | unsure`. Contradicts supersedes; unsure stays contested.
   Gate: >= 90% agreement, zero false supersedes.
3. Prose rule judge: Shieldstral 1.0 3B first, Ministral 3 8B fallback. Turn-end cap, returns
   `how_to_apply` on violation. Gate: >= 90% agreement, bounded false blocks and retries.
4. Curator: deterministic merge/expire plus Mistral contested digest, Batch API; never deletes.

Each classifier is enabled only after its shadow eval beats the deterministic baseline on
David-confirmed labels; Claude proposes labels, David validates.

### Stage 4: Soak and release

- Four weeks of normal sessions with capture auto-write, weekly eval rows, residue log and
  cost/latency log. Week-four go/no-go Decision comment in Linear.
- Release plugin version, refresh docs and page.

## Engineering pipeline

- Branch per unit; commit convention `type(domain): subject` from AGENTS.md.
- Required checks: `python3 scripts/build.py`, full Python and Node suites, `npx tsc --noEmit`,
  ESLint, twin parity and security tests.
- Eval discipline: append dated rows with git SHA; labels keep proposed vs final; no unvalidated
  label counts in a gate.
- Model safety: untrusted text is data only, strict schema, bounded prompts, redaction before send,
  no secrets in store/logs, max calls per turn, timeout, weekly/daily budget cap, fail-open.
- Linear: one issue/comment per stage and decision; update status as work lands.

## Stage 1 file ownership (for parallel work)

- Session-start agent: `hooks/memory_session_start.py`, JS `hooks/memory-session-start.ts`,
  `lib/session_recall.py` / JS `lib/session-recall.ts`, `memory_recall.py/.ts` refactor only for
  shared sent helpers, `hooks.toml` both twins, tests/fixtures. Must not edit capture/store/CLI.
- Capture + measures agent: `lib/capture.py/.ts`, `lib/memory_store.py/.ts` only if needed for
  admit, new `lib/measures.py/.ts`, `hooks/memory_capture.py/.ts`, `bin/mistty-memory.py/.ts`,
  new `lib/config.py/.ts`, tests. Must not edit session-start files or hooks.toml.
- Lead: plan, activity log, docs/README/PORT/page after merge, Linear updates, verification.
