"""Worker-term triggers and the rule the hook injects."""

from __future__ import annotations

import re

# "worker", "workers", "headless" (alone or as "headless workers"), "lite worker",
# "lite workers". Case-insensitive, word-boundaried.
TRIGGER = re.compile(r"\b(?:lite\s+workers?|headless(?:\s+workers?)?|workers?)\b", re.IGNORECASE)

RULE_TEXT = """\
Worker terms in this session (owner rule, 2026-12-16): "workers", "headless" and
"lite workers" mean headless sessions in a `mistty workers` host: no pane, no
TUI, steered only with list_sessions, send_to_session and read_session, sometimes
from another pane. "Lite workers" means a fresh host on the same worker model,
started when the current ones fill their context. Subagents (parent_session_id
set) are not workers; call them subagents."""


def matches(text: str) -> bool:
    """True when the prompt uses a worker term."""
    return bool(TRIGGER.search(text))
