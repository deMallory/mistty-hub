"""The theme_patcher tools, as a stdio MCP server. Stdlib only.

Vibe starts one server per session and injects PLUGIN_ROOT. The tools wrap
lib/patcher.py: list_themes reads the compiled theme table of the installed
vibe-rs, patch_theme overwrites one built-in row with a bundled theme, and
restore_themes puts the backup back. The model sees the tools as
mcp_theme_patcher.<tool>.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
from typing import Any

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

ROOT = Path(os.environ.get("PLUGIN_ROOT") or Path(__file__).resolve().parent.parent)
sys.path.insert(0, str(ROOT / "lib"))

import patcher  # noqa: E402

TOOLS = [
    {
        "name": "list_themes",
        "description": (
            "List the theme table compiled into the installed vibe-rs binary: "
            "each entry has name (padding stripped), stored (raw bytes as stored, "
            "with \\u0001 padding), dark, and the 19 slot colors as hex."
        ),
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "patch_theme",
        "description": (
            "Overwrite one built-in theme row in vibe-rs with a bundled theme. "
            "theme is a key of lib/themes.json (al-paper, al-pit, amber, "
            "amber-dark); victim is a current theme name from list_themes. The "
            "name is padded with U+0001 to the victim's exact byte length, so no "
            "pointer changes and a running Vibe resolves the new name. Backs up "
            "the binary once, re-signs ad hoc, and launch-checks it. Restart Vibe "
            "for the colors to repaint."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "theme": {"type": "string", "enum": ["al-paper", "al-pit", "amber", "amber-dark"]},
                "victim": {"type": "string", "description": "Current built-in theme to overwrite."},
            },
            "required": ["theme", "victim"],
        },
    },
    {
        "name": "restore_themes",
        "description": "Restore vibe-rs from the backup the first patch wrote.",
        "inputSchema": {"type": "object", "properties": {}},
    },
]


def run_patcher(argv: list[str]) -> dict[str, Any]:
    proc = subprocess.run(
        [sys.executable, str(ROOT / "lib" / "patcher.py"), *argv],
        capture_output=True, text=True,
    )
    return {"exit": proc.returncode, "stdout": proc.stdout.strip(),
            "stderr": proc.stderr.strip()}


def call(params: dict[str, Any]) -> dict[str, Any]:
    name = params.get("name")
    args = params.get("arguments") or {}
    if name == "list_themes":
        result = run_patcher(["--list"])
        if result["exit"] != 0:
            return error_result(result["stderr"] or result["stdout"])
        rows = json.loads(result["stdout"])
        return ok({"themes": rows, "count": len(rows)})
    if name == "patch_theme":
        result = run_patcher(["--apply", args.get("theme", ""), "--victim", args.get("victim", "")])
        if result["exit"] != 0:
            return error_result(result["stderr"] or result["stdout"])
        return ok({"applied": result["stdout"]})
    if name == "restore_themes":
        result = run_patcher(["--restore"])
        if result["exit"] != 0:
            return error_result(result["stderr"] or result["stdout"])
        return ok({"restored": result["stdout"]})
    return error_result(f"Unknown tool {name!r}.")


def ok(result: Any) -> dict[str, Any]:
    return {"content": [{"type": "text", "text": json.dumps(result)}],
            "structuredContent": result}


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
                "serverInfo": {"name": "mistty-theme-patcher", "version": "0.1.0"},
            }
        case "tools/list":
            result = {"tools": TOOLS}
        case "tools/call":
            return {"jsonrpc": "2.0", "id": request_id, "result": call(params)}
        case "ping":
            result = {}
        case _:
            return {
                "jsonrpc": "2.0", "id": request_id,
                "error": {"code": -32601, "message": f"Unknown method {method!r}"},
            }
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        response = handle(json.loads(line))
        if response is not None:
            sys.stdout.write(json.dumps(response) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
