# Stage 4: soak and release

Status: in progress, started 2026-12-26. Week-one check due 2027-01-02; week-four go/no-go due 2027-01-23.
Parent plan: [PLAN.md](PLAN.md). Eval rules: [EVAL_PROTOCOL.md](EVAL_PROTOCOL.md).

## Goal

Run four weeks of normal sessions with the reviewed memory behavior, collect weekly evidence, and make a go/no-go decision at week four.

## Started configuration (2026-12-26)

- Base commit: `48e0b20` (main after PR #35 live Mistral fixes). Plugin installed on David's Mac from that tree into `~/.vibe/plugins/mistty-memory`; a new Vibe session picks up the hooks.
- Live config: `~/.vibe/mistty-hub/memory/config.json` (mode 0600, key stored there, never logged): `capture_auto_write: true`, `capture_classifier: "shadow"`, `dedup_judge: "shadow"`, `prose_judge: "shadow"`, `curator: "shadow"`, `mistral_batch_base_url: "https://api.mistral.ai/v1"`, `mistral_models.prose: "ministral-8b-latest"`.
- Model roster in use: `triage: mistral-5-nano`, `capture: ministral-8b-latest`, `dedup: ministral-8b-latest`, `curator: ministral-8b-latest`, `prose: ministral-8b-latest` (live override because the EU API model list has no `shieldstral-1-0-3b`; the code default keeps Shieldstral first and falls back to Ministral 3 8B).
- Live store before start: 15 repo folders, 14 with legacy `candidates.jsonl` (about 1100 lines), 2 stores with records (`ff557f5974247c2b` 4 records, `global` 4 records); no `measures.jsonl` or `shadow.jsonl` yet.
- Live smoke on 2026-12-26: `mistral-5-nano` and `ministral-8b-latest` chat calls returned valid schema JSON; a real Batch API job uploaded and queued on the global host (still `QUEUED` after 15 minutes when checked; batch polling waits up to 30 minutes).
- Rollback: set any classifier key back to `"off"` in `config.json`; store and measures stay intact. `curator` also accepts `"active"` only after its dry-run gate.

## Spec

- Run with capture auto-write enabled and the gated classifier configuration recorded in the activity log. Shadow logs collect where active modes are not yet gated.
- Weekly evidence rows in `ACTIVITY_LOG.md` and Linear:
  - capture precision and recall on David-confirmed labels, including French;
  - duplicate rate and contested pair count;
  - rule adherence and rule-denial counts;
  - shadow gate agreement per phase;
  - model calls, model names, prompt versions, latency, tokens and cost against the 30 EUR/day cap;
  - store counts by status and any forgotten, superseded or contested records.
- No unvalidated label counts in a gate. Every eval row includes date, git SHA and label counts.
- Safety check each week: no model deletion, no secret in store/logs, no hook failure blocking a turn.
- Rollback path: disable a classifier with its config key (`off`), keep the store and measures intact.

## Weekly log

| Week | Due | Evidence row | Decision |
| --- | --- | --- | --- |
| Start | 2026-12-26 | Config and store snapshot recorded above; all shadow modes on; live chat smoke clean; batch job queued | Run |
| 1 | 2027-01-02 | Pending | Pending |
| 2 | 2027-01-09 | Pending | Pending |
| 3 | 2027-01-16 | Pending | Pending |
| 4 | 2027-01-23 | Pending | Pending |

## Week-four decision

- Go: all enabled classifiers passed their gates, precision and recall meet or beat the Stage 1 baseline, no unresolved safety issue, and cost stays within budget. Release plugin version and refresh docs/page.
- No-go or adjust: record the reason, disable the failing phase, and keep the deterministic path running.
- Write a Decision comment in Linear with the metrics table and the chosen action.

## Release checklist

- Both twins versioned and docs updated: both READMEs, Python EXAMPLES, PORT, plugin page.
- `python3 scripts/build.py`, full Python and Node suites, `npx tsc --noEmit`, ESLint, parity and security checks.
- Plugin page refreshed with the final classifier config, costs and measured results.
