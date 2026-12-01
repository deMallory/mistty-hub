"""The post-turn capture scorer and the candidates log. Stdlib only.

A post_agent hook scores the user's turn text for signals that a fact worth
keeping was stated: the word "remember", a correction verb, a rule shape, a
quoted path or a URL. Each sentence that scores becomes a candidate, and every
candidate runs the dedup ladder against the live records. Candidates append to
`candidates.jsonl` next to the repo's store, never to the store itself. The
user confirms one with the CLI's `accept`, which sends it through the same path
as `add`, so the ladder still decides and duplicates never land.
"""

from __future__ import annotations

from datetime import UTC, datetime
import hashlib
import json
import os
from pathlib import Path
import re
from typing import Any

from memory_store import decide, make_record, memory_root, repo_hash, subject_for

CANDIDATES_FILE = "candidates.jsonl"
SENTENCE_CAP = 20
MIN_SENTENCE_CHARS = 3

_REMEMBER = re.compile(r"\bremember\b")
_CORRECTION_VERBS = ("to be clear", "no wait", "i mean", "actually", "instead")
_RULE_WORDS = ("never", "always")
_RULE_PHRASES = ("from now on", "do not", "don't")
_QUOTED = re.compile(r"`[^`\n]+`")
_URL = re.compile(r"https?://\S+")
_SENTENCE = re.compile(r"(?<=[.!?])\s+|\n+")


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
    for sentence in sentences(text):
        matched = signals(sentence)
        if not matched or sentence in seen:
            continue
        seen.add(sentence)
        candidate = make_record(type_="rule", scope="repo", subject=subject_for(sentence), statement=sentence, origin="capture")
        verdict, _ = decide(candidate, live)
        entries.append({
            "id": candidate_id(turn_id, sentence),
            "at": day,
            "turn_id": turn_id,
            "score": len(matched),
            "signals": matched,
            "verdict": verdict,
            "subject": candidate["subject"],
            "statement": sentence,
        })
    return entries


def candidates_path(cwd: Path) -> Path:
    return memory_root() / repo_hash(cwd) / CANDIDATES_FILE


def append_log(cwd: Path, entries: list[dict[str, Any]]) -> None:
    """Append lines to the candidates log; the file is never rewritten."""
    path = candidates_path(cwd)
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    with open(fd, "a", encoding="utf-8") as handle:
        for entry in entries:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")


def read_log(cwd: Path) -> list[dict[str, Any]]:
    try:
        lines = candidates_path(cwd).read_text(encoding="utf-8").split("\n")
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


def accepted_ids(cwd: Path) -> set[str]:
    return {e["id"] for e in read_log(cwd) if e.get("event") == "accepted" and isinstance(e.get("id"), str)}


def proposed(cwd: Path) -> list[dict[str, Any]]:
    """The NEW candidates no accept line has claimed yet."""
    taken = accepted_ids(cwd)
    return [e for e in read_log(cwd) if e.get("verdict") == "new" and isinstance(e.get("id"), str) and e["id"] not in taken]


def find_candidate(cwd: Path, ref: str) -> dict[str, Any] | None:
    """The logged NEW candidate whose id is or starts with `ref`."""
    for entry in read_log(cwd):
        if entry.get("verdict") == "new" and isinstance(entry.get("id"), str) and entry["id"].startswith(ref):
            return entry
    return None


def mark_accepted(cwd: Path, entry_id: str, verdict: str, *, at: str | None = None) -> None:
    append_log(cwd, [{"event": "accepted", "id": entry_id, "verdict": verdict, "at": at or today()}])
