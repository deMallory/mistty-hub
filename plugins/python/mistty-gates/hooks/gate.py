"""pre_tool hook: refuse an edit, a secret or a staged conflict marker the mode forbids.

It runs for every tool and in subagents too: a child session works in the same
folder, so it reads the same state and meets the same gate.

A crash denies when a mode other than dev is on, and allows otherwise. Vibe's
`strict` key is not set: it would also deny every call on a timeout with the
gate off.
"""

from __future__ import annotations

from pathlib import Path
import sys

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

sys.path.insert(0, str(Path(__file__).resolve().parent))

import gates  # noqa: E402 - hooks run as scripts after the sys.path insert
from edit_detect import read_call  # noqa: E402 - hooks run as scripts after the sys.path insert
from vibe_hook import read_event, respond  # noqa: E402 - hooks run as scripts after the sys.path insert


def main() -> None:
    event: dict[str, object] = {}
    try:
        event = read_event()
        call = read_call(event)
        if call is None:
            return
        reason = gates.decide(gates.load(call.cwd), call)
    except Exception as error:  # noqa: BLE001 - any crash must not fail open
        reason = crash_reason(event, error)
    if reason is not None:
        respond({"decision": "deny", "reason": reason})


def crash_reason(event: dict[str, object], error: Exception) -> str | None:
    reason = f"Refused: the gate failed on this call ({type(error).__name__})."
    cwd = event.get("cwd")
    if not isinstance(cwd, str) or not cwd:
        return None
    try:
        state = gates.load(Path(cwd))
    except Exception:  # noqa: BLE001
        return reason
    if state is None or state.mode == "dev":
        return None
    return reason


if __name__ == "__main__":
    main()
