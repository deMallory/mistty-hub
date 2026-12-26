# mistty-memory development plan

Status: active, started 2026-12-26.
Linear: Agentic memory project, P-MTY-23 (`b93b73e2-5d76-4afd-bc8b-76c6a307ea3e`).
Ledger index: [README.md](README.md).
Activity log: [ACTIVITY_LOG.md](ACTIVITY_LOG.md).
Eval protocol: [EVAL_PROTOCOL.md](EVAL_PROTOCOL.md).

## Goal

Continue the mistty-memory hub plugin from the survey (`Research/mistty/agent-memory-survey.md`) and the Linear project: keep a typed, keyed, per-repo memory with a deterministic write gate and enforcer, measure it in a four-week soak, then add Mistral-only small classifiers for capture, dedup residue, prose-rule judging and curation. Never let a model delete a record.

## Standing decisions

- Work aligns with Linear project P-MTY-23 and issues MTY-982/983/985/1011/1024.
- Capture auto-writes during the soak (`capture_auto_write` default on; candidate log still records every scored line and action).
- EU Mistral inference endpoint `https://api.eu.mistral.ai/v1` is the default for all model calls.
- Model testing budget: 30 EUR per day.
- Mistral models only for all model calls. No OpenAI, Anthropic or other providers.
- Model roster: Mistral 5 Nano or Ministral 3 3B for cheap triage; Ministral 3 8B for typed capture and dedup residue; Shieldstral 1.0 3B first for prose rules, Ministral 3 8B JSON fallback; Batch API (50% cheaper) for offline evals and curation. No fine-tuning first.
- Python hooks stay Python 3.12 standard library only. JavaScript twin uses Node >= 24.1.0 with builtins only and existing layering.
- One feature means both twins, tests, fixtures, docs/page/PORT update, and one branch/PR.
- Every classifier runs in shadow mode first. It writes nothing to the store and is enabled for active behavior only after its shadow eval beats the deterministic baseline on David-confirmed labels.
- Safety rules: a model never deletes a record; supersede never deletes; contested pairs go to David; unvalidated labels do not count in gates; model text is untrusted data; hooks fail open; secrets never enter the store, logs or cache names.

## Roadmap

| Stage | Document | Status | Gate |
| --- | --- | --- | --- |
| 1. Measurement and live baseline | [STAGE1.md](STAGE1.md) | Done, PR #28 (`5a4243b`) | Both twins green, live disposable-store proof, baseline recorded before any model call |
| 2. Mistral integration foundation | [STAGE2.md](STAGE2.md) | Done, PR #29 (`449d836`) | No-network unit tests, failure/timeout/bad-JSON tests, secrets absent from store and logs |
| 3. Classifiers in shadow mode | [STAGE3.md](STAGE3.md) | In progress: 3A, 3B, 3C shadow modes and 3D curator shipped, default off | Each phase beats its shadow gate before active use |
| 4. Soak and release | [STAGE4.md](STAGE4.md) | In progress, started 2026-12-26; week-four due 2027-01-23 | Four weeks of weekly evidence and a week-four go/no-go Decision in Linear |

## Stage 3 phases

- 3A: Capture classifier in shadow mode. Gate model plus typed extraction model. Logs predictions only; deterministic capture stays unchanged.
- 3B: Dedup residue judge in shadow mode on Jaccard 0.7-0.9 and contested pairs. Output `same | different | contradicts | unsure`.
- 3C: Prose rule judge in shadow mode. Shieldstral first, Ministral 3 8B JSON fallback. Returns `how_to_apply` on violation.
- 3D: Curator. Deterministic merge and expire plus contested digest with Batch API. Shadow logs proposals only; active applies merges, successors and expires after the dry-run gate. Never deletes.

Phase details, config keys, schemas, prompts and acceptance rules live in [STAGE3.md](STAGE3.md).

## Engineering pipeline

- Branch per unit. Commit convention `type(domain): subject` from `AGENTS.md`.
- Required checks: `python3 scripts/build.py`, full Python and Node suites, `npx tsc --noEmit`, ESLint, twin parity and security tests.
- Eval discipline: append dated rows with git SHA; labels keep proposed vs final; no unvalidated label counts in a gate. See [EVAL_PROTOCOL.md](EVAL_PROTOCOL.md).
- Model safety: untrusted text is data only, strict schema, bounded prompts, redaction before send, no secrets in store/logs/cache names, max calls per turn, timeout, daily budget cap, fail-open.
- Linear: one issue/comment per stage and decision; update status as work lands.
- Ledger: update the stage document and `ACTIVITY_LOG.md` when a phase lands. Keep this index and the table current.
