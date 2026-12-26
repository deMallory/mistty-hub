"""Mistty memory config: <memory root>/config.json, fail-open to defaults.

Stage 1 reads capture_auto_write live; Stage 2 adds the Mistral client
foundation keys, including mistral_batch_base_url for the Batch API host. The file is a JSON object; unknown keys are ignored, a bad
or missing file falls back to the defaults, and an invalid value falls back
on its own key only.

    {"capture_auto_write": true, "mistral_model": "mistral-5-nano"}

capture_auto_write defaults to true: the capture hook admits every scored
candidate through Store.admit during the soak. Set it to false to keep the
legacy log-only behavior, where candidates wait for `accept`.

capture_classifier defaults to "off"; "shadow" enables the Stage 3A capture
classifier pass, which logs predictions to shadow.jsonl and never changes the
store. dedup_judge defaults to "off"; "shadow" enables the Stage 3B dedup
residue judge, which logs pair verdicts to shadow.jsonl and never changes the
store. prose_judge defaults to "off"; "shadow" enables the Stage 3C prose rule
judge, which logs rule verdicts to shadow.jsonl and never changes the store.
curator defaults to "off"; "shadow" logs deterministic merge/expire proposals
and a Batch API contested-pair digest to shadow.jsonl, while "active" applies
those proposals (never deletes) after the dry-run gate.
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
from typing import Any

from memory_store import memory_root

CONFIG_FILE = "config.json"
MODEL_TASKS = ("triage", "capture", "dedup", "prose", "curator")
CAPTURE_CLASSIFIER_MODES = ("off", "shadow")
DEDUP_JUDGE_MODES = ("off", "shadow")
PROSE_JUDGE_MODES = ("off", "shadow")
CURATOR_MODES = ("off", "shadow", "active")
DEFAULT_CONFIG: dict[str, Any] = {
    "capture_auto_write": True,
    "capture_classifier": "off",
    "dedup_judge": "off",
    "prose_judge": "off",
    "curator": "off",
    "mistral_base_url": "https://api.eu.mistral.ai/v1",
    "mistral_batch_base_url": "https://api.mistral.ai/v1",
    "mistral_model": "mistral-5-nano",
    "mistral_models": {
        "triage": "mistral-5-nano",
        "capture": "ministral-8b-latest",
        "dedup": "ministral-8b-latest",
        "prose": "shieldstral-1-0-3b",
        "curator": "ministral-8b-latest",
    },
    "mistral_timeout_seconds": 15.0,
    "mistral_max_tokens": 512,
    "mistral_max_retries": 2,
    "mistral_retry_backoff_seconds": 0.5,
    "mistral_daily_budget_eur": 30.0,
    "mistral_api_key": "",
    "mistral_prices_eur": {
        "mistral-5-nano": {"input": 0.105, "output": 0.3},
        "ministral-3b-latest": {"input": 0.1, "output": 0.1},
        "ministral-8b-latest": {"input": 0.15, "output": 0.15},
        "mistral-5-flash": {"input": 0.21, "output": 0.6},
        "shieldstral-1-0-3b": {"input": 0.1, "output": 0.1},
    },
}


def _reject_constant(name: str) -> None:
    """json.loads parse_constant hook: NaN and Infinity are not JSON."""
    raise ValueError(f"invalid JSON constant: {name}")


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _integral(value: Any) -> int | None:
    """An integer value; bool refused, an integral float folded to int."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        return int(value)
    return None


def config_path(root: Path | None = None) -> Path:
    return (root or memory_root()) / CONFIG_FILE


def _defaults() -> dict[str, Any]:
    """A fresh copy of the defaults; the nested maps are copied too."""
    config = dict(DEFAULT_CONFIG)
    config["mistral_models"] = dict(DEFAULT_CONFIG["mistral_models"])
    config["mistral_prices_eur"] = {
        name: dict(prices) for name, prices in DEFAULT_CONFIG["mistral_prices_eur"].items()
    }
    return config


def load_config(root: Path | None = None) -> dict[str, Any]:
    """The merged config: defaults plus each valid value from config.json."""
    config = _defaults()
    try:
        raw = json.loads(config_path(root).read_text(encoding="utf-8"), parse_constant=_reject_constant)
    except (OSError, ValueError):
        return config
    if not isinstance(raw, dict):
        return config
    if isinstance(raw.get("capture_auto_write"), bool):
        config["capture_auto_write"] = raw["capture_auto_write"]
    value = raw.get("capture_classifier")
    if isinstance(value, str) and value in CAPTURE_CLASSIFIER_MODES:
        config["capture_classifier"] = value
    value = raw.get("dedup_judge")
    if isinstance(value, str) and value in DEDUP_JUDGE_MODES:
        config["dedup_judge"] = value
    value = raw.get("prose_judge")
    if isinstance(value, str) and value in PROSE_JUDGE_MODES:
        config["prose_judge"] = value
    value = raw.get("curator")
    if isinstance(value, str) and value in CURATOR_MODES:
        config["curator"] = value
    for key in ("mistral_base_url", "mistral_batch_base_url", "mistral_model"):
        value = raw.get(key)
        if isinstance(value, str) and value:
            config[key] = value
    value = raw.get("mistral_api_key")
    if isinstance(value, str):
        config["mistral_api_key"] = value
    value = raw.get("mistral_timeout_seconds")
    if _is_number(value) and value > 0:
        config["mistral_timeout_seconds"] = float(value)
    value = _integral(raw.get("mistral_max_tokens"))
    if value is not None and value >= 1:
        config["mistral_max_tokens"] = value
    value = _integral(raw.get("mistral_max_retries"))
    if value is not None and value >= 0:
        config["mistral_max_retries"] = value
    for key in ("mistral_retry_backoff_seconds", "mistral_daily_budget_eur"):
        value = raw.get(key)
        if _is_number(value) and value >= 0:
            config[key] = float(value)
    models = raw.get("mistral_models")
    if isinstance(models, dict):
        for task in MODEL_TASKS:
            value = models.get(task)
            if isinstance(value, str) and value:
                config["mistral_models"][task] = value
    prices = raw.get("mistral_prices_eur")
    if isinstance(prices, dict):
        for name, entry in prices.items():
            if not isinstance(name, str) or not isinstance(entry, dict):
                continue
            input_price, output_price = entry.get("input"), entry.get("output")
            if (
                _is_number(input_price)
                and input_price >= 0
                and _is_number(output_price)
                and output_price >= 0
            ):
                config["mistral_prices_eur"][name] = {
                    "input": float(input_price),
                    "output": float(output_price),
                }
    return config


def capture_auto_write(root: Path | None = None) -> bool:
    return bool(load_config(root)["capture_auto_write"])


def capture_classifier(root: Path | None = None) -> str:
    return str(load_config(root)["capture_classifier"])


def dedup_judge(root: Path | None = None) -> str:
    return str(load_config(root)["dedup_judge"])


def prose_judge(root: Path | None = None) -> str:
    return str(load_config(root)["prose_judge"])


def curator(root: Path | None = None) -> str:
    return str(load_config(root)["curator"])


def model_for(task: str, root: Path | None = None) -> str:
    """The model configured for `task`, else the default mistral_model."""
    config = load_config(root)
    value = config["mistral_models"].get(task)
    if isinstance(value, str) and value:
        return value
    return config["mistral_model"]


def mistral_api_key(root: Path | None = None) -> str:
    """The API key: MISTRAL_API_KEY when set, else the config key, else ""."""
    env = os.environ.get("MISTRAL_API_KEY")
    if env is not None and env.strip():
        return env
    configured = load_config(root)["mistral_api_key"]
    return configured if configured else ""
