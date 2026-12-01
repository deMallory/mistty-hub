"""Rows for the add check flags, the list output and the rule-check-call hook. Stdlib only: python3 -m unittest discover tests"""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

PLUGIN = Path(__file__).resolve().parent.parent
CLI = PLUGIN / "bin" / "mistty-memory.py"
CALL_HOOK = PLUGIN / "hooks" / "rule_check_call.py"
sys.path.insert(0, str(PLUGIN / "lib"))

import memory_store as ms  # noqa: E402

STATEMENT = "Never write under secrets."


class Isolated(unittest.TestCase):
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
        return {**os.environ, "VIBE_HOME": str(self.home)}

    def cli(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(CLI), "--cwd", str(self.repo), *args],
            capture_output=True, text=True, env=self.env(),
        )

    def add(self, *extra: str) -> subprocess.CompletedProcess[str]:
        return self.cli("add", "--type", "rule", "--subject", "no-secrets", "--statement", STATEMENT, *extra)

    def store(self) -> ms.Store:
        return ms.Store.for_scope("repo", self.repo)

    def pre_tool(self, tool_name: str, tool_input: dict) -> subprocess.CompletedProcess[str]:
        event = {
            "hook_event_name": "pre_tool",
            "session_id": "s1",
            "parent_session_id": None,
            "transcript_path": str(Path(self.tmp.name) / "transcript.jsonl"),
            "cwd": str(self.repo),
            "tool_name": tool_name,
            "tool_call_id": "call_1",
            "tool_input": tool_input,
        }
        return subprocess.run(
            [sys.executable, str(CALL_HOOK)],
            input=json.dumps(event), capture_output=True, text=True, env=self.env(), check=True,
        )


class AddCheck(Isolated):
    def test_each_flag_stores_the_right_check(self) -> None:
        for index, (flag, kind, value) in enumerate((
            ("--check-reply", "reply_regex", r"full suite"),
            ("--check-tool", "tool_pattern", r"rm\s+-rf"),
            ("--check-path", "path_glob", "*/secrets/*"),
        )):
            run = self.cli("add", "--type", "rule", "--subject", f"rule-{index}", "--statement", f"Statement {index}.", flag, value)
            self.assertEqual(run.returncode, 0, run.stderr)
            record = self.store().records()[-1]
            self.assertEqual(record["check"], {"kind": kind, "value": value}, flag)

    def test_two_check_flags_are_refused(self) -> None:
        run = self.add("--check-reply", "a", "--check-path", "b")
        self.assertEqual(run.returncode, 2)
        self.assertEqual(self.store().records(), [])

    def test_a_check_flag_without_a_rule_type_is_refused(self) -> None:
        run = self.cli("add", "--type", "preference", "--subject", "no-secrets", "--statement", STATEMENT, "--check-reply", "a")
        self.assertEqual(run.returncode, 2)
        self.assertEqual(len(run.stderr.strip().splitlines()), 1)
        self.assertIn("rule", run.stderr)
        self.assertEqual(self.store().records(), [])

    def test_a_bad_regex_is_refused_with_a_one_line_reason(self) -> None:
        for flag in ("--check-reply", "--check-tool"):
            run = self.add(flag, "([")
            self.assertEqual(run.returncode, 2, flag)
            self.assertIn("not a valid regex", run.stderr)
            self.assertEqual(len(run.stderr.strip().splitlines()), 1, flag)
        self.assertEqual(self.store().records(), [])

    def test_list_prints_the_check_after_the_statement(self) -> None:
        self.add("--check-path", "*/secrets/*")
        lines = self.cli("list").stdout.splitlines()
        statement = next(i for i, line in enumerate(lines) if STATEMENT in line)
        check = next(i for i, line in enumerate(lines) if "check:" in line)
        self.assertGreater(check, statement)
        self.assertIn("path_glob", lines[check])
        self.assertIn("*/secrets/*", lines[check])

    def test_a_stored_path_check_denies_a_matching_pre_tool_write(self) -> None:
        added = self.add("--check-path", "*/secrets/*")
        self.assertIn("stored:", added.stdout)
        run = self.pre_tool("file_system.write_file", {"path": "config/secrets/a.env", "content": "token"})
        self.assertEqual(run.returncode, 0)
        payload = json.loads(run.stdout)
        self.assertEqual(payload["decision"], "deny")
        self.assertIn("no-secrets", payload["reason"])
        self.assertIn(STATEMENT, payload["reason"])
        clean = self.pre_tool("file_system.write_file", {"path": "src/main.py", "content": "x"})
        self.assertEqual((clean.returncode, clean.stdout), (0, ""))


if __name__ == "__main__":
    unittest.main()
