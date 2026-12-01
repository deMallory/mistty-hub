"""Run every shared start fixture through the real session_start hook, one subprocess each.

Fixtures live in plugins/fixtures/mistty-gates/start/ so the TypeScript twin
runs the same inputs: {state, event, expect}, with /repo and /vibe-home
placeholders standing for the per-test temp repo and VIBE_HOME. expect also
names the state file after the run: a state fixture name, "damaged" for the
untouched broken file, or null when no state file may exist.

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
START = PLUGIN / "hooks" / "start.py"
FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "mistty-gates"
sys.path.insert(0, str(PLUGIN / "hooks"))

import gates  # noqa: E402


class StartCase(unittest.TestCase):
    def setUp(self) -> None:
        self._dir = tempfile.TemporaryDirectory()
        root = Path(self._dir.name)
        self.home = root / "vibe-home"
        self.repo = root / "repo"
        (self.repo / "src").mkdir(parents=True)
        self._env = os.environ.get("VIBE_HOME")
        os.environ["VIBE_HOME"] = str(self.home)

    def tearDown(self) -> None:
        if self._env is None:
            os.environ.pop("VIBE_HOME", None)
        else:
            os.environ["VIBE_HOME"] = self._env
        self._dir.cleanup()

    def write_state(self, state: object) -> Path:
        project = gates.project_key(self.repo)
        state_file = gates.state_path(project)
        if state == "damaged":
            state_file.parent.mkdir(parents=True, exist_ok=True)
            state_file.write_text("{not json", encoding="utf-8")
        elif state == "off":
            gates.remove(self.repo)
        elif state is not None:
            content = (FIXTURES / "state" / f"{state}.json").read_text(encoding="utf-8")
            content = content.replace("/repo", str(project))
            state_file.parent.mkdir(parents=True, exist_ok=True)
            state_file.write_text(content, encoding="utf-8")
        return state_file

    def run_start(self, event: dict[str, object]) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, str(START)],
            input=json.dumps(event),
            capture_output=True,
            text=True,
            check=False,
            env={**os.environ, "VIBE_HOME": str(self.home)},
        )

    def start_event(self) -> dict[str, object]:
        return {
            "session_id": "s1",
            "cwd": str(self.repo),
            "parent_session_id": None,
            "hook_event_name": "session_start",
            "source": "startup",
        }


class StartFixtures(StartCase):
    def run_fixture(self, path: Path) -> None:
        fixture = json.loads(path.read_text(encoding="utf-8"))
        event_text = json.dumps(fixture["event"])
        event_text = event_text.replace("/vibe-home", str(self.home))
        event_text = event_text.replace("/repo", str(self.repo))
        event = json.loads(event_text)

        state_file = self.write_state(fixture["state"])

        done = self.run_start(event)
        expect = fixture["expect"]
        self.assertEqual(expect["exit_code"], done.returncode, path.name)
        reply = json.loads(done.stdout) if done.stdout.strip() else None
        self.assertEqual(expect["reply"], reply, path.name)

        want = expect["state_file"]
        if want is None:
            self.assertFalse(state_file.exists(), path.name)
        elif want == "damaged":
            self.assertEqual("{not json", state_file.read_text(encoding="utf-8"), path.name)
        else:
            expected = json.loads(
                (FIXTURES / "state" / f"{want}.json")
                .read_text(encoding="utf-8")
                .replace("/repo", str(gates.project_key(self.repo)))
            )
            self.assertEqual(
                expected, json.loads(state_file.read_text(encoding="utf-8")), path.name
            )


def _make_test(path: Path):
    def test(self: StartFixtures) -> None:
        self.run_fixture(path)

    test.__name__ = f"test_{path.stem}"
    test.__doc__ = f"start fixture {path.name}"
    return test


for _fixture in sorted((FIXTURES / "start").glob("*.json")):
    setattr(StartFixtures, f"test_{_fixture.stem}", _make_test(_fixture))


class StartHook(StartCase):
    def test_off_then_start_keeps_off(self) -> None:
        state_file = self.write_state("off")
        marker = state_file.read_text(encoding="utf-8")
        done = self.run_start(self.start_event())
        self.assertEqual(0, done.returncode)
        self.assertEqual("", done.stdout)
        self.assertEqual(marker, state_file.read_text(encoding="utf-8"))
        self.assertIsNone(gates.load(self.repo))

    def test_damaged_file_is_kept(self) -> None:
        state_file = self.write_state("damaged")
        done = self.run_start(self.start_event())
        self.assertEqual(0, done.returncode)
        self.assertEqual("", done.stdout)
        self.assertEqual("{not json", state_file.read_text(encoding="utf-8"))
        state = gates.load(self.repo)
        self.assertIsNotNone(state)
        self.assertEqual(gates.Mode.REVIEW, state.mode)

    def test_marker_loads_as_none(self) -> None:
        self.write_state("off")
        self.assertIsNone(gates.load(self.repo))


if __name__ == "__main__":
    unittest.main()
