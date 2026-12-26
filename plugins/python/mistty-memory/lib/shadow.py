"""Shadow classifier log for mistty-memory. Stdlib only.

Shadow predictions live in <memory root>/<repo hash>/shadow.jsonl, next to the
repo store. The file is append-only, mode 0600, written under the repo folder
lock when Python and JavaScript twins share one memory root, and pruned to the
last 30 days and 200 entries. A shadow entry never changes store records or the
candidate log.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
import os
from pathlib import Path
import tempfile
from typing import Any

from memory_store import directory_lock, memory_root, repo_hash

SHADOW_FILE = "shadow.jsonl"
SHADOW_MAX_AGE_DAYS = 30
SHADOW_MAX_ENTRIES = 200


def shadow_path(cwd: Path, root: Path | None = None) -> Path:
    return (root or memory_root()) / repo_hash(cwd) / SHADOW_FILE


def _write_atomic(path: Path, text: str) -> None:
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=".shadow.", suffix=".tmp")
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.replace(name, path)
    except BaseException:
        try:
            os.unlink(name)
        except OSError:
            pass
        raise


def _prune_locked(path: Path) -> None:
    try:
        original = path.read_text(encoding="utf-8")
    except OSError:
        return
    cutoff = (datetime.now(tz=UTC).date() - timedelta(days=SHADOW_MAX_AGE_DAYS)).isoformat()
    kept: list[str] = []
    for line in original.split("\n"):
        if not line.strip():
            continue
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if not isinstance(entry, dict):
            continue
        at = entry.get("at")
        if isinstance(at, str) and len(at) >= 10 and at[:10] < cutoff:
            continue
        kept.append(line)
    if len(kept) > SHADOW_MAX_ENTRIES:
        kept = kept[-SHADOW_MAX_ENTRIES:]
    text = "".join(f"{line}\n" for line in kept)
    if text != original:
        _write_atomic(path, text)


def append_shadow(cwd: Path, entry: dict[str, Any], root: Path | None = None) -> None:
    """Append one shadow entry under the repo folder lock, then prune the log."""
    path = shadow_path(cwd, root)
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    with directory_lock(path.parent):
        fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        with open(fd, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
        os.chmod(path, 0o600)
        _prune_locked(path)


def read_shadow(cwd: Path, root: Path | None = None) -> list[dict[str, Any]]:
    """Every parseable shadow entry; blank and corrupt lines are skipped."""
    try:
        lines = shadow_path(cwd, root).read_text(encoding="utf-8").split("\n")
    except OSError:
        return []
    out: list[dict[str, Any]] = []
    for line in lines:
        if not line.strip():
            continue
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if isinstance(entry, dict):
            out.append(entry)
    return out
