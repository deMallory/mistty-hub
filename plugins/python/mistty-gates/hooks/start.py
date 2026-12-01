"""session_start hook: start a never-configured folder in the default mode.

The folder comes from the event's cwd, never the process cwd. Silent always:
no stdout, exit 0, so a hook error never blocks a session start.
"""

from __future__ import annotations

from pathlib import Path
import sys

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

sys.path.insert(0, str(Path(__file__).resolve().parent))

import gates  # noqa: E402 - hooks run as scripts after the sys.path insert
from vibe_hook import project_dir, read_event  # noqa: E402 - hooks run as scripts after the sys.path insert


def main() -> None:
    try:
        folder = project_dir(read_event())
        if folder is not None:
            gates.ensure_default(folder)
    except Exception:  # noqa: BLE001 - any error fails open with no output
        pass


if __name__ == "__main__":
    main()
