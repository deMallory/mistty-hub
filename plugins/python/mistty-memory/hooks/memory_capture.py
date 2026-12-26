"""Capture: score the user's prompt for facts worth keeping and log candidates.

Runs on pre_agent in main sessions, because that event carries the prompt; a
subagent turn is skipped. Each sentence of the prompt that matches a signal
(remember, a correction verb, a rule shape, a quoted path or a URL) becomes a
candidate and runs the dedup ladder against the live records. With
capture_auto_write on (the default) each candidate goes through Store.admit
and is logged with its action and verdict; with it off candidates wait for the
CLI's accept, which still works for legacy candidates. A summary measure event
is appended to measures.jsonl, never the prompt text.

A broken capture must never block a turn: every error exits 0 with no output,
and nothing ever goes to stdout, since a pre_agent stdout could reach the model.
"""

from __future__ import annotations

from pathlib import Path
import sys
import traceback

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "_shared"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))

from capture import append_log, apply_candidates, score_turn  # noqa: E402
from capture_classifier import capture_shadow  # noqa: E402
from config import capture_auto_write, capture_classifier, dedup_judge  # noqa: E402
from dedup_judge import dedup_shadow  # noqa: E402
from measures import record_capture  # noqa: E402
from memory_store import Store  # noqa: E402
from vibe_hook import parent_session_id, project_dir, read_event  # noqa: E402


def main() -> None:
    event = read_event()
    if event.get("hook_event_name") != "pre_agent" or parent_session_id(event):
        return
    prompt = event.get("prompt")
    cwd = project_dir(event)
    if not isinstance(prompt, str) or not prompt.strip() or cwd is None:
        return
    turn_id = event.get("turn_id") if isinstance(event.get("turn_id"), str) else event.get("session_id")
    if not isinstance(turn_id, str) or not turn_id:
        turn_id = "turn"
    live = Store.for_scope("repo", cwd).records() + Store.for_scope("global", cwd).records()
    entries = score_turn(prompt, live, turn_id)
    if entries:
        auto_write = capture_auto_write()
        apply_candidates(cwd, entries, auto_write=auto_write)
        append_log(cwd, entries)
        record_capture(cwd, event.get("session_id"), entries, auto_write=auto_write)
    if capture_classifier() == "shadow":
        try:
            capture_shadow(cwd, event.get("session_id"), prompt, turn_id)
        except Exception:  # noqa: BLE001 - a shadow pass must never fail a turn
            traceback.print_exc(file=sys.stderr)
    if dedup_judge() == "shadow":
        try:
            dedup_shadow(cwd, event.get("session_id"), entries, live, turn_id)
        except Exception:  # noqa: BLE001 - a shadow pass must never fail a turn
            traceback.print_exc(file=sys.stderr)


if __name__ == "__main__":
    try:
        main()
    except Exception:  # noqa: BLE001 - a capture must never fail a turn
        traceback.print_exc(file=sys.stderr)
