"""Capture: score the user's prompt for facts worth keeping and log candidates.

Runs on pre_agent in main sessions, because that event carries the prompt; a
subagent turn is skipped. Each sentence of the prompt that matches a signal
(remember, a correction verb, a rule shape, a quoted path or a URL) becomes a
candidate and runs the dedup ladder against the live records. Candidates
append to candidates.jsonl next to the repo's store; the store itself is never
written here. The user confirms one with the CLI's accept, which goes through
the add path.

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

from capture import append_log, score_turn  # noqa: E402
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
        append_log(cwd, entries)


if __name__ == "__main__":
    try:
        main()
    except Exception:  # noqa: BLE001 - a capture must never fail a turn
        traceback.print_exc(file=sys.stderr)
