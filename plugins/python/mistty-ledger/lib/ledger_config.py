"""The ledger's own model config. Stdlib only.

The model and the endpoint come from the plugin's own
<store root>/mistty-ledger/config.json. The MISTTY_LEDGER_URL environment
variable overrides url. No url anywhere means the plugin stays off; no default
host is ever assumed, in code, tests or docs. Its `api_key_env_var` names
the variable holding the endpoint's bearer key, for a hosted model.

The config's `fallback` object names a second endpoint, used only when the
first one does not answer: its `url`, its `model` and `api_key_env_var`, the
environment variable holding its bearer key. The window stays the first
endpoint's.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
from typing import Any

ENV_URL = "MISTTY_LEDGER_URL"

# The model name used when config.json sets no model: MISTTY_LEDGER_URL alone
# turns the ledger on. A name, never a host.
DEFAULT_MODEL = "ministral-small-latest"

DEFAULTS: dict[str, Any] = {
    "threshold_tokens": 50_000,
    "context_window_fraction": 0.5,
    "model_context_window": 128_000,
    "injection_budget_chars": 4_000,
    "request_timeout_s": 30.0,
}


@dataclass(frozen=True)
class Endpoint:
    """A second endpoint; the key is read at call time, from the environment
    first, then from Vibe's keyring."""

    url: str
    model: str
    api_key_env_var: str | None


@dataclass(frozen=True)
class LedgerConfig:
    """One resolved config. ``url`` and ``model`` are never defaulted."""

    url: str
    model: str
    threshold_tokens: int
    context_window_fraction: float
    model_context_window: int
    injection_budget_chars: int
    request_timeout_s: float
    fallback: Endpoint | None = None
    api_key_env_var: str | None = None


def _number(raw: dict[str, Any], key: str) -> Any:
    value = raw.get(key, DEFAULTS[key])
    return (
        value
        if isinstance(value, (int, float)) and not isinstance(value, bool)
        else DEFAULTS[key]
    )


def load_config(store: Path) -> LedgerConfig | None:
    """The resolved config, or None when no ledger endpoint is configured.

    A missing or unreadable config file is an empty config. The endpoint is
    MISTTY_LEDGER_URL, else the config file's url; with no url the plugin is
    off. The model is the config's, else DEFAULT_MODEL, so the env var alone
    turns the ledger on.
    """
    raw: dict[str, Any] = {}
    try:
        loaded = json.loads((store / "config.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        loaded = {}
    if isinstance(loaded, dict):
        raw = loaded
    url = os.environ.get(ENV_URL)
    if not isinstance(url, str) or not url.strip():
        url = raw.get("url")
    if not isinstance(url, str) or not url.strip():
        return None
    model = _text(raw.get("model")) or DEFAULT_MODEL
    return LedgerConfig(
        url=url.strip(),
        model=model,
        threshold_tokens=int(_number(raw, "threshold_tokens")),
        context_window_fraction=float(_number(raw, "context_window_fraction")),
        model_context_window=int(_number(raw, "model_context_window")),
        injection_budget_chars=int(_number(raw, "injection_budget_chars")),
        request_timeout_s=float(_number(raw, "request_timeout_s")),
        fallback=_fallback(raw.get("fallback")),
        api_key_env_var=_text(raw.get("api_key_env_var")),
    )


def _fallback(table: Any) -> Endpoint | None:
    """The config's `fallback` endpoint, or None when it names no url or model."""
    if not isinstance(table, dict):
        return None
    url = _text(table.get("url"))
    model = _text(table.get("model"))
    if url is None or model is None:
        return None
    return Endpoint(
        url=url, model=model, api_key_env_var=_text(table.get("api_key_env_var"))
    )


def _text(value: Any) -> str | None:
    """A non-blank string, stripped, else None."""
    return value.strip() if isinstance(value, str) and value.strip() else None
