"""Run every shared ledger fixture through the real hook, one subprocess per step.

Fixtures live in plugins/fixtures/mistty-ledger/ so the TypeScript twin runs
the same inputs. Each *.json holds {config?, env?, journal?, state_text?,
replies?, steps}. A fake OpenAI-compatible chat server answers by prompt
needle and records each request; "<server>" stands for its url and
"<closed>" for a local url nothing listens on, in config and env.
"<transcript>" in an event stands for the session folder the journal is
written to. Each step expects the exit code, the exact stdout, the exact
state file text (null when no file may exist) and the requests the server
saw during the step.

Run from the hub root: python3 -m unittest discover -s plugins/python/mistty-ledger/tests
"""

from __future__ import annotations

import http.server
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
from typing import Any, ClassVar
import unittest

PLUGIN = Path(__file__).resolve().parents[1]
HOOK = PLUGIN / "hooks" / "ledger_turn.py"
FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "mistty-ledger"


class FakeChat(http.server.BaseHTTPRequestHandler):
    """Replies by prompt needle; records (model, Authorization, prompt)."""

    replies: ClassVar[list[dict[str, Any]]] = []
    seen: ClassVar[list[dict[str, Any]]] = []

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length).decode("utf-8"))
        prompt = body["messages"][0]["content"]
        type(self).seen.append({
            "model": body.get("model"),
            "authorization": self.headers.get("Authorization"),
            "prompt": prompt,
        })
        reply = next(
            (r for r in type(self).replies if r["needle"] in prompt),
            {"content": "not json"},
        )
        payload = json.dumps({
            "choices": [{"message": {"role": "assistant", "content": reply["content"]}}]
        }).encode("utf-8")
        self.send_response(reply.get("status", 200))
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *args: object) -> None:
        pass


def closed_url() -> str:
    """A local url nothing listens on, so a request to it is refused."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    return f"http://127.0.0.1:{port}/v1/chat/completions"


def substitute(value: Any, table: dict[str, str]) -> Any:
    """Replaces every placeholder in every string of a decoded JSON value."""
    if isinstance(value, str):
        for old, new in table.items():
            value = value.replace(old, new)
        return value
    if isinstance(value, list):
        return [substitute(item, table) for item in value]
    if isinstance(value, dict):
        return {key: substitute(item, table) for key, item in value.items()}
    return value


def seen_view(seen: dict[str, Any], expected: dict[str, Any]) -> dict[str, Any]:
    """The recorded request, with the prompt only when the fixture pins it."""
    view = {"model": seen["model"], "authorization": seen["authorization"]}
    if "prompt" in expected:
        view["prompt"] = seen["prompt"]
    return view


class LedgerFixtures(unittest.TestCase):
    def setUp(self) -> None:
        self._dir = tempfile.TemporaryDirectory()
        self.addCleanup(self._dir.cleanup)
        self.root = Path(self._dir.name)
        FakeChat.replies = []
        FakeChat.seen = []
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeChat)
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/v1/chat/completions"

    def run_fixture(self, path: Path) -> None:
        home = self.root / "vibe-home"
        store = home / "mistty-hub" / "mistty-ledger"
        session = self.root / "session"
        table = {"<server>": self.url, "<closed>": closed_url(), "<transcript>": str(session)}
        fixture = substitute(json.loads(path.read_text(encoding="utf-8")), table)

        env = {
            key: value
            for key, value in os.environ.items()
            if key not in {"MISTTY_LEDGER_URL", "PLUGIN_DATA"}
        }
        env["VIBE_HOME"] = str(home)
        env["VIBE_TEST_DISABLE_KEYRING"] = "1"
        env.update(fixture.get("env", {}))

        store.mkdir(parents=True)
        if "config" in fixture:
            (store / "config.json").write_text(json.dumps(fixture["config"]), encoding="utf-8")
        journal = session / "journal"
        journal.mkdir(parents=True)
        record = {
            "type": "projection_advanced",
            "payload": {"snapshot": {"history": {"entries": fixture.get("journal", [])}}},
        }
        (journal / "0000000000000001.jsonl").write_text(json.dumps(record) + "\n", encoding="utf-8")
        state_file = store / "sessions" / "s1.json"
        if "state_text" in fixture:
            state_file.parent.mkdir(parents=True)
            state_file.write_text(fixture["state_text"], encoding="utf-8")
        FakeChat.replies = fixture.get("replies", [])

        for number, step in enumerate(fixture["steps"], start=1):
            where = f"{path.name} step {number}"
            FakeChat.seen = []
            raw = step.get("raw")
            done = subprocess.run(
                [sys.executable, str(HOOK)],
                input=raw if isinstance(raw, str) else json.dumps(step["event"]),
                capture_output=True,
                text=True,
                env=env,
                check=False,
            )
            expect = step["expect"]
            self.assertEqual(expect["exit_code"], done.returncode, f"{where}: {done.stderr}")
            self.assertEqual(expect["stdout"], done.stdout, where)
            state_text = (
                state_file.read_text(encoding="utf-8") if state_file.exists() else None
            )
            self.assertEqual(expect["state_text"], state_text, where)
            requests = expect["requests"]
            seen = [
                seen_view(item, requests[index] if index < len(requests) else {})
                for index, item in enumerate(FakeChat.seen)
            ]
            self.assertEqual(requests, seen, where)


def _make_test(path: Path):
    def test(self: LedgerFixtures) -> None:
        self.run_fixture(path)

    test.__name__ = f"test_{path.stem}"
    test.__doc__ = f"ledger fixture {path.name}"
    return test


for _fixture in sorted(FIXTURES.glob("*.json")):
    setattr(LedgerFixtures, f"test_{_fixture.stem.replace('-', '_')}", _make_test(_fixture))


if __name__ == "__main__":
    unittest.main()
