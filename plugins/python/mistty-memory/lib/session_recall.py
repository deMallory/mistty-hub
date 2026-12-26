"""Per-session sent hashes and the session-start rule block. Stdlib only.

A record given once in a session stays in the conversation, so the session_start
hook and the pre_agent recall hook share one file of sent content_hash values per
session under the memory folder. Session start injects the repo's and the user's
global current rule records, ordered by seen_count, inside the 60 rules / 200
lines / 40,000 characters caps.
"""

from __future__ import annotations

from contextlib import suppress
import json
from pathlib import Path
import re
import time

from memory_store import CURRENT, SESSIONS_DIR, entry, memory_root, record_int

_SAFE = re.compile(r"[^A-Za-z0-9_.-]")

STALE_SECONDS = 30 * 24 * 3600
SESSION_START_CAP = 60
SESSION_START_LINE_CAP = 200
SESSION_START_CHAR_BUDGET = 40_000
SESSION_START_HEADER = "Rules from Mistty memory, most seen first:"


def sent_path(session_id: str) -> Path:
    return memory_root() / SESSIONS_DIR / f"{_SAFE.sub('_', session_id)}.json"


def load_sent(path: Path) -> set[str]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    return {h for h in data if isinstance(h, str)} if isinstance(data, list) else set()


def save_sent(path: Path, hashes: set[str]) -> None:
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(sorted(hashes)), encoding="utf-8")
    tmp.replace(path)
    prune_stale(path.parent, path)


def prune_stale(folder: Path, keep: Path) -> None:
    """One file per session would grow forever: drop those untouched for 30 days."""
    cutoff = time.time() - STALE_SECONDS
    for old in folder.glob("*.json"):
        with suppress(OSError):
            if old != keep and old.stat().st_mtime < cutoff:
                old.unlink()


def ordered_rules(records: list[dict]) -> list[dict]:
    """Current rule records, most seen first; ties by last_seen, then key."""
    selected = [r for r in records if r.get("type") == "rule" and r.get("status") == CURRENT]
    selected.sort(key=lambda r: str(r.get("key", "")))
    selected.sort(key=lambda r: str(r.get("last_seen", "")), reverse=True)
    selected.sort(key=lambda r: record_int(r, "seen_count", 1), reverse=True)
    return selected


def session_start_text(records: list[dict], skip: set[str]) -> tuple[str | None, list[str]]:
    """The session-start context block and the hashes it holds, inside the caps."""
    kept: list[tuple[str, str]] = []
    lines = 1
    chars = len(SESSION_START_HEADER)
    for record in ordered_rules(records):
        content_hash = record["content_hash"]
        if content_hash in skip:
            continue
        if len(kept) == SESSION_START_CAP:
            break
        text = entry(record)
        entry_lines = text.count("\n") + 1
        new_chars = chars + 1 + len(text)
        new_lines = lines + entry_lines
        if new_chars > SESSION_START_CHAR_BUDGET or new_lines > SESSION_START_LINE_CAP:
            continue
        kept.append((text, content_hash))
        chars = new_chars
        lines = new_lines
    if not kept:
        return None, []
    return "\n".join([SESSION_START_HEADER, *(text for text, _ in kept)]), [h for _, h in kept]
