"""Run every shared server fixture through the real MCP server, one subprocess each.

Fixtures live in plugins/fixtures/mistty-gates/server/ so the TypeScript twin runs
the same inputs: {state, session_folder, input, expect}, where state names a file
under plugins/fixtures/mistty-gates/state/ (null means no state file),
session_folder (default true) says whether the banner's session-folder file
exists, and input holds JSON-RPC requests sent on stdin, one per line.
Placeholders /repo and /vibe-home stand for the per-test temp repo and VIBE_HOME
and are substituted before the run.

Every case writes the session folder under the temp VIBE_HOME's
mistty-hub/gates/ (since Vibe 3.2.0 ${PLUGIN_DATA} belongs to the installed
plugin, not to a session) and runs the server with cwd set to a different
temp dir, proving the server never reads its process cwd. The banner case
runs the real banner hook and checks it recorded the session folder.

Run from the hub root: python3 -m unittest discover -s plugins/python/mistty-gates/tests
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

PLUGIN = Path(__file__).resolve().parents[1]
SERVER = PLUGIN / "mcp" / "server.py"
BANNER = PLUGIN / "hooks" / "banner.py"
FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "mistty-gates"
sys.path.insert(0, str(PLUGIN / "hooks"))

import gates  # noqa: E402


def mode_reply(request_id: int, mode: str, reason: str = "") -> dict[str, object]:
    result: dict[str, object] = {"mode": mode}
    if reason:
        result["reason"] = reason
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "result": {
            "content": [{"type": "text", "text": json.dumps(result)}],
            "structuredContent": result,
        },
    }


CALL = {"id": 1, "method": "tools/call", "params": {"name": "mistty_mode", "arguments": {}}}


class ServerFixtures(unittest.TestCase):
    def setUp(self) -> None:
        self._dir = tempfile.TemporaryDirectory()
        root = Path(self._dir.name)
        self.home = root / "vibe-home"
        self.repo = root / "repo"
        self.other_cwd = root / "other-cwd"
        (self.repo / "src").mkdir(parents=True)
        self.other_cwd.mkdir()
        self._env = os.environ.get("VIBE_HOME")
        os.environ["VIBE_HOME"] = str(self.home)

    def tearDown(self) -> None:
        if self._env is None:
            os.environ.pop("VIBE_HOME", None)
        else:
            os.environ["VIBE_HOME"] = self._env
        self._dir.cleanup()

    def write_state(self, state: str | None) -> None:
        if state is None:
            return
        project = gates.project_key(self.repo)
        state_file = gates.state_path(project)
        content = (FIXTURES / "state" / f"{state}.json").read_text(encoding="utf-8")
        content = content.replace("/repo", str(project))
        state_file.parent.mkdir(parents=True, exist_ok=True)
        state_file.write_text(content, encoding="utf-8")

    def write_session_folder(self) -> None:
        target = self.home / "mistty-hub" / "gates" / "session-folder"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(str(self.repo), encoding="utf-8")

    def server_env(self) -> dict[str, str]:
        return {**os.environ, "VIBE_HOME": str(self.home)}

    def run_requests(self, requests: list[dict[str, object]]) -> tuple[subprocess.CompletedProcess[str], list[dict[str, object]]]:
        stdin = "".join(json.dumps({"jsonrpc": "2.0", **request}) + "\n" for request in requests)
        # cwd is a different temp dir on purpose: the server must ignore it.
        done = subprocess.run(
            [sys.executable, str(SERVER)],
            input=stdin,
            capture_output=True,
            text=True,
            check=False,
            env=self.server_env(),
            cwd=self.other_cwd,
        )
        replies = [json.loads(line) for line in done.stdout.splitlines() if line.strip()]
        return done, replies

    def check(self, state: str | None, requests: list[dict[str, object]], expect: dict[str, object], session_folder: bool = True) -> None:
        self.write_state(state)
        if session_folder:
            self.write_session_folder()
        done, replies = self.run_requests(requests)
        self.assertEqual(expect["exit_code"], done.returncode, f"stderr: {done.stderr}")
        self.assertEqual(expect["replies"], replies)

    def run_fixture(self, path: Path) -> None:
        fixture = json.loads(path.read_text(encoding="utf-8"))
        self.check(fixture["state"], fixture["input"], fixture["expect"], fixture.get("session_folder", True))

    def test_call_reports_mode(self) -> None:
        self.check("work", [CALL], {"exit_code": 0, "replies": [mode_reply(1, "work")]})

    def test_call_off(self) -> None:
        self.check(None, [CALL], {"exit_code": 0, "replies": [mode_reply(1, "off")]})

    def test_call_unknown_without_session_folder(self) -> None:
        self.check(
            "work",
            [CALL],
            {"exit_code": 0, "replies": [mode_reply(1, "unknown", "no session folder recorded yet; the mode banner writes it on the first turn")]},
            session_folder=False,
        )

    def test_call_ignores_arguments(self) -> None:
        # Read-only proof: arguments naming another mode change nothing.
        request = {"id": 1, "method": "tools/call", "params": {"name": "mistty_mode", "arguments": {"mode": "off"}}}
        self.check("work", [request], {"exit_code": 0, "replies": [mode_reply(1, "work")]})

    def test_banner_records_session_folder(self) -> None:
        self.write_state("work")
        event = {"hook_event_name": "pre_agent", "cwd": str(self.repo)}
        done = subprocess.run(
            [sys.executable, str(BANNER)],
            input=json.dumps(event),
            capture_output=True,
            text=True,
            check=False,
            env=self.server_env(),
            cwd=self.other_cwd,
        )
        self.assertEqual(0, done.returncode, f"stderr: {done.stderr}")
        recorded = (self.home / "mistty-hub" / "gates" / "session-folder").read_text(encoding="utf-8")
        self.assertEqual(str(self.repo), recorded)
        reply = json.loads(done.stdout) if done.stdout.strip() else None
        self.assertIn("mode work", reply["hook_specific_output"]["additional_context"])


def _make_test(path: Path):
    def test(self: ServerFixtures) -> None:
        self.run_fixture(path)

    test.__name__ = f"test_{path.stem}"
    test.__doc__ = f"server fixture {path.name}"
    return test


for _fixture in sorted((FIXTURES / "server").glob("*.json")):
    setattr(ServerFixtures, f"test_{_fixture.stem}", _make_test(_fixture))


if __name__ == "__main__":
    unittest.main()
