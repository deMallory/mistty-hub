# mistty-memory eval protocol

Parent plan: [PLAN.md](PLAN.md). Stage gates: [STAGE1.md](STAGE1.md), [STAGE2.md](STAGE2.md), [STAGE3.md](STAGE3.md), [STAGE4.md](STAGE4.md).

## Label files

Label files are JSONL, one object per line. Blank and corrupt lines are skipped. Aliases are accepted as implemented in `lib/measures.py/.ts`.

- Capture labels: `{"id": "<candidate id>", "keep": true|false}` or `{"statement": "...", "keep": true|false}`. `keep` aliases: `capture`, `worthy`, `expected`, `positive`, `label`.
- Duplicate labels: `{"id": "...", "duplicate": true|false}`.
- Rule labels: `{"rule": "rule/repo/subject", "adhered": true|false}`. `adhered` aliases: `followed`, `complied`, `ok`, `pass`, `label`.
- Residue labels (3B): `{"pair_id": "hex16", "verdict": "same|different|contradicts|unsure"}` or `{"left": "...", "right": "...", "verdict": "..."}`. Matching uses `pair_id` first, else order-independent normalized redacted statements. A predicted `contradicts` against a confirmed non-`contradicts` verdict counts as a false supersede.
- Prose labels (3C): `{"rule_key": "rule/repo/subject", "turn_id": "t1", "violated": true|false, "how_to_apply": "..."}`. `rule_key` aliases: `rule`, `key`. Matching uses rule key and turn id against `shadow_prose` rows with status `ok`. `how_to_apply` is optional when not violated and records the expected fix when violated.
- Label provenance: Claude may propose labels. David validates them. Proposed and final labels are kept separately; only final labels count in a gate.

## Predicted positives and metrics

- Deterministic capture: candidate lines in `candidates.jsonl` with a verdict, matching a label by exact id or by normalized redacted statement.
- Shadow capture: candidate rows in `shadow.jsonl` with status `ok`, matching by shadow candidate id or normalized redacted statement.
- Precision = true positives / (true positives + false positives). Recall = true positives / (true positives + false negatives). Rates are rounded to four decimals as in `measures.py/.ts`.
- Duplicate rate = duplicate rows / labelled rows. Without duplicate labels, use the share of capture candidates whose verdict is resighting, contested or closed.
- Rule adherence = adhered rows / labelled rows.
- Residue judge agreement = matching shadow verdicts (event `shadow_dedup`, status `ok`) / confirmed residue labels. False supersedes are counted separately for 3B.
- Prose judge agreement = matching confirmed `violated` verdicts / confirmed prose labels. `false_blocks` count predicted `violated: true` where confirmed `violated: false`; `retries` count predicted `violated: true` (each would trigger one post-agent retry in active mode). Both are counted separately for 3C.
- `eval` output adds `shadow_capture_precision`, `shadow_capture_recall`, `dedup_judge_agreement` and `prose_judge_agreement`; counts live under `capture_shadow`, `dedup_judge` (`total`, `agreed`, `false_supersedes`) and `prose_judge` (`total`, `agreed`, `false_blocks`, `retries`).

## Gate rules

- Stage 1 baseline: capture recall 28.6%, precision 85.7%, duplicate rate 13.3%, French 0/6, synthetic rule adherence 50%.
- Stage 3A gate: shadow recall > 28.6% and precision >= 85% on David-confirmed labels, including French. Active capture writes need a separate gate row.
- Stage 3B gate: >= 90% agreement and zero false supersedes on David-confirmed residue pairs.
- Stage 3C gate: >= 90% prose judge agreement and bounded false blocks and retries on David-confirmed prose turns.
- Stage 3D gate: a shadow `curate` pass reviewed as a dry run confirms zero deletes, no unintended merge or expire, kept contests still visible for David, and bounded contested residue before `curator: "active"` is enabled.
- No unvalidated labels count. Every gate row records date, git SHA, label file counts, model names, prompt versions, cost and metrics. Curator gate rows also record the dry-run review, proposal counts, applied counts, unresolved contested count and reproducibility from the shadow log.

## Evidence and safety

- Shadow mode never changes store records. Active mode ships only after its gate row is recorded in `ACTIVITY_LOG.md` and Linear.
- Model calls are logged as `model_call` rows in `measures.jsonl`; prompt text, response text, schema and API keys never enter those rows. Curator passes also log one `curator` row with mode, status, model, prompt version, deterministic/model/applied counts, cost, latency and unresolved contested count, never statement text.
- Any label or eval that needs model calls uses the shared Mistral client with the 30 EUR/day cap, cache and fail-open behavior.
