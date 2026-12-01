"""The `mistty_mode` tool, as a stdio MCP server. Stdlib only.

Vibe runs a plugin's MCP server in the session's read-only copy of the plugin
and gives it nothing about the session but PLUGIN_DATA
(`.../plugins/data/<session_id>/<plugin>`). The mode-banner hook therefore
writes the session folder to $PLUGIN_DATA/session-folder on every pre_agent
turn, and this server reads that file: it loads the gate state for that folder
and answers with the mode the gate hook enforces there. No state file means
off; no session folder yet means unknown, never off. The server has no code
path that writes state, so the model cannot open its own gate through it. The
model sees the tool as `mcp_gates.mistty_mode`.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import sys
from typing import Any

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "hooks"))

import gates  # noqa: E402 - the server runs as a script after the sys.path insert

DESCRIPTION = (Path(__file__).resolve().parent / "mode.md").read_text(encoding="utf-8").strip()

TOOL = {
    "name": "mistty_mode",
    "description": DESCRIPTION,
    "inputSchema": {"type": "object", "properties": {}},
}


def session_folder() -> Path | None:
    """The folder the mode-banner hook recorded for this session, or None."""
    data = os.environ.get("PLUGIN_DATA")
    if not data:
        return None
    try:
        text = (Path(data) / "session-folder").read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return Path(text) if text else None


def call(params: dict[str, Any]) -> dict[str, Any]:
    if params.get("name") != TOOL["name"]:
        return error_result(f"Unknown tool {params.get('name')!r}.")
    # Arguments are ignored on purpose: the tool takes none and never sets a mode.
    folder = session_folder()
    if folder is None:
        result = {"mode": "unknown", "reason": "no session folder recorded yet; the mode banner writes it on the first turn"}
    else:
        state = gates.load(folder)
        result = {"mode": str(state.mode) if state is not None else "off"}
    return {"content": [{"type": "text", "text": json.dumps(result)}], "structuredContent": result}


def error_result(text: str) -> dict[str, Any]:
    return {"content": [{"type": "text", "text": text}], "isError": True}


def handle(request: dict[str, Any]) -> dict[str, Any] | None:
    method, request_id = request.get("method"), request.get("id")
    if request_id is None:
        return None
    params = request.get("params") or {}
    match method:
        case "initialize":
            result: dict[str, Any] = {
                "protocolVersion": params.get("protocolVersion", "2025-06-18"),
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "mistty-gates", "version": "0.1.0"},
            }
        case "tools/list":
            result = {"tools": [TOOL]}
        case "tools/call":
            result = call(params)
        case "ping":
            result = {}
        case _:
            return {"jsonrpc": "2.0", "id": request_id, "error": {"code": -32601, "message": f"Unknown method {method}"}}
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def main() -> None:
    for line in sys.stdin:
        try:
            request = json.loads(line)
        except ValueError:
            continue
        if not isinstance(request, dict):
            continue
        reply = handle(request)
        if reply is not None:
            sys.stdout.write(json.dumps(reply) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
