"""pre_agent hook: pin worker terms to headless host sessions, never subagents.

Vibe runs pre_agent once per user message, in every agent when match is "*".
When the prompt mentions a worker term, the hook adds the rule as
additional_context, visible to the model only. A broken hook never blocks a
turn: every error exits 0 with no output.
"""

from __future__ import annotations

from pathlib import Path
import sys
import traceback

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "_shared"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))

from terms import RULE_TEXT, matches  # noqa: E402
from vibe_hook import read_event, respond  # noqa: E402


def main() -> None:
    event = read_event()
    if event.get("hook_event_name") != "pre_agent":
        return
    prompt = event.get("prompt")
    if not isinstance(prompt, str) or not matches(prompt):
        return
    respond({"hook_specific_output": {"additional_context": RULE_TEXT}})


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc(file=sys.stderr)
