"""Run every shared style fixture through the real hook, one subprocess each.

Fixtures live in plugins/fixtures/mistty-style/ so the TypeScript twin runs the
same inputs: each file holds {event or input, expect}, where expect.reply may
carry the placeholder <reminder> for the hook's REMINDER text.

Run from the hub root: python3 -m unittest discover -s plugins/python/mistty-style/tests
"""

from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
import unittest

PLUGIN = Path(__file__).resolve().parents[1]
HOOK = PLUGIN / "hooks" / "style_reminder.py"
FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "mistty-style"
sys.path.insert(0, str(PLUGIN / "hooks"))

import style_reminder  # noqa: E402


def substitute(value: object) -> object:
    if isinstance(value, str):
        return value.replace("<reminder>", style_reminder.REMINDER)
    if isinstance(value, list):
        return [substitute(item) for item in value]
    if isinstance(value, dict):
        return {key: substitute(item) for key, item in value.items()}
    return value


class StyleFixtures(unittest.TestCase):
    def run_fixture(self, path: Path) -> None:
        fixture = json.loads(path.read_text(encoding="utf-8"))
        raw = fixture.get("input")
        event_text = raw if isinstance(raw, str) else json.dumps(fixture["event"])
        expect = fixture["expect"]
        done = subprocess.run(
            [sys.executable, str(HOOK)],
            input=event_text,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(expect["exit_code"], done.returncode, path.name)
        reply = json.loads(done.stdout) if done.stdout.strip() else None
        self.assertEqual(substitute(expect["reply"]), reply, path.name)


def _make_test(path: Path):
    def test(self: StyleFixtures) -> None:
        self.run_fixture(path)

    test.__name__ = f"test_{path.stem}"
    test.__doc__ = f"style fixture {path.name}"
    return test


for _fixture in sorted(FIXTURES.glob("*.json")):
    setattr(StyleFixtures, f"test_{_fixture.stem}", _make_test(_fixture))


if __name__ == "__main__":
    unittest.main()
