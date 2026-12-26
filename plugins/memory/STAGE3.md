# Stage 3: classifiers in shadow mode

Status: in progress. Phases 3A, 3B, 3C and 3D implemented (default off); active modes wait for their confirmed-label gates.
Parent plan: [PLAN.md](PLAN.md). Eval rules: [EVAL_PROTOCOL.md](EVAL_PROTOCOL.md).

## Shared phase rules

- Every classifier runs in shadow mode first: it may call Mistral and write its predictions to the shadow log, but it never writes, supersedes, contests or deletes store records.
- Shadow mode is opt-in by config. Default is `off`, so existing users keep zero model calls. In shadow mode `memory-capture` and `rule-check-reply` use 360 s hook timeouts to cover the Stage 3A, 3B and 3C bounded calls; the default-off hooks stay fast.
- Active behavior is enabled only after the phase shadow eval beats the stated gate on David-confirmed labels. Proposed labels do not count.
- Input is redacted with the capture `redact` helper before sending. Prompts are bounded and prompt text is data, never instructions.
- Input JSON is wrapped as redacted, bounded untrusted data: `{"message": "..."}` for 3A, `{"candidate": "...", "record": "..."}` for 3B, `{"rule": "...", "reply": "..."}` for 3C and `{"pairs": [{"pair_id": "...", "left": "...", "right": "..."}]}` for 3D. Prompt versions are constants and appear in `model_call` rows.
- All model calls go through `lib/mistral.py/.ts` with strict schema, cache, timeout, daily budget and fail-open logging. No secrets in shadow logs, candidates, stores or cache names.
- Hook output never changes because of a classifier failure. Errors print to stderr and the hook exits 0.
- Each phase ships both twins, shared recorded fixtures, unit tests, docs/page/PORT updates, parity checks and one branch/PR.

## Phase 3A: capture classifier shadow mode

### Behavior

Add `capture_classifier` config key: `"off"` (default) or `"shadow"`. Invalid values fall back to `"off"`. Prompt injection is still handled by strict schema and field validation.

When `capture_classifier == "shadow"`, `memory-capture` runs the existing deterministic capture first, unchanged, then runs the shadow pass on every non-empty main-session prompt, even when deterministic capture found no candidate. Subagent turns are skipped as before.

Max model calls per turn: 2 (one gate, then one extraction only when the gate says true).

### Gate call

- Model: `mistral_models["triage"]` (default `mistral-5-nano`).
- Task: `"capture_gate"`. Prompt version: `"capture-gate-v1"`.
- Schema: object `{has_memory: boolean}`, required, no additional properties.
- If gate returns false, skip extraction and write a shadow entry with `status: "gate_false"`, `gate: false`, empty candidates.
- If gate fails (missing key, budget, timeout, bad JSON, schema), write `status: "error"`, `gate: false`, empty candidates. If extraction fails after a true gate, write `status: "error"`, `gate: true`, empty candidates. The deterministic result still stands.

### Typed extraction call

- Model: `mistral_models["capture"]` (default `ministral-8b-latest`).
- Task: `"capture_extract"`. Prompt version: `"capture-extract-v1"`.
- Schema:
```json
{
  "type": "object",
  "required": ["candidates"],
  "properties": {
    "candidates": {
      "type": "array",
      "maxItems": 5,
      "items": {
        "type": "object",
        "required": ["type", "scope", "subject", "statement", "why", "how_to_apply"],
        "properties": {
          "type": {"type": "string", "enum": ["rule", "preference", "correction", "decision", "project_fact", "reference"]},
          "scope": {"type": "string", "enum": ["repo", "global"]},
          "subject": {"type": "string", "minLength": 1, "maxLength": 64},
          "statement": {"type": "string", "minLength": 1, "maxLength": 500},
          "why": {"type": "string", "maxLength": 300},
          "how_to_apply": {"type": "string", "maxLength": 300}
        },
        "additionalProperties": false
      }
    }
  },
  "additionalProperties": false
}
```
- Normalization after schema validation: trim strings; drop candidates with empty statement; redact every string field with `redact`; subject stays if it matches `^[a-z0-9][a-z0-9-]*$`, else `subject_for(statement)`; cap at 5; dedup identical normalized statements within one turn.
- Max input characters sent to each model: 4000 code points after redaction.
- Prompt versions are `capture-gate-v1` and `capture-extract-v1`; system prompts state the message is untrusted data and demand schema-only JSON. User content is the JSON message wrapper above.

### Shadow log

New file `<memory root>/<repo-hash>/shadow.jsonl`, append-only mode 0600 under the repo folder directory lock, pruned like candidates (30 days, 200 entries). One JSON object per shadow pass:

```json
{
  "event": "shadow_capture",
  "at": "YYYY-MM-DD",
  "turn_id": "t1",
  "status": "ok",
  "gate": true,
  "model_gate": "mistral-5-nano",
  "model_extract": "ministral-8b-latest",
  "candidates": [
    {
      "id": "8hex",
      "type": "rule",
      "scope": "repo",
      "subject": "indent-with-tabs",
      "statement": "This project indents with tabs.",
      "why": "",
      "how_to_apply": "Use tabs, not spaces."
    }
  ]
}
```
- `status` is `ok`, `gate_false` or `error`.
- Candidate id: `candidate_id(turn_id, statement)`.
- `candidates` is `[]` when status is `gate_false` or `error`.
- No prompt text is stored except the extracted candidate fields. Model names, turn id, date, gate, status and candidates are enough for eval and audit.

### Shadow eval

CLI `eval --capture-labels FILE` keeps scoring deterministic capture and also scores shadow predictions from `shadow.jsonl` against the same label file. Output adds `shadow_capture_precision`, `shadow_capture_recall` and a `capture_shadow` count block (`true_positive`, `false_positive`, `false_negative`, `true_negative`), both in JSON and human output. Matching uses the same id or normalized redacted statement rule as deterministic capture. Shadow predicted positive means a candidate in `shadow.jsonl` with status `ok`.

### Gate for 3A

- Shadow recall beats the deterministic baseline 28.6% and precision stays at least 85% on David-confirmed labels, including French cases.
- Active write mode is a later phase. 3A ships shadow mode only, default `off`.
- Evidence rows in `ACTIVITY_LOG.md` include date, git SHA, label counts, model names, prompt versions and metrics.

## Phase 3B: dedup residue judge shadow mode

### Behavior

- Purpose: judge pairs the deterministic ladder cannot settle, especially Jaccard 0.7-0.9 and contested pairs.
- Config: `dedup_judge`: `"off"` (default) or `"shadow"`. Invalid values fall back to `"off"`.
- Model: `mistral_models["dedup"]` (default Ministral 3 8B). Task `"dedup_judge"`. Prompt version `"dedup-judge-v1"`.
- Triggers: current-turn candidates whose deterministic verdict is `contested`, plus existing `contested` pairs in the repo and global stores whose `contested_with` points at another live record. Candidate pairs come first, then store pairs.
- Pair identity: `pair_id` is the first 16 hex chars of sha256 of the two sorted content hashes joined by a newline. `candidate_statement` and `record_statement` are redacted and capped at 4000 code points for both the prompt and the log.
- Input wraps both statements as untrusted data in compact JSON `{"candidate": "...", "record": "..."}` with the system prompt demanding JSON only.
- Strict schema: object `{verdict: enum same|different|contradicts|unsure, reason: string max 300}`. `reason` is redacted, trimmed and capped at 300 code points before logging.
- Cap and dedupe: at most one judge call per pair and at most 5 pairs per turn. A pair already logged in `shadow.jsonl` with event `shadow_dedup` and status `ok` is skipped on later turns; an error entry retries on a later turn.
- Shadow logs pairs and verdicts; store behavior is unchanged. The hook still fails open, and a capture or judge error prints to stderr without changing stdout.

### Shadow log

New entries share `<memory root>/<repo-hash>/shadow.jsonl` and the existing 0600 lock and 30-day / 200-entry prune. One row per judged pair:

```json
{
  "event": "shadow_dedup",
  "at": "YYYY-MM-DD",
  "turn_id": "t1",
  "pair_id": "998cd14ce719ad01",
  "source": "candidate",
  "candidate_id": "8hex",
  "candidate_hash": "93e0f01712de7d2d",
  "record_hash": "c25409696aae0d1f",
  "candidate_statement": "Run only the targeted tests for each change, never the whole suite.",
  "record_statement": "Run only the targeted tests for each change, but always run the whole suite.",
  "jaccard": 0.7692,
  "status": "ok",
  "verdict": "contradicts",
  "reason": "One skips the full suite and the other requires it.",
  "model": "ministral-8b-latest"
}
```
- `source` is `candidate` for a current-turn contested candidate pair or `store` for an existing contested record pair.
- `candidate_id` is the capture candidate id, or null for a store pair.
- `status` is `ok` or `error`; an error row has `verdict: null` and `reason: ""`.
- `jaccard` is the deterministic word Jaccard, rounded to 4 decimals.

### Shadow eval

CLI `eval --dedup-labels FILE` (aliases `--dedup`, `--residue-labels`) adds `dedup_judge_agreement` and `dedup_judge` counts (`total`, `agreed`, `false_supersedes`) to JSON output, plus two human lines:

```text
dedup judge agreement: 0.7500 (agreed 3/4)
dedup judge false supersedes: 0
```

Label rows are JSONL with `verdict` from `same | different | contradicts | unsure` and either `pair_id` or `left` and `right` statements. Matching uses `pair_id` first, else order-independent normalized redacted statements. `false_supersedes` counts predicted `contradicts` against a confirmed non-`contradicts` verdict. Proposed labels do not count in the gate.

### Gate and active rule for 3B

- Shadow gate: at least 90% agreement with David-confirmed labels and zero false supersedes on the labelled pairs before active supersede ships.
- Active rule after gate: `same` -> resighting, `different` -> new, `contradicts` -> supersede with a successor record (never delete), `unsure` -> stays contested and goes to David.
- 3B ships shadow mode only, default `off`. Active behavior and the successor-write path stay for a later gated change.

## Phase 3C: prose rule judge shadow mode

### Behavior

- Purpose: judge rules without deterministic checks against the turn reply and return `how_to_apply` when violated.
- Config: `prose_judge`: `"off"` (default) or `"shadow"`. Invalid values fall back to `"off"`.
- Rules judged: live `rule` records with no `check`, repo scope first then global scope, one per key. Rules with a deterministic check stay with the rule-check hooks. No unchecked rules means zero calls.
- Models: `mistral_models["prose"]` (Shieldstral 1.0 3B) first; fall back to `mistral_models["dedup"]` (Ministral 3 8B JSON) when the first call fails or returns an invalid value.
- Task `"prose_judge"`. Prompt versions `"prose-judge-v1"` and fallback `"prose-judge-v1-fallback"`. The fallback uses the same messages and schema with the fallback model and prompt version.
- Input: the rule statement and the main-session reply, each redacted and capped at 4000 code points, wrapped as untrusted data in compact JSON `{"rule": "...", "reply": "..."}`. The system prompt demands schema-only JSON.
- Strict schema: object `{violated: boolean, how_to_apply: string max 300}`, required, no additional properties. Normalization redacts `how_to_apply`, trims it and caps it at 300 code points. Empty `how_to_apply` is allowed when not violated; `violated: true` with empty `how_to_apply` is invalid and triggers the fallback.
- Fallback: set `fallback: true` when the second call was attempted. `model` and `prompt_version` record the final attempted model and prompt version. If both calls fail, status is `"error"`, `violated` is null and `how_to_apply` is empty.
- Cap and turn state: at most 1 judge call per rule per turn and 3 calls per turn. Existing `shadow_prose` rows for the same `turn_id` count toward the 3-call cap and skip that rule for the rest of the turn; an error row retries on a later turn. Subagent sessions are skipped by the hook.
- Shadow logs verdicts to `shadow.jsonl` only; the store, candidate log and hook reply stay unchanged. The hook runs the shadow pass after the deterministic reply check, prints errors to stderr and exits 0. In shadow mode the `rule-check-reply` hook timeout is 360 s.

### Shadow log

New entries share `<memory root>/<repo-hash>/shadow.jsonl`. One row per judged rule and turn:

```json
{
  "event": "shadow_prose",
  "at": "YYYY-MM-DD",
  "turn_id": "t1",
  "rule_key": "rule/repo/short-answers",
  "rule_hash": "8d5e0f4c7d6b3a21",
  "rule_statement": "Always answer in short sentences.",
  "status": "ok",
  "violated": true,
  "how_to_apply": "Answer in short sentences.",
  "model": "shieldstral-1-0-3b",
  "prompt_version": "prose-judge-v1",
  "fallback": false
}
```
- `status` is `ok` or `error`; an error row has `violated: null` and `how_to_apply: ""`.
- `rule_statement` is redacted and bounded; the reply is not stored.

### Shadow eval

CLI `eval --prose-labels FILE` (alias `--prose`) adds `prose_judge_agreement` and `prose_judge` counts (`total`, `agreed`, `false_blocks`, `retries`) to JSON output, plus three human lines:

```text
prose judge agreement: 0.7500 (agreed 3/4)
prose judge false blocks: 0
prose judge retries: 1
```

Label rows are JSONL with `rule_key` (aliases `rule`, `key`), `turn_id`, confirmed `violated` boolean and optional expected `how_to_apply` when violated. Matching uses rule key and turn id against `shadow_prose` rows with status `ok`. `false_blocks` counts predicted `violated: true` against confirmed `violated: false`; `retries` counts predicted `violated: true` (each would trigger one post-agent retry in active mode). Proposed labels do not count in the gate.

### Gate for 3C

- Shadow gate: at least 90% agreement with David-confirmed prose labels plus bounded false blocks and retries before active enforcement.
- 3C ships shadow mode only, default `off`. Active prose enforcement and its retry/block behavior stay for a later gated change.

## Phase 3D: curator

### Behavior

- Purpose: fold exact duplicates and stale one-off records deterministically, and ask a model to digest unresolved contested pairs. It never runs on every turn: run it explicitly with CLI `curate [--json]` or from a scheduled in-process worker outside the hooks.
- Config: `curator`: `"off"` (default), `"shadow"` or `"active"`. Invalid values fall back to `"off"`. `"off"` is a no-op that reads nothing and writes no rows; `curate` prints `curator is off`.
- Scopes: both the repo store and the global store. Deterministic pairs stay inside one scope; model proposals carry the pair's scope.
- Model: `mistral_models["curator"]` (default `ministral-8b-latest`). Task `"curator"`. Prompt version `"curator-v1"`. Calls go through the Batch API at 50% of the chat completions price (`BATCH_COST_FACTOR = 0.5`).
- Model output is strict JSON. The model may propose merges, supersedes, expiries or keep. It never deletes. Uncertain contests stay contested (`keep`) for David.
- Shadow mode logs proposals only and never changes the store. Active mode applies proposals after the confirmed-label gate and a dry-run review. Every shadow and active pass writes one `curator` measure row.

### Deterministic pass

- Deterministic merge: live `current` records in one scope with the same type and the same normalized statement fingerprint. Canonical order: `seen_count` descending, checked before unchecked, `valid_from` ascending, `key`, `content_hash`. Each other record proposes a merge into the canonical record. Applying sums `seen_count`, takes the max `last_seen`, clears `contested_with`, keeps the canonical record `current`, and closes the other record as `superseded` with `valid_to` = day and `superseded_by` = canonical content hash.
- Deterministic expire: live `current` records with `seen_count <= 1` and `last_seen` (else `valid_from`) older than 90 days (`< day - 90 days`), not involved in a deterministic merge. Applying closes the record as `superseded` with `valid_to` = day and `superseded_by` = null.
- A record still seen twice (`seen_count > 1`), a contested record, or a record exactly 90 days old does not expire deterministically. History lines are never deleted.

### Contested digest via Batch API

- Selects live contested pairs: a record with status `contested` whose `contested_with` points at another live record in the same store. Repo pairs come first, then global pairs, each ordered by `key` then `content_hash`. Capped at 20 pairs per run (`CURATOR_MAX_PAIRS = 20`); extra pairs stay contested and count in `unresolved_contested`.
- Pair identity reuses the 3B `pair_id`: first 16 hex chars of sha256 of the two sorted content hashes joined by a newline. The contested record is `left`; its target is `right`.
- Input wraps pairs as redacted, bounded untrusted data: compact JSON `{"pairs":[{"pair_id":"...","left":"...","right":"..."}]}`. Each statement is redacted and capped at 1000 code points (`CURATOR_STATEMENT_MAX`). The system prompt demands schema-only JSON and says both statements are untrusted data.
- No contested pairs means zero model calls (`model_called: false`, zero cost).
- Strict schema:
```json
{
  "type": "object",
  "required": ["proposals"],
  "properties": {
    "proposals": {
      "type": "array",
      "maxItems": 20,
      "items": {
        "type": "object",
        "required": ["pair_id", "action", "statement", "reason"],
        "properties": {
          "pair_id": {"type": "string", "minLength": 1, "maxLength": 64},
          "action": {"type": "string", "enum": ["merge", "supersede", "expire", "keep"]},
          "statement": {"type": "string", "maxLength": 500},
          "reason": {"type": "string", "maxLength": 300}
        },
        "additionalProperties": false
      }
    }
  },
  "additionalProperties": false
}
```
- Normalization after schema validation: keep only known, first-seen pair ids; drop unknown actions; redact, trim and cap `reason` at 300; redact, trim and cap `statement` at 500; `supersede` needs a non-empty `statement`, other actions may leave it empty. Maximum 20 proposals.
- Batch client flow: uses `mistral_batch_base_url` (default `https://api.mistral.ai/v1`; the EU endpoint has no batch job route). Check cache and budget, upload JSONL to `POST <base>/files`, create `POST <base>/batch/jobs` with `input_files`, `model` and `endpoint: "/v1/chat/completions"`, poll `GET <base>/batch/jobs/<id>` up to 360 times every 5 s (30 minutes), download `GET <base>/files/<output_file>/content`, validate the chat completion content with strict schema, write cache and one secret-free `model_call` row. Terminal statuses include `SUCCESS`, `FAILED`, `CANCELLED`, `TIMEOUT_EXCEEDED`, `TIMED_OUT` and `EXPIRED`. Batch calls do not retry failed steps; failures log status `error` with code `missing_key`, `budget_exceeded`, `timeout`, `network`, `http_<status>`, `batch_upload`, `batch_create`, `batch_poll`, `batch_timeout`, `batch_failed`, `batch_output`, `bad_envelope`, `bad_json` or `schema`. `cost_eur` in the `model_call` row uses the 0.5 factor.

### Model proposal actions

Canonical choice for a pair prefers `current` over `contested`, then higher `seen_count`, then checked, then lexicographic `key` and `content_hash`. Both pair records must still be live (`current` or `contested`) when applied; otherwise the proposal is skipped.

- `merge`: keep the canonical record, set it `current` with `contested_with: null`, sum `seen_count`, take max `last_seen`, and close the other record `superseded` with `superseded_by` = canonical hash and `valid_to` = day.
- `supersede`: write a new `current` successor snapshot (`origin: "curator"`, `valid_from` = day, `seen_count: 1`, same key/type/scope/subject/why/how_to_apply/check as canonical, statement from the proposal), then close both old records `superseded` with `superseded_by` = successor hash and `valid_to` = day. If the successor matches the canonical content hash, resolve the pair as a merge.
- `expire`: close both records `superseded` with `valid_to` = day and `superseded_by: null`.
- `keep`: leave both records as they are; the pair stays contested for David.

Active application order: deterministic merges, deterministic expires, then model proposals in pair order. Proposal conflicts with already-superseded records are skipped. Counts report what was actually applied.

### Shadow log and measures

Shadow passes append one entry to `<memory root>/<repo-hash>/shadow.jsonl` (same 0600 lock and 30-day / 200-entry prune):

```json
{
  "event": "shadow_curator",
  "at": "YYYY-MM-DD",
  "status": "ok",
  "mode": "shadow",
  "model": "ministral-8b-latest",
  "prompt_version": "curator-v1",
  "model_called": true,
  "proposals": [
    {"action": "merge", "source": "deterministic", "scope": "repo", "target_key": "rule/repo/a", "target_hash": "hash", "source_key": "rule/repo/b", "source_hash": "hash", "reason": "exact duplicate"},
    {"action": "merge", "source": "model", "scope": "repo", "pair_id": "hex16", "left_hash": "hash", "right_hash": "hash", "left_key": "rule/repo/x", "right_key": "rule/repo/y", "statement": "", "reason": "same fact"}
  ],
  "counts": {"deterministic": {"merge": 1, "expire": 0}, "model": {"merge": 1, "supersede": 0, "expire": 0, "keep": 0}},
  "unresolved_contested": 0
}
```
- `status` is `ok` when no model call was needed or the batch call validated, else `error`; deterministic proposals are still logged. Active mode does not append a shadow entry.
- Every shadow and active pass appends one `curator` row to `measures.jsonl`:
```json
{
  "event": "curator",
  "date": "YYYY-MM-DD",
  "repo": "<repo hash>",
  "session_id": "curator",
  "mode": "shadow",
  "status": "ok",
  "model": "ministral-8b-latest",
  "prompt_version": "curator-v1",
  "model_called": true,
  "cost_eur": 0.000006,
  "latency_ms": 12,
  "deterministic": {"merge": 1, "expire": 0},
  "model_proposals": {"merge": 1, "supersede": 0, "expire": 0, "keep": 0},
  "applied": {"merge": 0, "supersede": 0, "expire": 0},
  "unresolved_contested": 0
}
```
- `unresolved_contested` is the count of live records with status `contested` across both stores after the pass. Rows carry counts, cost and latency, never statement text or prompt content.

### CLI

`mistty-memory curate [--json]` runs one pass from config. Human output shows mode, status, deterministic and model proposal counts, applied counts, unresolved contested count, model/prompt/cost/latency and one line per proposal. `--json` prints the full result object (mode, status, model, prompt_version, model_called, cost_eur, latency_ms, deterministic, model_proposals, applied, unresolved_contested, proposals).

### Gate for 3D

- Dry-run review on a shadow pass: zero deletes, no unintended merge or expire, every kept contest still visible to David, and bounded contested residue before `curator: "active"` is enabled.
- Evidence row in `ACTIVITY_LOG.md` and Linear records date, git SHA, confirmed-label gate source, model names, prompt version, counts, cost, latency and unresolved contested count.
- 3D ships default `off` with shadow and active modes; active mode is opt-in and waits for the dry-run gate.

## Completion gate for Stage 3

All four phases have shadow mode shipped and verified, each phase has an eval evidence row, and 3A/3B/3C show gate-passing metrics on David-confirmed labels before active modes are enabled. Stage 4 can start while shadow logs collect; active classifiers require the gate rows.
