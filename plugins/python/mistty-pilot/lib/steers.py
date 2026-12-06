"""The steer record as labels: what G4 wrote, one line per attempt.

`<home>/mistty-hub/mistty-steer/steers.jsonl` carries the time, both session
ids, the grant, the step and the outcome, one steer or grant line at a time
(plugins/python/mistty-steer/lib/record.py:54-90). A steer is delivered only
when its outcome is `joined` or `queued_only`; every other value is a refusal
with its reason, and the pilot's label is that outcome word.
"""

from __future__ import annotations

import calendar
import json
from pathlib import Path
import time
from typing import Any

from paths import steer_record_path

DELIVERED = frozenset({"joined", "queued_only"})
STAMP = "%Y-%m-%dT%H:%M:%SZ"
READ_LIMIT = 5000
STEER = "steer"


def epoch_ms(stamp: object) -> int | None:
    """One `ts` as epoch milliseconds, or None when it does not parse."""
    if not isinstance(stamp, str):
        return None
    try:
        return calendar.timegm(time.strptime(stamp, STAMP)) * 1000
    except ValueError:
        return None


def read(home: Path, limit: int = READ_LIMIT) -> list[dict[str, Any]]:
    """The newest `limit` steer lines, oldest first; a broken line is skipped."""
    try:
        lines = steer_record_path(home).read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    found: list[dict[str, Any]] = []
    for line in lines[-limit:]:
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if isinstance(entry, dict) and entry.get("kind") == STEER:
            found.append(entry)
    return found


def labels(
    lines: list[dict[str, Any]], *, target: str, until_ms: int
) -> list[dict[str, Any]]:
    """Every steer aimed at one session up to the record's moment, oldest first.

    The session id is the task window: one pilot task runs in its own session,
    so no steer of another task carries the same target.
    """
    found: list[dict[str, Any]] = []
    for line in lines:
        if line.get("target_session_id") != target:
            continue
        at = epoch_ms(line.get("ts"))
        if at is None or at > until_ms:
            continue
        word = line.get("outcome")
        found.append(
            {
                "ts": line.get("ts"),
                "label": word if isinstance(word, str) else "malformed",
                "delivered": word in DELIVERED,
                "holder": line.get("holder_session_id"),
                "target": target,
                "turn_id": line.get("turn_id"),
                "step": line.get("step"),
                "granted": line.get("granted") is True,
            }
        )
    return found


def peer_nudges(lines: list[dict[str, Any]], *, target: str, governor: str) -> int:
    """Steers aimed at the task by a holder other than the governor."""
    return sum(
        1
        for line in lines
        if line.get("target_session_id") == target
        and isinstance(line.get("holder_session_id"), str)
        and line["holder_session_id"] != governor
    )


def governance_misses(lines: list[dict[str, Any]], *, target: str) -> int:
    """Steer lines that were attempted without a live grant."""
    return sum(
        1
        for line in lines
        if line.get("target_session_id") == target and line.get("granted") is not True
    )
