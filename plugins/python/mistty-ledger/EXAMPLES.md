# mistty-ledger, configured

## Setup

Install from the hub root: `python3 scripts/install.py mistty-ledger`. Then write `~/.vibe/mistty-hub/mistty-ledger/config.json`. This one uses a local llama.cpp server and falls back to Mistral Small when it is down:

```json
{
  "url": "http://127.0.0.1:8090/v1/chat/completions",
  "model": "ministral-3b",
  "threshold_tokens": 50000,
  "fallback": {
    "url": "https://api.mistral.ai/v1/chat/completions",
    "model": "mistral-small-latest",
    "api_key_env_var": "MISTRAL_API_KEY"
  }
}
```

Start Vibe from a shell that exports `MISTRAL_API_KEY`: hooks inherit Vibe's environment, and the key is read from it at call time, never stored.

## What happens

Under 50,000 estimated tokens the hooks exit at once: no model call, no file. Past it, each finished turn adds one entry to `~/.vibe/mistty-hub/mistty-ledger/sessions/<session>.json`: a short summary of the turn and the files it touched. The next turn starts with the entries that match the request, within a 4,000-character budget.

With no url configured, the first turn says once: `ledger off: no endpoint configured (set MISTTY_LEDGER_URL or add url to ...)`.

## Why it works this way

The ledger uses its own model, never the session's, so a cheap local model can do it. Only a connection failure or a timeout falls back: an HTTP error is a real answer, and retrying it elsewhere would hide a broken config. The bearer key goes only to the fallback url. Every error exits 0 with no output, because a broken ledger must never block a turn. The tests run both hooks against a fake chat server, including a dead first endpoint that falls back with its key.
