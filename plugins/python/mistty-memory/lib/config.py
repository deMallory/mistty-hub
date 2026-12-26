"""Mistty memory config: <memory root>/config.json, fail-open to defaults.

Only settings the Stage 1 soak reads live here. The file is a JSON object;
unknown keys are ignored and a bad or missing file falls back to the defaults.

    {"capture_auto_write": true}

capture_auto_write defaults to true: the capture hook admits every scored
candidate through Store.admit during the soak. Set it to false to keep the
legacy log-only behavior, where candidates wait for `accept`.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from memory_store import memory_root

CONFIG_FILE = "config.json"
DEFAULT_CONFIG: dict[str, Any] = {"capture_auto_write": True}


def config_path(root: Path | None = None) -> Path:
    return (root or memory_root()) / CONFIG_FILE


def load_config(root: Path | None = None) -> dict[str, Any]:
    """The merged config: defaults plus valid boolean keys from config.json."""
    config = dict(DEFAULT_CONFIG)
    try:
        raw = json.loads(config_path(root).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return config
    if not isinstance(raw, dict):
        return config
    for key in DEFAULT_CONFIG:
        if isinstance(raw.get(key), bool):
            config[key] = raw[key]
    return config


def capture_auto_write(root: Path | None = None) -> bool:
    return bool(load_config(root)["capture_auto_write"])
