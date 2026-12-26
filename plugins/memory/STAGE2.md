# Stage 2: Mistral integration foundation

Status: done. Merged in PR #29, merge commit `449d836`. Implementation commit `48c97c6`.
Parent plan: [PLAN.md](PLAN.md). Eval rules: [EVAL_PROTOCOL.md](EVAL_PROTOCOL.md).

## Goal

Add a safe, twinned model-call foundation before any classifier calls a model. No network in unit tests, no secrets in state, strict failure behavior, and cost/latency evidence for every call.

## Spec

### Config

Extend `<memory root>/config.json`, with per-key fallback to defaults on invalid values.

| Key | Default | Meaning |
| --- | --- | --- |
| `capture_auto_write` | `true` | Stage 1 behavior |
| `mistral_base_url` | `https://api.eu.mistral.ai/v1` | EU endpoint plus optional override |
| `mistral_batch_base_url` | `https://api.mistral.ai/v1` | Batch API base (the EU endpoint has no `/batch/jobs` route; override if needed) |
| `mistral_model` | `mistral-5-nano` | Fallback model |
| `mistral_models` | `triage: mistral-5-nano`, `capture: ministral-8b-latest`, `dedup: ministral-8b-latest`, `prose: shieldstral-1-0-3b` | Task model map |
| `mistral_timeout_seconds` | `15.0` | HTTP timeout |
| `mistral_max_tokens` | `512` | Output token cap |
| `mistral_max_retries` | `2` | Retries after first attempt |
| `mistral_retry_backoff_seconds` | `0.5` | Exponential retry base |
| `mistral_daily_budget_eur` | `30.0` | Daily model-call sum cap |
| `mistral_api_key` | `""` | Config key fallback |
| `mistral_prices_eur` | per-model input/output map | Cost estimate per million tokens |

API key resolution: non-empty `MISTRAL_API_KEY` environment value first, then config `mistral_api_key` only. The client never logs or stores the key.

### Client

- `lib/mistral.py` uses Python standard library `urllib`; `lib/mistral.ts` uses Node `fetch`.
- Strict local JSON Schema subset validation: types, object properties/required/additionalProperties, arrays/items/bounds, enum exact JSON equality, string length in code points. Invalid schema shape returns false.
- Request hash: sha256 of sorted-key compact JSON of model, prompt version, messages and schema. Both twins produce the same hash.
- Cache: `<memory root>/cache/mistral/<hash>.json`, directory 0700, file 0600, atomic replace, shared by twins. Cache hits answer before key and budget checks and log zero tokens/cost/attempts.
- Request: POST `<base>/chat/completions`, no `temperature` field (reasoning models such as `mistral-5-nano` reject `temperature: 0`), `max_tokens` from config, `response_format: {"type":"json_object"}`, JSON messages.
- Reply parsing accepts string `message.content` or a reasoning content-block list, taking only `type: "text"` blocks and ignoring thinking blocks.
- Retries: timeout, network errors, HTTP 408, 429 and 5xx. No retry on other HTTP statuses, bad JSON, bad envelope or schema failure.
- Errors are fail-open: return `None` and log one row. Codes: `missing_key`, `budget_exceeded`, `timeout`, `network`, `http_<status>`, `bad_envelope`, `bad_json`, `schema`.
- Daily budget check sums `cost_eur` of `model_call` rows for the call date across all repos.
- `measures.jsonl` gains `model_call` rows with event, date, repo, session id, task, model, prompt version, status, latency ms, prompt tokens, completion tokens, cost EUR, cache hit, attempts and optional error. Never prompt text, schema, response text, key or auth header.

### Tests and fixtures

- Recorded reply fixtures under `plugins/fixtures/mistty-memory/mistral/` for success, bad JSON, schema invalid and empty envelope.
- Injected transport unit tests in both twins cover config, schema, request hash, cache mode, retries, budget, missing key, failure codes and secret absence.
- One opt-in live smoke test per twin, skipped unless `MISTTY_MEMORY_LIVE_MISTRAL=1` and `MISTRAL_API_KEY` are set.
- Docs updated in both READMEs, Python EXAMPLES, PORT, plugin page and activity log. No hook calls a model in Stage 2.

## Gate and evidence

- No network needed for unit tests.
- Failure, timeout and bad JSON tests pass; key/secrets absent from store and logs.
- Verification on `48c97c6`: `build.py` 30 plugins clean; all 15 Python plugin suites passed (memory 192 tests, 1 skipped); all Node plugin suites passed (597 tests, 596 pass, 1 skipped); `tsc --noEmit` clean; ESLint 0 errors (43 warnings, 13 new magic-number warnings in `lib/mistral.ts`).
- Live smoke test is present but was not run during Stage 2 verification (no key in the test env).
