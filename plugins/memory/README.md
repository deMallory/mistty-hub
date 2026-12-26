# mistty-memory project ledger

Status: active. Stage 1, Stage 2, Stage 3A, Stage 3B, Stage 3C and Stage 3D are implemented. Active classifier modes wait for confirmed-label gates; the curator active mode waits for its dry-run gate. Stage 4 soak started 2026-12-26; week-four go/no-go due 2027-01-23.
Linear project: Agentic memory, P-MTY-23 (`b93b73e2-5d76-4afd-bc8b-76c6a307ea3e`).
Linear issues: MTY-982 (soak), MTY-983 (judge tiers), MTY-985 (curator), MTY-1011 (live store), MTY-1024 (flaky test).

## Ledger documents

| Document | Holds |
| --- | --- |
| [PLAN.md](PLAN.md) | Goal, standing decisions, roadmap index, engineering pipeline and stage gate summary |
| [STAGE1.md](STAGE1.md) | Stage 1 spec, gate and completion evidence: measurement, session_start recall, auto-write |
| [STAGE2.md](STAGE2.md) | Stage 2 spec, gate and completion evidence: Mistral client foundation |
| [STAGE3.md](STAGE3.md) | Stage 3 spec and phases 3A capture, 3B dedup residue, 3C prose rules, 3D curator |
| [STAGE4.md](STAGE4.md) | Stage 4 spec: four-week soak, weekly evidence, release and week-four go/no-go |
| [EVAL_PROTOCOL.md](EVAL_PROTOCOL.md) | Label formats, proposed vs confirmed labels, metrics, shadow gates and evidence rules |
| [ACTIVITY_LOG.md](ACTIVITY_LOG.md) | Append-newest-first dated actions, commits, checks and measurements |

## Current state

- Stage 1 merged in PR #28 (`5a4243b`). Baseline recorded: capture recall 28.6%, precision 85.7%, duplicate rate 13.3%, French 0/6, synthetic rule adherence 50%.
- Stage 2 merged in PR #29 (`449d836`). Both twins have the Mistral client foundation; no hook calls a model by default.
- Stage 3A shipped capture classifier shadow mode (`capture_classifier: "shadow"`), Stage 3B shipped dedup residue judge shadow mode (`dedup_judge: "shadow"`), Stage 3C shipped prose rule judge shadow mode (`prose_judge: "shadow"`), all default off with shadow logs, eval metrics, fixtures and tests. Active modes stay off until their shadow gates pass on David-confirmed labels.
- Stage 3D shipped the curator (`curator: "off" | "shadow" | "active"`, default off, CLI `curate [--json]`): deterministic exact-duplicate merge and 90-day one-off expiry, a Batch API contested-pair digest at 50% cost, shadow proposals in `shadow.jsonl`, secret-free `curator` measures rows, and active apply (never deletes; supersede writes a successor snapshot). Active mode waits for the dry-run gate. Stage 4 soak started 2026-12-26 with all four classifiers in shadow mode on the live store; weekly evidence due 2027-01-02, 2027-01-09, 2027-01-16 and 2027-01-23.

## Plan location note

`docs/` is gitignored in this repo, so the memory ledger lives under `plugins/memory/`. Stage and phase specs belong in the documents above, not in chat only.
