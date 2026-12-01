"""Tests for scripts/leak_guard.py against a fake denylist in temp git repos.

No real denylist entry appears anywhere in this file.
"""
from __future__ import annotations

from pathlib import Path
import os
import subprocess
import sys
import tempfile
import unittest

GUARD = Path(__file__).resolve().parents[1] / "leak_guard.py"
FAKE_PATTERN = "FAKE_TOKEN_[A-Z0-9]{8}"
FAKE_HIT = "FAKE_TOKEN_ABC12345"
ZERO = "0" * 40


def git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=repo, check=True, capture_output=True, text=True
    ).stdout


class LeakGuardTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name) / "repo"
        self.repo.mkdir()
        git(self.repo, "init", "-q", "-b", "main", ".")
        git(self.repo, "config", "user.email", "t@example.com")
        git(self.repo, "config", "user.name", "tester")
        self.list_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.list_dir.cleanup)
        self.list_file = Path(self.list_dir.name) / "denylist.txt"
        self.list_file.write_text(f"{FAKE_PATTERN}\n# comment\n")
        self.list_env = {"MISTTY_DENYLIST_FILE": str(self.list_file)}

    def run_guard(self, *args: str, env: dict | None = None, stdin: str = "") -> subprocess.CompletedProcess:
        environ = dict(os.environ)
        environ.pop("MISTTY_DENYLIST_FILE", None)
        environ.pop("MISTTY_DENYLIST_STRICT", None)
        if env:
            environ.update(env)
        return subprocess.run(
            [sys.executable, str(GUARD), *args],
            cwd=self.repo, env=environ, input=stdin,
            capture_output=True, text=True,
        )

    def stage(self, name: str, content: str) -> None:
        (self.repo / name).write_text(content)
        git(self.repo, "add", name)

    def commit(self, name: str, content: str, message: str = "c") -> str:
        self.stage(name, content)
        git(self.repo, "commit", "-qm", message)
        return git(self.repo, "rev-parse", "HEAD").strip()

    def test_staged_refuses_fake_token(self) -> None:
        self.stage("a.txt", f'token = "{FAKE_HIT}"\n')
        result = self.run_guard("staged", env=self.list_env)
        self.assertEqual(result.returncode, 1)
        self.assertIn("a.txt:1", result.stderr)
        self.assertIn(FAKE_HIT, result.stderr)
        self.assertNotIn(FAKE_PATTERN, result.stderr)

    def test_staged_clean_passes(self) -> None:
        self.stage("a.txt", "nothing here\n")
        result = self.run_guard("staged", env=self.list_env)
        self.assertEqual(result.returncode, 0)

    def test_range_refuses_fake_commit(self) -> None:
        self.commit("base.txt", "base\n", "base")
        self.commit("b.txt", f"bad {FAKE_HIT}\n", "leak")
        result = self.run_guard("range", "HEAD~1..HEAD", env=self.list_env)
        self.assertEqual(result.returncode, 1)
        self.assertIn("b.txt:1", result.stderr)
        self.assertNotIn(FAKE_PATTERN, result.stderr)

    def push_line(self, sha: str) -> str:
        # pre-push stdin format: <local ref> <local sha> <remote ref> <remote sha>
        return f"refs/heads/main {sha} refs/remotes/origin/main {ZERO}\n"

    def test_push_refuses_fake_commit(self) -> None:
        self.commit("base.txt", "base\n", "base")
        sha = self.commit("b.txt", f"bad {FAKE_HIT}\n", "leak")
        result = self.run_guard("push", env=self.list_env, stdin=self.push_line(sha))
        self.assertEqual(result.returncode, 1)
        self.assertNotIn(FAKE_PATTERN, result.stderr)

    def test_push_clean_passes(self) -> None:
        sha = self.commit("base.txt", "base\n", "base")
        result = self.run_guard("push", env=self.list_env, stdin=self.push_line(sha))
        self.assertEqual(result.returncode, 0)

    def test_missing_list_warns_and_passes(self) -> None:
        self.stage("a.txt", f'token = "{FAKE_HIT}"\n')
        result = self.run_guard("staged")
        self.assertEqual(result.returncode, 0)
        self.assertIn("WARNING", result.stderr)

    def test_strict_missing_list_fails(self) -> None:
        self.stage("a.txt", "clean\n")
        result = self.run_guard("staged", env={"MISTTY_DENYLIST_STRICT": "1"})
        self.assertEqual(result.returncode, 1)

    def test_range_clean_without_user_config(self) -> None:
        self.commit("base.txt", "base\n", "base")
        git(self.repo, "config", "--unset", "user.email")
        git(self.repo, "config", "--unset", "user.name")
        env = {
            **self.list_env,
            "GIT_CONFIG_GLOBAL": "/dev/null",
            "GIT_CONFIG_NOSYSTEM": "1",
        }
        result = self.run_guard("range", "HEAD", env=env)
        self.assertEqual(result.returncode, 0)

    def test_shims_executable(self) -> None:
        root = Path(__file__).resolve().parents[2]
        for shim in (".githooks/pre-commit", ".githooks/pre-push", "scripts/setup-hooks.sh"):
            self.assertTrue(os.access(root / shim, os.X_OK), f"{shim} is not executable")


if __name__ == "__main__":
    unittest.main()
