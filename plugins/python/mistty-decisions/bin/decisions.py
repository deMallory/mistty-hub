"""List, ratify or reverse the decision lines of a session. Stdlib only.

    python3 bin/decisions.py [--session ID] [--yes] list [all]
    python3 bin/decisions.py [--session ID] [--yes] ratify <id>|all [note]
    python3 bin/decisions.py [--session ID] [--yes] reverse <id> [note]

Without --session, the session whose log changed last. A reversed line's undo
prompt reaches that session with your next message to it. An id may be quoted
by its first 8 chars. `ratify all` asks at a terminal unless --yes is passed.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from pathlib import Path
import sys

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))

from decision_store import (  # noqa: E402
    OPEN,
    REVERSED,
    DecisionLine,
    DecisionStore,
    load_store,
    newest_root,
    ratify_line,
    reverse_line,
    root_of,
    store_path,
    update,
    view,
)

USAGE = "usage: decisions.py [--session ID] list [all] | ratify <id>|all [note] | reverse <id> [note]"


def clock(created_at: str) -> str:
    try:
        return datetime.fromisoformat(created_at).astimezone().strftime("%H:%M")
    except ValueError:
        return "?"


def row(line: DecisionLine, root: str) -> str:
    session = f"{line.session_id} " if line.session_id != root else ""
    return f"{line.id} {session}[{line.kind}] {line.summary} ({line.author}, {clock(line.created_at)})"


def settled(line: DecisionLine) -> str:
    if line.verdict == REVERSED:
        return f" {line.verdict} undo:{line.undo_state}"
    return f" {line.verdict}"


def listing(store: DecisionStore, everything: bool, root: str) -> str:
    lines = view(store) if everything else [line for line in store.lines if line.verdict == OPEN]
    rows = [row(line, root) if line.verdict == OPEN else f"{row(line, root)}{settled(line)}" for line in lines]
    return "\n".join(rows) if rows else "No open decisions."


def resolve_or_refuse(store: DecisionStore, target: str) -> tuple[DecisionLine | None, str]:
    """The resolved line, or the refusal text for an ambiguous prefix."""
    line, ambiguous = store.resolve(target)
    if ambiguous:
        return None, f"Ambiguous id {target.upper()}: {', '.join(ambiguous)}."
    return line, ""


def ratify(target: str, note: str, yes: bool) -> Callable[[DecisionStore], str]:
    def change(store: DecisionStore) -> str:
        if target.lower() == "all":
            open_lines = [line for line in store.lines if line.verdict == OPEN]
            if not open_lines:
                return "No open decisions."
            if not yes and sys.stdin.isatty():
                try:
                    answer = input(f"Ratify all {len(open_lines)} open decisions? [y/N] ").strip().lower()
                except EOFError:
                    answer = ""
                if answer not in ("y", "yes"):
                    return "Aborted."
            for line in open_lines:
                ratify_line(line, note)
            return f"{len(open_lines)} {'decision' if len(open_lines) == 1 else 'decisions'} ratified."
        line, refusal = resolve_or_refuse(store, target)
        if refusal:
            return refusal
        if line is None or line.verdict not in (OPEN, REVERSED):
            return f"No open decision {target.upper()}."
        ratify_line(line, note)
        return f"{line.id} ratified."
    return change


def reverse(target: str, note: str) -> Callable[[DecisionStore], str]:
    def change(store: DecisionStore) -> str:
        line, refusal = resolve_or_refuse(store, target)
        if refusal:
            return refusal
        if line is None or (line.verdict != OPEN and line.undo_state != "pending"):
            return f"No open decision {target.upper()}."
        reverse_line(line, note)
        return f"{line.id} reversed. The session will be asked to undo it with your next message."
    return change


def main(argv: list[str]) -> int:
    session, yes, rest = None, False, list(argv)
    while rest and rest[0] in ("--session", "--yes"):
        if rest[0] == "--yes":
            yes = True
            rest = rest[1:]
        elif len(rest) >= 2:
            session, rest = rest[1], rest[2:]
        else:
            rest = rest[1:]
    root = root_of(session) if session else newest_root()
    if not rest:
        print(USAGE)
        return 2
    if root is None:
        print("No decision log yet.")
        return 1
    verb, args = rest[0].lower(), rest[1:]
    if verb == "list":
        print(listing(load_store(store_path(root))[0], args[:1] == ["all"], root))
        return 0
    if verb not in ("ratify", "reverse") or not args:
        print(USAGE)
        return 2
    note = " ".join(args[1:]).strip()
    change = ratify(args[0], note, yes) if verb == "ratify" else reverse(args[0], note)
    print(update(root, change))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
