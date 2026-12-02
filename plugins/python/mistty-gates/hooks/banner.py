"""pre_agent hook: tell the model the mode and the gate it waits on.

Silent when the gate is off, so the plugin costs nothing in a folder with no mode.

It also records the session folder to <VIBE_HOME>/mistty-hub/gates/session-folder,
so the mistty_mode MCP server (which runs in the plugin's read-only copy and gets
no cwd) reads the state for the folder this session works in. ${PLUGIN_DATA} cannot
carry it since Vibe 3.2.0: it belongs to the installed plugin, not to a session.
Best effort only: the banner output never changes because of it.
"""

from __future__ import annotations

import os
from pathlib import Path
import sys
import tempfile

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

sys.path.insert(0, str(Path(__file__).resolve().parent))

import gates  # noqa: E402
from vibe_hook import project_dir, read_event, respond  # noqa: E402


def record_session_folder(folder: Path) -> None:
    """Write the session folder where the MCP server reads it. Never raises."""
    try:
        target = gates.state_dir() / "session-folder"
        target.parent.mkdir(parents=True, exist_ok=True)
        # Write then rename, so the server never reads half a path.
        with tempfile.NamedTemporaryFile(
            "w", dir=target.parent, suffix=".tmp", delete=False, encoding="utf-8"
        ) as handle:
            handle.write(str(folder))
        os.replace(handle.name, target)
    except OSError:
        pass


def main() -> None:
    folder = project_dir(read_event())
    if folder is not None:
        record_session_folder(folder)
    state = gates.load(folder) if folder is not None else None
    if state is not None:
        respond({"hook_specific_output": {"additional_context": gates.banner(state)}})


if __name__ == "__main__":
    main()
