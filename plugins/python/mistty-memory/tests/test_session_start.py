"""Rows for session-start rule recall and the shared sent-hash file. Stdlib only."""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

PLUGIN = Path(__file__).resolve().parent.parent
START_HOOK = PLUGIN / "hooks" / "memory_session_start.py"
RECALL_HOOK = PLUGIN / "hooks" / "memory_recall.py"
SHARED = PLUGIN.parents[2] / "shared" / "python"
sys.path.insert(0, str(PLUGIN / "lib"))

import memory_store as ms  # noqa: E402
import session_recall as sr  # noqa: E402


def record(
    subject: str,
    statement: str,
    *,
    seen: int = 1,
    type_: str = "rule",
    scope: str = "repo",
    status: str = ms.CURRENT,
    how: str = "",
) -> dict:
    rec = ms.make_record(type_=type_, scope=scope, subject=subject, statement=statement, how_to_apply=how)
    rec["seen_count"] = seen
    rec["status"] = status
    return rec


class Selection(unittest.TestCase):
    def test_rules_are_ordered_by_seen_count_and_only_current_rules_kept(self) -> None:
        records = [
            record("common", "Run the targeted tests.", seen=3),
            record("preferred", "Answer with tables.", seen=99, type_="preference"),
            record("contested", "Never skip the linter.", seen=100, status=ms.CONTESTED),
            record("rare", "Commit subjects stay one line.", seen=7, scope="global"),
            record("gone", "Old rule.", seen=50, status=ms.SUPERSEDED),
            record("middle", "Add a migration line.", seen=5, how="Name the version."),
        ]
        text, hashes = sr.session_start_text(records, set())
        self.assertEqual(hashes, [records[3]["content_hash"], records[5]["content_hash"], records[0]["content_hash"]])
        self.assertEqual(text.split("\n"), [
            sr.SESSION_START_HEADER,
            "- Commit subjects stay one line.",
            "- Add a migration line.",
            "  How to apply: Name the version.",
            "- Run the targeted tests.",
        ])

    def test_sixty_rule_cap_holds(self) -> None:
        records = [record(f"r-{i}", f"Rule number {i} about deploys.", seen=i) for i in range(70)]
        text, hashes = sr.session_start_text(records, set())
        self.assertIsNotNone(text)
        self.assertEqual(len(hashes), sr.SESSION_START_CAP)
        self.assertEqual(len((text or "").split("\n")), 1 + sr.SESSION_START_CAP)
        self.assertIn("Rule number 69 about deploys.", text or "")
        self.assertNotIn("Rule number 9 about deploys.", text or "")

    def test_character_cap_skips_a_rule_too_large_and_keeps_later_small_ones(self) -> None:
        first = record("first", "a " * 12_500, seen=3)
        too_big = record("second", "b " * 12_500, seen=2)
        small = record("third", "Keep the small rule.", seen=1)
        text, hashes = sr.session_start_text([first, too_big, small], set())
        self.assertIsNotNone(text)
        self.assertLessEqual(len(text or ""), sr.SESSION_START_CHAR_BUDGET)
        self.assertEqual(hashes, [first["content_hash"], small["content_hash"]])
        self.assertNotIn(too_big["content_hash"], hashes)

    def test_sent_hashes_are_skipped_and_empty_selection_returns_none(self) -> None:
        records = [record("a", "First rule.", seen=2), record("b", "Second rule.", seen=1)]
        text, hashes = sr.session_start_text(records, {records[0]["content_hash"]})
        self.assertEqual(hashes, [records[1]["content_hash"]])
        self.assertIn("Second rule.", text or "")
        self.assertNotIn("First rule.", text or "")
        self.assertEqual(sr.session_start_text(records, {r["content_hash"] for r in records}), (None, []))


class Hooks(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name) / "home"
        self.repo = Path(self.tmp.name) / "repo"
        (self.repo / ".git").mkdir(parents=True)
        self.old_home = os.environ.get("VIBE_HOME")
        os.environ["VIBE_HOME"] = str(self.home)
        self.addCleanup(self.restore_home)

    def restore_home(self) -> None:
        if self.old_home is None:
            os.environ.pop("VIBE_HOME", None)
        else:
            os.environ["VIBE_HOME"] = self.old_home

    def env(self) -> dict[str, str]:
        return {**os.environ, "VIBE_HOME": str(self.home), "PYTHONPATH": str(SHARED)}

    def seed(self, scope: str, *records: dict) -> None:
        store = ms.Store.for_scope(scope, self.repo)
        for rec in records:
            store.put(rec)

    def run_hook(self, hook: Path, event: dict) -> dict | None:
        done = subprocess.run(
            [sys.executable, str(hook)],
            input=json.dumps(event),
            capture_output=True,
            text=True,
            env=self.env(),
            check=True,
        )
        return json.loads(done.stdout) if done.stdout.strip() else None

    def start(self, session: str = "s1", **extra: object) -> dict | None:
        event = {"hook_event_name": "session_start", "session_id": session, "cwd": str(self.repo), **extra}
        return self.run_hook(START_HOOK, event)

    def recall(self, prompt: str, session: str = "s1") -> dict | None:
        event = {"hook_event_name": "pre_agent", "session_id": session, "cwd": str(self.repo), "prompt": prompt}
        return self.run_hook(RECALL_HOOK, event)

    def test_session_start_then_pre_agent_does_not_repeat_a_rule(self) -> None:
        rec = record("release-notes", "Every release note names the migration step.")
        self.seed("repo", rec)
        started = self.start()
        context = (started or {})["hook_specific_output"]["additional_context"]
        self.assertIn("names the migration step", context)
        sent_file = self.home / "mistty-hub" / "memory" / "sessions" / "s1.json"
        self.assertEqual(json.loads(sent_file.read_text(encoding="utf-8")), [rec["content_hash"]])
        self.assertIsNone(self.recall("Draft the release note"))
        self.assertIsNone(self.start())

    def test_pre_agent_then_session_start_shares_the_sent_file(self) -> None:
        first = record("release-notes", "Every release note names the migration step.")
        second = record("tables", "Answer with tables, not bullet lists.")
        self.seed("repo", first, second)
        recalled = self.recall("Draft the release note")
        self.assertIn("names the migration step", (recalled or {})["hook_specific_output"]["additional_context"])
        started = self.start()
        context = (started or {})["hook_specific_output"]["additional_context"]
        self.assertNotIn("names the migration step", context)
        self.assertIn("not bullet lists", context)
        sent_file = self.home / "mistty-hub" / "memory" / "sessions" / "s1.json"
        self.assertEqual(json.loads(sent_file.read_text(encoding="utf-8")), sorted([first["content_hash"], second["content_hash"]]))

    def test_no_rules_and_bad_events_fail_open_silently(self) -> None:
        self.assertIsNone(self.start())
        done = subprocess.run(
            [sys.executable, str(START_HOOK)],
            input="not json",
            capture_output=True,
            text=True,
            env=self.env(),
        )
        self.assertEqual((done.returncode, done.stdout), (0, ""))
        self.assertIsNone(self.start(cwd=str(self.repo), parent_session_id="p1"))


if __name__ == "__main__":
    unittest.main()
