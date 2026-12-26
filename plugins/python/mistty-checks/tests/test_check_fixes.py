"""Regression rows for the checks audit fixes. Stdlib only: python3 -m unittest discover tests"""

from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

PLUGIN = Path(__file__).resolve().parent.parent
HOOKS = PLUGIN / "hooks"
SHARED = PLUGIN.parents[2] / "shared" / "python"
sys.path.insert(0, str(SHARED))
sys.path.insert(0, str(HOOKS))
sys.path.insert(0, str(PLUGIN / "lib"))

import journal  # noqa: E402
import turn_checks as tc  # noqa: E402


class TestCommands(unittest.TestCase):
    def test_real_commands_run_tests_but_mentions_do_not(self) -> None:
        for command in [
            "pytest -q",
            "FOO=1 pytest",
            "env CI=1 npm test",
            "python3.12 -m pytest -q",
            "uv run --no-sync python -m unittest discover",
            "npx jest",
            "sudo -u ci pytest",
            "(pytest)",
            "cd app && make test",
        ]:
            self.assertTrue(tc.is_test_command(command), command)
        for command in [
            "echo pytest",
            "which pytest",
            "git log pytest",
            "printf 'pytest'",
            "echo 'cd app && pytest'",
            "cat 'npm test'",
            "git commit -m 'make tests pass'",
        ]:
            self.assertFalse(tc.is_test_command(command), command)


class ProcessStart(unittest.TestCase):
    def test_process_start_and_start_record_test_runs(self) -> None:
        for tool in ("process_start", "start"):
            record = tc.Record(untested_edits=["src/a.py"])
            tc.record_tool(record, tool, {"command": "pytest -q"}, {"returncode": 1})
            self.assertTrue(record.ran_tests, tool)
            self.assertTrue(record.last_test_failed, tool)
            self.assertEqual(record.untested_edits, [], tool)


class MutationEvidence(unittest.TestCase):
    def test_valid_evidence_is_kept_and_placeholders_are_refused(self) -> None:
        valid = (
            "mutation: broke=pytest -k cache red=2 failed revert=deadbeef "
            "green=all green diff=no changes"
        )
        self.assertIsNotNone(tc.claims.mutation_line(valid))
        self.assertIsNotNone(
            tc.claims.mutation_line(
                "mutation: broke=pytest red=2 failed revert=512cdde green=passed diff=clean"
            )
        )
        for text in [
            "mutation: broke=x red=2 failed revert=512cdde green=42/42 passed diff=clean",
            "mutation: broke=ok red=2 failed revert=512cdde green=42/42 passed diff=clean",
            "mutation: broke=pytest red=ok revert=512cdde green=42/42 passed diff=clean",
            "mutation: broke=pytest red=2 failed revert=notasha green=42/42 passed diff=clean",
            "mutation: broke=pytest red=2 failed revert=512cdde green=ok diff=clean",
            "mutation: broke=pytest red=2 failed revert=512cdde green=passed diff=ok",
        ]:
            self.assertIsNone(tc.claims.mutation_line(text), text)


class StateFiles(unittest.TestCase):
    def test_state_folder_and_record_are_private_and_written_atomically(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "checks"
            folder.mkdir(mode=0o755)
            os.chmod(folder, 0o755)
            path = folder / "s1.json"

            tc.save(path, tc.Record(turn_started_at=123))

            self.assertEqual(stat.S_IMODE(folder.stat().st_mode), 0o700)
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            self.assertEqual(list(folder.glob("*.tmp")), [])
            self.assertEqual(tc.load(path).turn_started_at, 123)


class HomeRecovery(unittest.TestCase):
    def test_home_recovery_matches_python_path_walks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.addCleanup(os.environ.pop, "VIBE_HOME", None)
            self.addCleanup(os.environ.pop, "PLUGIN_DATA", None)
            os.environ.pop("VIBE_HOME", None)

            os.environ["PLUGIN_DATA"] = "logs/data/s/p"
            self.assertEqual(journal.home_dir(), Path("."))
            os.environ["PLUGIN_DATA"] = str(root / "other" / "logs" / "data" / "s" / "p")
            self.assertEqual(journal.home_dir(), root / "other")
            os.environ["PLUGIN_DATA"] = "~/logs/data/s/p"
            self.assertEqual(journal.home_dir(), Path.home())


class CheckEditNoBytecode(unittest.TestCase):
    def test_check_edit_leaves_no_pycache_in_the_plugin(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plugin = root / "plugin"
            (plugin / "hooks").mkdir(parents=True)
            shutil.copy2(HOOKS / "check_edit.py", plugin / "hooks" / "check_edit.py")
            shutil.copytree(
                PLUGIN / "_shared",
                plugin / "_shared",
                ignore=shutil.ignore_patterns("__pycache__"),
            )
            repo = root / "repo"
            repo.mkdir()
            (repo / "ok.py").write_text("x = 1\n")
            event = {
                "hook_event_name": "post_tool",
                "session_id": "s1",
                "cwd": str(repo),
                "tool_name": "file_system.edit",
                "tool_status": "success",
                "tool_input": {"file_path": "ok.py"},
            }
            env = {key: value for key, value in os.environ.items() if key != "PYTHONDONTWRITEBYTECODE"}
            env["PATH"] = "/usr/bin:/bin"
            subprocess.run(
                [sys.executable, str(plugin / "hooks" / "check_edit.py")],
                input=json.dumps(event),
                capture_output=True,
                text=True,
                env=env,
                check=True,
            )
            self.assertEqual(list(plugin.rglob("__pycache__")), [])


if __name__ == "__main__":
    unittest.main()
