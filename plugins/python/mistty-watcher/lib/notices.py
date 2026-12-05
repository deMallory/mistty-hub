"""The four detectors, the episode key of each, and the once-per-episode rule.

A hook runs only when an event fires, so the detectors read the age of a
condition from the store's own stamps and the watcher keeps no timer: a wait
that opens and then sees no event is noticed at the next event, not at its
tenth minute. The card's no-poller rule is met by that shape.

State lives in `<store root>/sessions/<session>.json`: the mind word and when
it changed, the raised map (episode key to its stamp), the first-seen stamps the
notification point records, the ledger silence counter and the phone stamps.
The file is replaced atomically, so a crash mid-write costs one card.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
import json
from pathlib import Path
from typing import Any

from config import WatcherConfig
from git_facts import Head
from ledger_line import LedgerFacts
from store import LastTurn, Wait

LINE_CHARS = 300
ID_CHARS = 12
EPISODE_SHA = 12
DIR_MODE = 0o700
_SAFE = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-")


class Condition(StrEnum):
    """The closed set of notices; each value is the incident log's word."""

    DIRTY_TURN = "dirty_turn_end"
    ASK_UNANSWERED = "ask_unanswered"
    WAIT_OPEN = "wait_open"
    LEDGER_SILENT = "ledger_silent"


@dataclass(frozen=True)
class Notice:
    condition: str
    episode: str
    line: str
    evidence: dict[str, object]


@dataclass(frozen=True)
class Snapshot:
    """What the detectors read at one event point."""

    point: str
    mind: str
    head: Head | None
    waits: tuple[Wait, ...]
    last_turn: LastTurn | None
    ledger: LedgerFacts
    silence: int
    seen: dict[str, int]
    now_ms: int


def empty_state() -> dict[str, Any]:
    return {
        "card_version": 0,
        "mind": "",
        "mind_since": 0,
        "raised": {},
        "first_seen": {},
        "ledger_count": None,
        "ledger_silence": 0,
        "phone": [],
    }


def state_path(store: Path, session_id: str) -> Path:
    safe = "".join(char if char in _SAFE else "_" for char in session_id)
    return store / "sessions" / f"{safe or 'session'}.json"


def load_state(store: Path, session_id: str) -> dict[str, Any]:
    """The session's state, or an empty one when the file is gone or corrupt."""
    try:
        loaded = json.loads(state_path(store, session_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return empty_state()
    if not isinstance(loaded, dict):
        return empty_state()
    state = {**empty_state(), **loaded}
    for key in ("raised", "first_seen"):
        state[key] = loaded.get(key) if isinstance(loaded.get(key), dict) else {}
    stamps = loaded.get("phone")
    state["phone"] = (
        [stamp for stamp in stamps if isinstance(stamp, int)]
        if isinstance(stamps, list)
        else []
    )
    return state


def save_state(store: Path, session_id: str, state: dict[str, Any]) -> None:
    """Bump the card version and replace the file atomically."""
    path = state_path(store, session_id)
    path.parent.mkdir(parents=True, mode=DIR_MODE, exist_ok=True)
    state["card_version"] = int(state.get("card_version") or 0) + 1
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
    tmp.replace(path)


def observe_mind(state: dict[str, Any], mind: str, now_ms: int) -> int:
    """Record the mind word and return the stamp it changed at."""
    if state.get("mind") != mind:
        state["mind"] = mind
        state["mind_since"] = now_ms
    return int(state.get("mind_since") or now_ms)


def count_silence(state: dict[str, Any], entry_count: int) -> int:
    """Turns since the ledger last grew; the ledger records no failed write."""
    if state.get("ledger_count") != entry_count:
        state["ledger_count"] = entry_count
        state["ledger_silence"] = 0
        return 0
    state["ledger_silence"] = int(state.get("ledger_silence") or 0) + 1
    return int(state["ledger_silence"])


def stamp_seen(state: dict[str, Any], episodes: list[str], now_ms: int) -> None:
    """Keep the minute each live condition was first seen, and drop the rest."""
    seen = {key: stamp for key, stamp in state["first_seen"].items() if key in episodes}
    for episode in episodes:
        seen.setdefault(episode, now_ms)
    state["first_seen"] = seen


def _opened(stamp: int, seen: dict[str, int], episode: str) -> int:
    """The earlier of the store's stamp and the one the notification point saw."""
    first = seen.get(episode)
    return min(stamp, first) if isinstance(first, int) and first > 0 else stamp


def _minutes(age_ms: int) -> int:
    return max(age_ms, 0) // 60_000


def _short(value: str) -> str:
    return value[:ID_CHARS]


def _cap(line: str) -> str:
    return line if len(line) <= LINE_CHARS else line[: LINE_CHARS - 3] + "..."


def _dirty(snapshot: Snapshot) -> tuple[Notice, ...]:
    head = snapshot.head
    if snapshot.mind != "idle" or head is None or head.changed == 0:
        return ()
    plural = "" if head.changed == 1 else "s"
    line = (
        f"watcher: turn ended with uncommitted work on {head.branch} "
        f"({head.changed} changed path{plural})"
    )
    paths = ",".join(head.paths[:3])
    episode = f"{Condition.DIRTY_TURN}:{head.sha[:EPISODE_SHA]}:{head.changed}:{paths}"
    return (
        Notice(
            condition=str(Condition.DIRTY_TURN),
            episode=episode,
            line=_cap(line),
            evidence={
                "branch": head.branch,
                "head": head.sha[:EPISODE_SHA],
                "changed": head.changed,
            },
        ),
    )


def _ask(snapshot: Snapshot, config: WatcherConfig) -> tuple[Notice, ...]:
    open_waits = [wait for wait in snapshot.waits if wait.open]
    if not open_waits:
        return ()
    oldest = min(open_waits, key=lambda wait: wait.created_at)
    episode = f"{Condition.ASK_UNANSWERED}:{oldest.id}"
    age = snapshot.now_ms - _opened(oldest.created_at, snapshot.seen, episode)
    if age < config.waiting_ms:
        return ()
    line = (
        f"watcher: ask unanswered for {_minutes(age)} min "
        f"({_short(oldest.turn_id)} {_short(oldest.id)})"
    )
    return (
        Notice(
            condition=str(Condition.ASK_UNANSWERED),
            episode=episode,
            line=_cap(line),
            evidence={
                "ask": oldest.id,
                "turn": oldest.turn_id,
                "minutes": _minutes(age),
            },
        ),
    )


def _wait(snapshot: Snapshot, config: WatcherConfig) -> tuple[Notice, ...]:
    last = snapshot.last_turn
    if snapshot.mind not in {"running", "blocked"} or last is None:
        return ()
    episode = f"{Condition.WAIT_OPEN}:{last.turn_id}"
    age = snapshot.now_ms - _opened(last.stamp, snapshot.seen, episode)
    if age < config.waiting_ms:
        return ()
    line = (
        f"watcher: {snapshot.mind} turn open {_minutes(age)} min "
        f"({_short(last.turn_id)})"
    )
    return (
        Notice(
            condition=str(Condition.WAIT_OPEN),
            episode=episode,
            line=_cap(line),
            evidence={
                "turn": last.turn_id,
                "mind": snapshot.mind,
                "minutes": _minutes(age),
            },
        ),
    )


def _silent(snapshot: Snapshot, config: WatcherConfig) -> tuple[Notice, ...]:
    ledger = snapshot.ledger
    if not ledger.active or snapshot.silence < config.silent_ledger_turns:
        return ()
    plural = "" if snapshot.silence == 1 else "s"
    line = (
        f"watcher: ledger active, no new entry for {snapshot.silence} turn{plural} "
        f"({ledger.entry_count} entries)"
    )
    return (
        Notice(
            condition=str(Condition.LEDGER_SILENT),
            episode=f"{Condition.LEDGER_SILENT}:{ledger.entry_count}",
            line=_cap(line),
            evidence={"entries": ledger.entry_count, "turns": snapshot.silence},
        ),
    )


def detect(snapshot: Snapshot, config: WatcherConfig) -> tuple[Notice, ...]:
    """The live notices at this point; a condition absent here is not raised."""
    match snapshot.point:
        case "post_agent":
            return (*_dirty(snapshot), *_silent(snapshot, config))
        case "pre_agent" | "post_tool" | "notification":
            return (*_ask(snapshot, config), *_wait(snapshot, config))
        case _:
            return ()


def raise_once(
    state: dict[str, Any], found: tuple[Notice, ...], now_ms: int
) -> tuple[Notice, ...]:
    """The notices not yet raised for their episode, and the new raised map."""
    live = {notice.episode for notice in found}
    raised = {key: stamp for key, stamp in state["raised"].items() if key in live}
    fresh = tuple(notice for notice in found if notice.episode not in raised)
    for notice in fresh:
        raised[notice.episode] = str(now_ms)
    state["raised"] = raised
    return fresh
