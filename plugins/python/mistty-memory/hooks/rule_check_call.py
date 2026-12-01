"""rule-check-call: deny a tool call that breaks a checked rule.

Runs on pre_tool for every tool, subagents included. tool_pattern rules test
the leaf tool name plus its JSON input; path_glob rules test the input fields
path, file_path and file with fnmatch. A match means the rule broke: deny, and
the reason names the rule's subject and statement.

A broken check must never block a call: every error exits 0 with no output.
"""

from __future__ import annotations

from pathlib import Path
import sys
import traceback

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "_shared"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))

from rule_check import breaking_call, reason_for  # noqa: E402
from vibe_hook import leaf_tool_name, project_dir, read_event, respond  # noqa: E402


def main() -> None:
    event = read_event()
    if event.get("hook_event_name") != "pre_tool":
        return
    cwd = project_dir(event)
    if cwd is None:
        return
    leaf = leaf_tool_name(event) or ""
    broken = breaking_call(cwd, leaf, event.get("tool_input"))
    if broken:
        respond({"decision": "deny", "reason": reason_for(broken)})


if __name__ == "__main__":
    try:
        main()
    except Exception:  # noqa: BLE001 - a rule check must never fail a turn
        traceback.print_exc(file=sys.stderr)
