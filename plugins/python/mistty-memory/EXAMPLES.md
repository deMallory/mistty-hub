# mistty-memory, live

## Setup

Install from the hub root: `python3 scripts/install.py mistty-memory`, then start a new Vibe session in your project. Needs `python3` on the PATH. The store lives under `$VIBE_HOME/mistty-hub/memory/`, one folder per repo.

## The demo

Tell the session a rule, then ask about it in a new message. This ran live in a session of the demo project:

```text
> Remember that this project indents with tabs.
Stored: this project indents with tabs, record rule/repo/indent-with-tabs.
> What indentation does this project use?
Tabs, per your rule from the last session. The tab rule comes from your
instruction, not the code.
```

The model stored the record through the memory skill, and the recall hook fed it back as context on the next message. The CLI shows the same record from your own terminal, and `forget` closes it:

```text
$ mistty-memory.py --cwd <project> list
ac3a7e680bbf8b42  current    x1   rule/repo/indent-with-tabs
    This project indents with tabs; use tab characters for indentation, not spaces.
$ mistty-memory.py --cwd <project> forget rule/repo/indent-with-tabs
forgotten: rule/repo/indent-with-tabs ac3a7e680bbf8b42
```

## Measurement after a session

With the Stage 1 soak defaults, capture auto-writes and the hooks log decisions under `$VIBE_HOME/mistty-hub/memory/measures.jsonl`. A recall and a rule denial look like this:

```text
$ mistty-memory.py --cwd <project> report
recalls: events 2, records 3
rule denials: events 1, count 1
```

`report --json` gives the same numbers for scripts. With labelled JSONL files, `eval` computes capture precision and recall, duplicate rate and rule adherence; label formats are documented at the top of `lib/measures.py`. The capture hook defaults to `capture_auto_write: true`; set `{"capture_auto_write": false}` in `$VIBE_HOME/mistty-hub/memory/config.json` to go back to candidates waiting for `accept`.

## Mistral client foundation

Stage 2 adds `lib/mistral.py` and `lib/mistral.ts`; no hook calls a model until a classifier is enabled. The client defaults to the EU chat endpoint `https://api.eu.mistral.ai/v1` (with `mistral_batch_base_url` defaulting to `https://api.mistral.ai/v1` for Batch API jobs, since the EU endpoint has no batch job route), reads the key from `MISTRAL_API_KEY` or `config.json` (`mistral_api_key`), enforces a 30 EUR daily budget, retries timeouts/408/429/5xx, validates strict JSON Schema, and caches validated replies under `$VIBE_HOME/mistty-hub/memory/cache/mistral/`. Each call appends one secret-free `model_call` row to `measures.jsonl` with model, prompt version, latency, tokens, cost, status, cache hit and attempts. Override any default in `config.json`, for example `{"mistral_base_url": "https://api.eu.mistral.ai/v1", "mistral_timeout_seconds": 15, "mistral_daily_budget_eur": 30}`. The default unit tests use recorded fixtures under `plugins/fixtures/mistty-memory/mistral/` and no network; run the opt-in live smoke test with keys set:

From the hub root:
```sh
MISTTY_MEMORY_LIVE_MISTRAL=1 MISTRAL_API_KEY=... python3 -m unittest discover -s plugins/python/mistty-memory/tests -p test_mistral.py
MISTTY_MEMORY_LIVE_MISTRAL=1 MISTRAL_API_KEY=... node --test plugins/javascript/mistty-memory/tests/mistral.test.ts
```

## Capture classifier shadow mode (Stage 3A)

Stage 3A adds `capture_classifier` to `config.json`. It defaults to `"off"`. Set it to `"shadow"` to run the cheap triage gate (`mistral_models.triage`, default Mistral 5 Nano) and, when the gate says yes, typed extraction (`mistral_models.capture`, default Ministral 3 8B) after the deterministic capture pass:

```json
{"capture_classifier": "shadow"}
```

Shadow mode never changes the store. Each main-session turn appends one entry to `$VIBE_HOME/mistty-hub/memory/<repo-hash>/shadow.jsonl` with status `ok`, `gate_false` or `error`, the model names and up to five redacted typed candidates. The prompt is redacted and capped at 4000 code points before sending; a gate failure skips extraction; an extraction failure logs `status: "error"` and leaves the deterministic result alone. Each model call logs a secret-free `model_call` row, and `MISTRAL_API_KEY` or `mistral_api_key` in `config.json` is required unless the answer is cached. In shadow mode `memory-capture` and `rule-check-reply` use 360 second hook timeouts to cover the Stage 3A capture calls, up to five Stage 3B dedup judge calls and up to three Stage 3C prose rule judgements.

`eval --capture-labels FILE` scores deterministic capture and shadow capture against the same labels. The JSON output adds `shadow_capture_precision`, `shadow_capture_recall` and `capture_shadow` counts; the human output adds two shadow lines:

```text
shadow capture precision: 1.0000 (tp 1, fp 0)
shadow capture recall: 0.3333 (tp 1, fn 2)
```

Shadow predictions are compared by candidate id or normalized redacted statement. The shadow gate for active capture writes is in `plugins/memory/STAGE3.md`.

## Dedup residue judge shadow mode (Stage 3B)

Stage 3B adds `dedup_judge` to `config.json`. It defaults to `"off"`. Set it to `"shadow"` to send unresolved contested pairs to `mistral_models.dedup` (default Ministral 3 8B) and log the verdict to `shadow.jsonl`:

```json
{"dedup_judge": "shadow"}
```

The judge looks at current-turn candidates whose deterministic verdict is `contested`, then existing contested pairs in the repo and global stores. Candidate pairs come first. Each pair is sent once per turn, at most five pairs per turn, and a pair already logged with status `ok` is skipped. Both statements are redacted and capped at 4000 code points; the prompt treats them as untrusted data. The strict reply schema is `{"verdict": "same|different|contradicts|unsure", "reason": "..."}`; the reason is redacted and capped at 300 characters.

Shadow mode never changes the store. Each row in `shadow.jsonl` has event `shadow_dedup`, `pair_id`, source, hashes, redacted statements, deterministic jaccard, status, verdict, reason and model. An error row has `verdict: null` and retries on a later turn.

`eval --dedup-labels FILE` scores shadow verdicts against confirmed residue labels. A label row has `verdict` from `same`, `different`, `contradicts` or `unsure`, plus either `pair_id` or `left` and `right` statements:

```text
{"pair_id": "998cd14ce719ad01", "verdict": "contradicts"}
{"left": "Run only targeted tests.", "right": "Always run the whole suite.", "verdict": "same"}
```

The JSON output adds `dedup_judge_agreement` and `dedup_judge` counts (`total`, `agreed`, `false_supersedes`); the human output adds:

```text
dedup judge agreement: 0.7500 (agreed 3/4)
dedup judge false supersedes: 0
```

The shadow gate and active rule are in `plugins/memory/STAGE3.md`.

## Prose rule judge shadow mode (Stage 3C)

Stage 3C adds `prose_judge` to `config.json`. It defaults to `"off"`. Set it to `"shadow"` to judge unchecked prose rules against the final reply of a main session:

```json
{"prose_judge": "shadow"}
```

The reply hook runs deterministic checks first, then judges live `rule` records that have no `check`, repo rules first and then global rules. Up to three rules are judged per turn, one call per rule; existing `shadow_prose` rows for the same turn skip that rule and count toward the cap, so errors retry on a later turn. Subagent sessions are skipped.

The prompt wraps the rule statement and reply as redacted, 4000-code-point-bounded untrusted JSON `{"rule": "...", "reply": "..."}`. The first call uses `mistral_models.prose` (default Shieldstral 1.0 3B) and prompt `prose-judge-v1`. If that call fails or returns an invalid value, the judge falls back to `mistral_models.dedup` (default Ministral 3 8B) with prompt `prose-judge-v1-fallback`. The strict schema is `{"violated": true|false, "how_to_apply": "..."}` with `how_to_apply` capped at 300 characters; empty `how_to_apply` is allowed only when not violated.

Shadow mode never changes the store or the hook reply. Each row in `shadow.jsonl` has event `shadow_prose`, `turn_id`, `rule_key`, `rule_hash`, redacted `rule_statement`, `status`, `violated`, `how_to_apply`, `model`, `prompt_version` and `fallback`. An error row has `violated: null` and `how_to_apply: ""`.

`eval --prose-labels FILE` scores shadow verdicts against confirmed prose labels:

```text
{"rule_key": "rule/repo/short-answers", "turn_id": "t1", "violated": true, "how_to_apply": "Answer in short sentences."}
{"rule": "rule/repo/no-emdash", "turn_id": "t1", "violated": false}
```

The JSON output adds `prose_judge_agreement` and `prose_judge` counts (`total`, `agreed`, `false_blocks`, `retries`); the human output adds:

```text
prose judge agreement: 0.7500 (agreed 3/4)
prose judge false blocks: 0
prose judge retries: 1
```

The shadow gate is in `plugins/memory/STAGE3.md`.

## Curator (Stage 3D)

Stage 3D adds `curator` to `config.json`. It defaults to `"off"` and does not run on every turn. Run one pass explicitly with `curate` or schedule it as a separate worker:

```bash
python3 bin/mistty-memory.py curate --json
```

Set `curator` to `"shadow"` to log proposals only, or `"active"` to apply them after the dry-run gate:

```json
{"curator": "shadow"}
```

A pass first finds exact duplicate current records in each scope and stale one-off current records unseen for 90 days. Canonical duplicates keep the higher `seen_count` (checked rules, older `valid_from`, key and hash break ties). It then sends up to 20 unresolved contested pairs to `mistral_models.curator` (default Ministral 3 8B) through the Batch API at 50% price, with task `curator` and prompt `curator-v1`. Pair statements are redacted and bounded to 1000 code points; the strict reply schema allows `merge`, `supersede`, `expire` or `keep` with a redacted reason up to 300 characters and an optional successor statement up to 500. `keep` leaves the contest for David.

Shadow mode never changes the store. It appends one `shadow_curator` entry with the deterministic and model proposals to `shadow.jsonl` and one `curator` row to `measures.jsonl` with mode, status, model, prompt version, deterministic/model/applied counts, cost, latency and unresolved contested count. Active mode applies deterministic merges, deterministic expires, then model proposals; `supersede` writes a successor snapshot with origin `curator` and closes both old records with `superseded_by`, never deleting a line. Output is human text or `--json` with the same counts and proposals.

The curator's batch client uses `mistral_batch_base_url` (default `https://api.mistral.ai/v1`) with `POST /files`, `POST /batch/jobs` (including top-level `model`), poll `GET /batch/jobs/<id>` every 5 s up to 360 times, and `GET /files/<output_file>/content`, with the same cache, budget, strict schema and fail-open rows as chat calls. The two recorded fixtures are `plugins/fixtures/mistty-memory/mistral/curator-merge.json` and `curator-supersede.json`. The dry-run gate is in `plugins/memory/STAGE3.md`.

## Why it works this way

Records live per repo in an append-only JSONL log, and before each main-session turn the recall hook ranks them against your message with BM25 and hands the best few to the model, once per session. Capture scores prompts in the pre_agent hook and, during the soak, admits new candidates automatically while logging every decision to measures; the memory skill still uses the same CLI, so you can audit, list and forget every record yourself. A near-duplicate bumps a count instead of adding a record, and a forgotten record never comes back.
