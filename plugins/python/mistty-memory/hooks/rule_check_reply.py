"""rule-check-reply: send the turn back when the final reply breaks a checked rule.

Runs on post_agent. In a subagent (parent_session_id set) it allows at once,
per AGENTS.md: a retry there replaces the report the parent receives. In a
main session a breaking reply gets the post_agent retry, with a reason naming
the rule's subject and statement. When prose_judge is "shadow", unchecked prose
rules are judged against the reply after the deterministic check and logged to
shadow.jsonl only.

A broken check must never block a turn: every error exits 0 with no output.
"""

from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path
import signal
import sys
import traceback

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "_shared"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))

from config import prose_judge  # noqa: E402
from measures import record_rule_denial  # noqa: E402
from prose_judge import prose_shadow  # noqa: E402
from rule_check import breaking_reply, reason_for  # noqa: E402
from vibe_hook import parent_session_id, project_dir, read_event, respond  # noqa: E402


REGEX_TIMEOUT_SECONDS = 1.0


class RegexTimeout(TimeoutError):
    """A stored regex took too long; the hook fails open."""


@contextmanager
def regex_timeout():
    def expire(_signum, _frame):
        raise RegexTimeout()

    try:
        previous = signal.signal(signal.SIGALRM, expire)
        signal.setitimer(signal.ITIMER_REAL, REGEX_TIMEOUT_SECONDS)
    except (AttributeError, ValueError):
        yield
        return
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def main() -> None:
    event = read_event()
    if event.get("hook_event_name") != "post_agent" or parent_session_id(event):
        return
    reply = event.get("response_text")
    cwd = project_dir(event)
    if not isinstance(reply, str) or cwd is None:
        return
    broken = []
    try:
        with regex_timeout():
            broken = breaking_reply(cwd, reply)
    except TimeoutError:
        print(f"timeout: regex check exceeded {REGEX_TIMEOUT_SECONDS:g}s", file=sys.stderr)
    if broken:
        try:
            record_rule_denial(cwd, event.get("session_id"), [str(r.get("key") or r.get("subject") or "?") for r in broken])
        except Exception:  # noqa: BLE001 - a measure must never fail a turn
            traceback.print_exc(file=sys.stderr)
        respond({"decision": "deny", "reason": reason_for(broken)})
    try:
        if prose_judge() == "shadow":
            turn = event.get("turn_id") if isinstance(event.get("turn_id"), str) else event.get("session_id")
            turn_id = turn if isinstance(turn, str) and turn else "turn"
            prose_shadow(cwd, event.get("session_id"), reply, turn_id)
    except Exception:  # noqa: BLE001 - a shadow judge must never fail a turn
        traceback.print_exc(file=sys.stderr)


if __name__ == "__main__":
    try:
        main()
    except Exception:  # noqa: BLE001 - a rule check must never fail a turn
        traceback.print_exc(file=sys.stderr)
