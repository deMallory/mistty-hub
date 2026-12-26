"""The pre_agent capture scorer and the candidates log. Stdlib only.

A pre_agent hook scores the user's turn text for signals that a fact worth
keeping was stated: the word "remember", a correction verb, a rule shape, a
quoted path or a URL. Each sentence that scores becomes a candidate. With
capture_auto_write on (the default), every candidate runs through Store.admit
and may write the store; its action and verdict are logged in candidates.jsonl
next to the repo's store. With capture_auto_write off, candidates only log and
the user confirms one with the CLI's `accept`, which sends it through the same
path as `add`. Old or over-cap log lines are pruned when a candidate is appended.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
from typing import Any

from memory_store import CLOSED, SUPERSEDED, Store, decide, directory_lock, make_record, memory_root, repo_hash, subject_for

CANDIDATES_FILE = "candidates.jsonl"
PROPOSED_ACTION = "proposed"
ACTION_BY_VERDICT = {
    "new": "stored",
    "resighting": "resighted",
    "contested": "contested",
    "closed": "closed",
}
SENTENCE_CAP = 20
MIN_SENTENCE_CHARS = 3
CANDIDATE_MAX_AGE_DAYS = 30
CANDIDATE_MAX_ENTRIES = 200

_REMEMBER = re.compile(r"\bremember\b")
_CORRECTION_VERBS = ("to be clear", "no wait", "i mean", "actually", "instead")
_RULE_WORDS = ("never", "always")
_RULE_PHRASES = ("from now on", "do not", "don't")
_QUOTED = re.compile(r"`[^`\n]+`")
_URL = re.compile(r"https?://\S+")
_SENTENCE = re.compile(r"(?<=[.!?])\s+|\n+")
REDACTED = "[REDACTED]"
_URL_USERINFO = re.compile(r"(https?://)[^/\s:@]+:[^/\s@]+@")
_BEARER = re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]+", re.IGNORECASE)
_SECRET_KEY = re.compile(
    r"\b(token|secret|password|passwd|pwd|api[_-]?key|apikey|access[_-]?key|auth[_-]?token|client[_-]?secret|credentials?)\b"
    r"(\s*[:=]\s*)(\"[^\"]*\"|'[^']*'|[^\s,;]+)",
    re.IGNORECASE,
)
_TOKEN_SHAPES = (
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b"),
    re.compile(r"\bsk-[A-Za-z0-9_-]{10,}\b"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"),
)


def redact(text: str) -> str:
    """Hide common credentials before prompt text reaches candidates.jsonl."""
    out = _URL_USERINFO.sub(rf"\1{REDACTED}@", text)
    out = _BEARER.sub(f"Bearer {REDACTED}", out)
    out = _SECRET_KEY.sub(lambda match: f"{match.group(1)}{match.group(2)}{REDACTED}", out)
    for pattern in _TOKEN_SHAPES:
        out = pattern.sub(REDACTED, out)
    return out


def today() -> str:
    return datetime.now(tz=UTC).date().isoformat()


def signals(sentence: str) -> list[str]:
    """The capture signals one sentence matches, in a fixed order."""
    low = sentence.lower()
    found: list[str] = []
    if _REMEMBER.search(low):
        found.append("remember")
    found += [f"correction:{verb}" for verb in _CORRECTION_VERBS if verb in low]
    found += [f"rule-shape:{word}" for word in _RULE_WORDS if re.search(rf"\b{word}\b", low)]
    found += [f"rule-shape:{phrase}" for phrase in _RULE_PHRASES if phrase in low]
    if any("/" in token for token in _QUOTED.findall(low)):
        found.append("quoted-path")
    if _URL.search(low):
        found.append("url")
    return found


def sentences(text: str) -> list[str]:
    """The first SENTENCE_CAP sentences of a turn, whitespace folded."""
    out: list[str] = []
    for chunk in _SENTENCE.split(text.strip()):
        piece = " ".join(chunk.split())
        if len(piece) >= MIN_SENTENCE_CHARS:
            out.append(piece)
        if len(out) == SENTENCE_CAP:
            break
    return out


def candidate_id(turn_id: str, statement: str) -> str:
    """A short id for one candidate: eight hex chars of turn id plus statement."""
    return hashlib.sha256(f"{turn_id}\n{statement}".encode()).hexdigest()[:8]


def score_turn(text: str, live: list[dict[str, Any]], turn_id: str, *, at: str | None = None) -> list[dict[str, Any]]:
    """Score one turn into candidate entries, each with its ladder verdict."""
    day = at or today()
    entries: list[dict[str, Any]] = []
    seen: set[str] = set()
    closed = [r for r in live if r.get("status") == SUPERSEDED and not r.get("superseded_by")]
    active = [r for r in live if r.get("status") != SUPERSEDED]
    for sentence in sentences(text):
        matched = signals(sentence)
        if not matched:
            continue
        statement = redact(sentence)
        if statement in seen:
            continue
        seen.add(statement)
        candidate = make_record(type_="rule", scope="repo", subject=subject_for(statement), statement=statement, origin="capture")
        if any(r.get("key") == candidate["key"] or r.get("content_hash") == candidate["content_hash"] for r in closed):
            verdict = CLOSED
        else:
            verdict, _ = decide(candidate, active)
        entries.append({
            "id": candidate_id(turn_id, statement),
            "at": day,
            "turn_id": turn_id,
            "score": len(matched),
            "signals": matched,
            "verdict": verdict,
            "subject": candidate["subject"],
            "statement": statement,
        })
    return entries


def candidates_path(cwd: Path, root: Path | None = None) -> Path:
    return (root or memory_root()) / repo_hash(cwd) / CANDIDATES_FILE


def _write_atomic(path: Path, text: str) -> None:
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=".candidates.", suffix=".tmp")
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
    cutoff = (datetime.now(tz=UTC).date() - timedelta(days=CANDIDATE_MAX_AGE_DAYS)).isoformat()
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
    if len(kept) > CANDIDATE_MAX_ENTRIES:
        kept = kept[-CANDIDATE_MAX_ENTRIES:]
    text = "".join(f"{line}\n" for line in kept)
    if text != original:
        _write_atomic(path, text)


def prune_log(cwd: Path, root: Path | None = None) -> None:
    """Drop old, over-cap and corrupt candidate lines, keeping the log bounded."""
    path = candidates_path(cwd, root)
    with directory_lock(path.parent):
        _prune_locked(path)


def append_log(cwd: Path, entries: list[dict[str, Any]], root: Path | None = None) -> None:
    """Append lines to the candidates log, then prune it."""
    path = candidates_path(cwd, root)
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    with directory_lock(path.parent):
        fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        with open(fd, "a", encoding="utf-8") as handle:
            for entry in entries:
                handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
        _prune_locked(path)


def apply_candidates(
    cwd: Path,
    entries: list[dict[str, Any]],
    *,
    auto_write: bool = True,
    root: Path | None = None,
) -> list[dict[str, Any]]:
    """Admit each scored candidate through Store.admit when auto-write is on.

    Every entry gets an `action`: stored, resighted, contested or closed when
    auto-written, or proposed when only logged. Its `verdict` is the ladder's
    actual verdict, not the stale preview from scoring.
    """
    if not auto_write:
        for entry in entries:
            entry["action"] = PROPOSED_ACTION
        return entries
    base = root or memory_root()
    store = Store(base / repo_hash(cwd))
    for entry in entries:
        record = make_record(
            type_="rule",
            scope="repo",
            subject=str(entry["subject"]),
            statement=str(entry["statement"]),
            origin="capture",
        )
        verdict, _ = store.admit(record)
        entry["verdict"] = verdict
        entry["action"] = ACTION_BY_VERDICT.get(verdict, verdict)
    return entries


def read_log(cwd: Path, root: Path | None = None) -> list[dict[str, Any]]:
    try:
        lines = candidates_path(cwd, root).read_text(encoding="utf-8").split("\n")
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


def accepted_ids(cwd: Path, root: Path | None = None) -> set[str]:
    return {e["id"] for e in read_log(cwd, root) if e.get("event") == "accepted" and isinstance(e.get("id"), str)}


def _claimable(entry: dict[str, Any]) -> bool:
    return (
        entry.get("verdict") == "new"
        and entry.get("action") in (None, PROPOSED_ACTION)
        and isinstance(entry.get("id"), str)
        and isinstance(entry.get("statement"), str)
        and isinstance(entry.get("subject"), str)
    )


def proposed(cwd: Path, root: Path | None = None) -> list[dict[str, Any]]:
    """The NEW candidates no accept line has claimed yet."""
    taken = accepted_ids(cwd, root)
    return [e for e in read_log(cwd, root) if _claimable(e) and e["id"] not in taken]


def find_candidate(cwd: Path, ref: str, root: Path | None = None) -> dict[str, Any] | None:
    """The unclaimed NEW candidate with exactly this id."""
    if not isinstance(ref, str) or not ref:
        return None
    taken = accepted_ids(cwd, root)
    for entry in read_log(cwd, root):
        if _claimable(entry) and entry["id"] == ref and entry["id"] not in taken:
            return entry
    return None


def mark_accepted(cwd: Path, entry_id: str, verdict: str, *, at: str | None = None, root: Path | None = None) -> None:
    append_log(cwd, [{"event": "accepted", "id": entry_id, "verdict": verdict, "at": at or today()}], root)
