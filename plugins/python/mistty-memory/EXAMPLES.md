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

Stage 2 adds `lib/mistral.py` and `lib/mistral.ts`; no hook calls a model yet. The client defaults to the EU endpoint `https://api.eu.mistral.ai/v1`, reads the key from `MISTRAL_API_KEY` or `config.json` (`mistral_api_key`), enforces a 30 EUR daily budget, retries timeouts/408/429/5xx, validates strict JSON Schema, and caches validated replies under `$VIBE_HOME/mistty-hub/memory/cache/mistral/`. Each call appends one secret-free `model_call` row to `measures.jsonl` with model, prompt version, latency, tokens, cost, status, cache hit and attempts. Override any default in `config.json`, for example `{"mistral_base_url": "https://api.eu.mistral.ai/v1", "mistral_timeout_seconds": 15, "mistral_daily_budget_eur": 30}`. The default unit tests use recorded fixtures under `plugins/fixtures/mistty-memory/mistral/` and no network; run the opt-in live smoke test with keys set:

From the hub root:
```sh
MISTTY_MEMORY_LIVE_MISTRAL=1 MISTRAL_API_KEY=... python3 -m unittest discover -s plugins/python/mistty-memory/tests -p test_mistral.py
MISTTY_MEMORY_LIVE_MISTRAL=1 MISTRAL_API_KEY=... node --test plugins/javascript/mistty-memory/tests/mistral.test.ts
```

## Why it works this way

Records live per repo in an append-only JSONL log, and before each main-session turn the recall hook ranks them against your message with BM25 and hands the best few to the model, once per session. Capture scores prompts in the pre_agent hook and, during the soak, admits new candidates automatically while logging every decision to measures; the memory skill still uses the same CLI, so you can audit, list and forget every record yourself. A near-duplicate bumps a count instead of adding a record, and a forgotten record never comes back.
