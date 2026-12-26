# Stage 4: soak and release

Status: not started.
Parent plan: [PLAN.md](PLAN.md). Eval rules: [EVAL_PROTOCOL.md](EVAL_PROTOCOL.md).

## Goal

Run four weeks of normal sessions with the reviewed memory behavior, collect weekly evidence, and make a go/no-go decision at week four.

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

## Week-four decision

- Go: all enabled classifiers passed their gates, precision and recall meet or beat the Stage 1 baseline, no unresolved safety issue, and cost stays within budget. Release plugin version and refresh docs/page.
- No-go or adjust: record the reason, disable the failing phase, and keep the deterministic path running.
- Write a Decision comment in Linear with the metrics table and the chosen action.

## Release checklist

- Both twins versioned and docs updated: both READMEs, Python EXAMPLES, PORT, plugin page.
- `python3 scripts/build.py`, full Python and Node suites, `npx tsc --noEmit`, ESLint, parity and security checks.
- Plugin page refreshed with the final classifier config, costs and measured results.
