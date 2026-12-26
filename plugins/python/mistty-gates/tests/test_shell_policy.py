"""Direct rows over shared/python/shell_policy.py, the Python twin's option rules.

Run from the hub root: python3 -m unittest discover -s plugins/python/mistty-gates/tests
"""

from __future__ import annotations

from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "shared" / "python"))

from shell_policy import analyze_shell_command_policy, git_repository_requires_approval  # noqa: E402


class SedPolicy(unittest.TestCase):
    def test_w_w_e_and_s_e_flags_require_approval(self) -> None:
        writing = [
            ["sed", "-i", "s/a/b/", "f"],
            ["sed", "--in-place=.bak", "s/a/b/", "f"],
            ["sed", "w out", "f"],
            ["sed", "W out", "f"],
            ["sed", "1e echo hi", "f"],
            ["sed", "s/a/b/e", "f"],
            ["sed", "s/a/b/w out", "f"],
            ["sed", "-e", "s/a/b/e", "f"],
            ["sed", "-n", "1s/.*/x/w out", "f"],
            ["sed", "s,a\\,b,c,e", "f"],
        ]
        for tokens in writing:
            with self.subTest(tokens=tokens):
                self.assertTrue(analyze_shell_command_policy(tokens).requires_approval)
        reading = [
            ["sed", "s/a/b/", "f"],
            ["sed", "s/a/b/g", "f"],
            ["sed", "s/a/b/i", "f"],
            ["sed", "-n", "2,$p", "f"],
            ["sed", "-f", "rewrite.sed", "f"],
            ["sed", "s,a\\,b,c,", "f"],
            ["sed", "s/a/b/g;y/a/b/", "f"],
        ]
        for tokens in reading:
            with self.subTest(tokens=tokens):
                self.assertFalse(analyze_shell_command_policy(tokens).requires_approval)


class GitRepositoryApproval(unittest.TestCase):
    def setUp(self) -> None:
        self._dir = tempfile.TemporaryDirectory()
        self.root = Path(self._dir.name)
        self.repo = self.root / "repo"
        (self.repo / ".git").mkdir(parents=True)
        self.clean = self.root / "clean"
        (self.clean / ".git").mkdir(parents=True)
        (self.clean / ".git" / "config").write_text("[core]\n", encoding="utf-8")

    def tearDown(self) -> None:
        self._dir.cleanup()

    def test_pager_include_and_show_blame_are_checked(self) -> None:
        self.assertFalse(git_repository_requires_approval(["git", "status"], cwd=self.clean))
        self.assertFalse(git_repository_requires_approval(["git", "show"], cwd=self.clean))
        config = self.repo / ".git" / "config"
        config.write_text("[core]\n\tpager = cat\n", encoding="utf-8")
        for tokens, cwd in (
            (["git", "status"], self.repo),
            (["git", "show"], self.repo),
            (["git", "blame", "a.py"], self.repo),
            (["git", "-C", str(self.repo), "show", "HEAD"], self.clean),
            (["git", f"--git-dir={self.repo / '.git'}", "show", "HEAD"], self.clean),
        ):
            with self.subTest(tokens=tokens):
                self.assertTrue(git_repository_requires_approval(tokens, cwd=cwd))
        config.write_text("[include]\n\tpath = extra\n", encoding="utf-8")
        self.assertTrue(git_repository_requires_approval(["git", "status"], cwd=self.repo))
        config.write_text("[core]\n\tpager =\n", encoding="utf-8")
        self.assertFalse(git_repository_requires_approval(["git", "status"], cwd=self.repo))


if __name__ == "__main__":
    unittest.main()
