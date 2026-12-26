# mistty-memory: port from 2.x

| 2.x part | 3.1.4 | Kept or lost |
| --- | --- | --- |
| Record: `type/scope/subject` key, statement, why, how to apply, status, hashes, count | JSON line in `lib/memory_store.py` | Kept, without pydantic |
| Append-only JSONL per repo hash; worktrees share the main checkout's | CLI and hook | Kept; global records get their own folder |
| Dedup tiers 1 and 2: same key, same normalised words | `add` | Kept |
| Dedup tier 3: word Jaccard, 0.9 same, 0.7 contested, negation and number flips | `add` | Kept; exact over every live record, MinHash shortlist dropped |
| Contested records held for the user | `add`, `list` | Kept; never recalled |
| `memory_forget.py`: close with no successor, refuse it again | `forget` | Kept |
| Session-start recall of `rule` records, most seen first | `session_start`, main only | Kept: current repo plus global rules, 60 rules / 200 lines / 40,000 chars, shared sent hashes with `pre_agent` |
| Per-message recall of matching records | `pre_agent`, main only | Kept changed: every type, BM25, 8 records, 6000 chars |
| `recalled.jsonl`: no second copy on resume | per-session sent list shared by `session_start` and `pre_agent` | Kept per session id; covered by twin parity tests |
| Post-turn capture scorer and `candidates.jsonl` | pre_agent hook, `candidates`, `accept` | Changed: candidates auto-write through `Store.admit` by default (`config.json` `capture_auto_write`), still logged to candidates.jsonl; `accept` remains for off mode |
| Checked records: reply regex, command pattern, path glob | `check` on a rule, `add --check-reply|--check-tool|--check-path`, rule-check-call and rule-check-reply hooks | Kept: a match denies the call or sends the reply back; a subagent reply is allowed at once |

Both twins enforce the same checks. A regex construct that means different things in Python and JavaScript, such as `\A`, a named group or an inline flag, is refused at add time. Two differences remain: `\d`, `\s`, `\w` and `\b` match Unicode in Python and ASCII only in JavaScript, and a tool input float like `1000.0` reads as `1000` in JavaScript.

The one-shot MEMORY.md import is kept as `import`, for any markdown index.

Stage 1 restored measurement: `measures.jsonl` at the memory root (append-only, mode 0600, locked, secret-free) records capture, recall and rule-denial events. `report [--json]` summarizes the store and measures, and `eval` scores capture precision/recall, duplicate rate and rule adherence against label files. The capture hook writes `capture` rows, recall and session-start hooks write `recall` rows, and both rule-check hooks write `rule_denial` rows.

Stage 2 adds the Mistral client foundation in both twins (`lib/mistral.py`, `lib/mistral.ts`): shared config keys under `config.json` (EU chat endpoint `https://api.eu.mistral.ai/v1` default, Batch host `https://api.mistral.ai/v1` default, model ids, timeout, retries, 30 EUR daily budget, prices), `MISTRAL_API_KEY` or config key only, strict JSON-schema validation, content-hash cache under `cache/mistral/`, atomic 0600 cache writes, fail-open logging, and secret-free `model_call` rows in `measures.jsonl`. Recorded reply fixtures live in `plugins/fixtures/mistty-memory/mistral/`; unit tests inject the transport and use no network, and each twin has an opt-in live smoke test. No hook calls a model by default; Stage 3 classifiers use this foundation.

Stage 3A adds the capture classifier shadow pass (`lib/capture_classifier.py`, `lib/capture-classifier.ts`, `lib/shadow.py`, `lib/shadow.ts`). With `capture_classifier: "shadow"` in `config.json`, the capture hook runs a triage gate then typed extraction after deterministic capture and logs predictions to `shadow.jsonl` without changing the store. Prompts are redacted and bounded to 4000 code points; outputs are strict-schema checked, redacted again and capped at five unique candidates. `eval --capture-labels` adds shadow capture precision and recall. Default is `off`; active capture writes wait for the confirmed-label gate.

Stage 3B adds the dedup residue judge shadow pass (`lib/dedup_judge.py`, `lib/dedup-judge.ts`). With `dedup_judge: "shadow"` in `config.json`, current-turn contested candidates and existing repo/global contested pairs are judged up to five pairs per turn and logged to `shadow.jsonl` without changing the store. Verdicts are `same`, `different`, `contradicts` or `unsure`; reasons and statements are redacted and bounded; already-ok pairs are skipped. `eval --dedup-labels` adds judge agreement and false supersede counts. Default is `off`; active supersede waits for the confirmed-label gate.

Stage 3C adds the prose rule judge shadow pass (`lib/prose_judge.py`, `lib/prose-judge.ts`). With `prose_judge: "shadow"` in `config.json`, the reply hook judges up to three live unchecked rules per main-session turn against the final reply using `mistral_models.prose` (Shieldstral 1.0 3B) with a `mistral_models.dedup` (Ministral 3 8B) JSON fallback, logging verdicts to `shadow.jsonl` without changing the store or the reply. Statements and replies are redacted and bounded; reasons are redacted and bounded; same-turn rules are skipped and errors retry on a later turn. `eval --prose-labels` adds agreement, false block and retry counts. Default is `off`; active enforcement waits for the confirmed-label gate.

Stage 3D adds the curator (`lib/curator.py`, `lib/curator.ts`) and Batch API support in `lib/mistral.py/.ts`. Explicit CLI `curate [--json]` or a scheduled worker runs a deterministic exact-duplicate merge and 90-day one-off expiry pass over repo and global stores, plus a Mistral Batch API contested-pair digest (up to 20 pairs, 50% price, task `curator`, prompt `curator-v1`, strict merge/supersede/expire/keep proposals). `curator` is `off` by default; `shadow` logs proposals to `shadow.jsonl` and a `curator` measure row only; `active` applies them, never deletes, and makes supersede write a successor snapshot while keeping history. The dry-run gate and active rules live in `plugins/memory/STAGE3.md`.
