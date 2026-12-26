"""Recall: add the memory records that match the user's message as context.

Runs on pre_agent in main sessions. The repo's and the user's global records
are ranked against the prompt with BM25, and the best few go to the model as
additional context after the message. That context stays in the conversation,
so a record given once in a session is not given again: the hashes already
sent are kept per session under the memory folder.

A broken recall must never block a turn: every error exits 0 with no output.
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
from memory_store import Store, recall_text  # noqa: E402
from session_recall import load_sent, save_sent, sent_path  # noqa: E402
from vibe_hook import parent_session_id, project_dir, read_event, respond  # noqa: E402


def main() -> None:
    event = read_event()
    if event.get("hook_event_name") != "pre_agent" or parent_session_id(event):
        return
    prompt = event.get("prompt")
    cwd = project_dir(event)
    if not isinstance(prompt, str) or not prompt.strip() or cwd is None:
        return
    records = Store.for_scope("repo", cwd).current() + Store.for_scope("global", cwd).current()
    session = event.get("session_id")
    path = sent_path(session) if isinstance(session, str) and session else None
    sent = load_sent(path) if path else set()
    text, hashes = recall_text(prompt, records, sent)
    if text is None:
        return
    if path:
        save_sent(path, sent | set(hashes))
    try:
        record_recall(cwd, event.get("session_id"), len(hashes))
    except Exception:  # noqa: BLE001 - a measure must never fail a turn
        traceback.print_exc(file=sys.stderr)
    respond({"hook_specific_output": {"additional_context": text}})


if __name__ == "__main__":
    try:
        main()
    except Exception:  # noqa: BLE001 - a recall must never fail a turn
        traceback.print_exc(file=sys.stderr)
