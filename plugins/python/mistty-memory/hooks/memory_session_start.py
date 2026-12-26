"""Session start: add the current repo and global rules as context.

Runs on session_start in main sessions. The repo's and the user's global current
rule records go to the model as additional context, ordered by seen_count and
capped at 60 rules, 200 lines and 40,000 characters. The hashes share the
per-session sent file with pre_agent recall, so no rule is given twice.

A broken session start must never block a session: every error exits 0.
"""

from __future__ import annotations

from pathlib import Path
import sys
import traceback

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "_shared"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))

from measures import record_recall  # noqa: E402
from memory_store import Store  # noqa: E402
from session_recall import load_sent, save_sent, sent_path, session_start_text  # noqa: E402
from vibe_hook import parent_session_id, project_dir, read_event, respond  # noqa: E402


def main() -> None:
    event = read_event()
    if event.get("hook_event_name") != "session_start" or parent_session_id(event):
        return
    cwd = project_dir(event)
    if cwd is None:
        return
    records = Store.for_scope("repo", cwd).current() + Store.for_scope("global", cwd).current()
    session = event.get("session_id")
    path = sent_path(session) if isinstance(session, str) and session else None
    sent = load_sent(path) if path else set()
    text, hashes = session_start_text(records, sent)
    if text is None:
        return
    if path:
        save_sent(path, sent | set(hashes))
    try:
        record_recall(cwd, event.get("session_id"), len(hashes))
    except Exception:  # noqa: BLE001 - a measure must never fail a session
        traceback.print_exc(file=sys.stderr)
    respond({"hook_specific_output": {"additional_context": text}})


if __name__ == "__main__":
    try:
        main()
    except Exception:  # noqa: BLE001 - session-start recall must never fail a session
        traceback.print_exc(file=sys.stderr)
