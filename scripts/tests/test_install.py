"""Tests for scripts/install.py's --enable/--disable/--list against a temp VIBE_HOME."""
from __future__ import annotations

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
import os
import sys
import tempfile
import unittest
from unittest import mock

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))

import install  # noqa: E402

CONFIG = """# my vibe config
theme = "al-pit"

enabled_plugins = [
    "mistty-gates",
]
# keep this comment
disabled_plugins = ["mistty-tmux"]

[[providers]]
name = "ollama"
"""


class InstallTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name) / ".vibe"
        self.home.mkdir()
        self.config = self.home / "config.toml"
        self.config.write_text(CONFIG)
        self.env = {"VIBE_HOME": str(self.home)}

    def run_cli(self, *args: str) -> tuple[int, str]:
        out = StringIO()
        with mock.patch.dict(os.environ, self.env), redirect_stdout(out):
            code = install.main(list(args))
        return code, out.getvalue()

    def test_enable_adds_to_enabled_and_clears_disabled(self) -> None:
        code, _ = self.run_cli("--enable", "mistty-tmux", "mistty-checks")
        self.assertEqual(code, 0)
        text = self.config.read_text()
        self.assertIn('"mistty-tmux"', text)
        self.assertIn('"mistty-checks"', text)
        # The flag clears the name from the opposite list: disabled_plugins
        # wins within a layer, so leaving it there would keep the plugin off.
        self.assertNotIn('disabled_plugins = ["mistty-tmux"]', text)
        self.assertIn("disabled_plugins = []", text)
        # Everything else survives the rewrite.
        self.assertIn("# my vibe config", text)
        self.assertIn("# keep this comment", text)
        self.assertIn('theme = "al-pit"', text)
        self.assertIn('"mistty-gates"', text)
        self.assertIn("[[providers]]", text)

    def test_disable_adds_and_clears_enabled(self) -> None:
        code, _ = self.run_cli("--disable", "mistty-gates")
        self.assertEqual(code, 0)
        text = self.config.read_text()
        self.assertIn("disabled_plugins = [\n    \"mistty-tmux\",\n    \"mistty-gates\",\n]", text)
        self.assertIn("enabled_plugins = []", text)

    def test_flags_repeat_and_combine(self) -> None:
        code, _ = self.run_cli(
            "--enable", "mistty-checks", "--enable", "mistty-style", "--disable", "mistty-gates"
        )
        self.assertEqual(code, 0)
        text = self.config.read_text()
        for name in ("mistty-checks", "mistty-style"):
            self.assertIn(f'"{name}"', text)
        self.assertIn('"mistty-gates"', text)  # now only in disabled_plugins
        self.assertIn("enabled_plugins = [\n    \"mistty-checks\",\n    \"mistty-style\",\n]", text)

    def test_enable_writes_a_missing_config(self) -> None:
        self.config.unlink()
        code, _ = self.run_cli("--enable", "mistty-checks")
        self.assertEqual(code, 0)
        self.assertIn('enabled_plugins = [\n    "mistty-checks",\n]', self.config.read_text())

    def test_unwritable_config_fails_without_traceback(self) -> None:
        self.config.chmod(0o444)
        self.addCleanup(self.config.chmod, 0o644)
        before = self.config.read_text()
        out = StringIO()
        err = StringIO()
        with mock.patch.dict(os.environ, self.env), redirect_stdout(out), redirect_stderr(err):
            code = install.main(["--disable", "mistty-checks"])
        self.assertEqual(code, 1)
        self.assertNotIn("Traceback", err.getvalue())
        self.assertIn(str(self.config), err.getvalue())
        self.assertEqual(self.config.read_text(), before)

    def test_unwritable_config_fails_for_enable_too(self) -> None:
        self.config.chmod(0o444)
        self.addCleanup(self.config.chmod, 0o644)
        with mock.patch.dict(os.environ, self.env):
            code = install.main(["--enable", "mistty-checks"])
        self.assertEqual(code, 1)

    def test_unparseable_config_is_refused(self) -> None:
        self.config.write_text("enabled_plugins = [oops\n")
        before = self.config.read_text()
        code, out = self.run_cli("--enable", "mistty-checks")
        self.assertEqual(code, 1)
        self.assertIn("not touched", out)
        self.assertEqual(self.config.read_text(), before)

    def test_unknown_plugin_name_fails(self) -> None:
        code, out = self.run_cli("--enable", "not-a-plugin")
        self.assertEqual(code, 1)
        self.assertIn("not-a-plugin: no such plugin", out)

    def test_list_shows_user_layer_state(self) -> None:
        plugins = self.home / "plugins"
        plugins.mkdir()
        (plugins / "mistty-gates").mkdir()
        (plugins / "mistty-tmux").mkdir()
        (plugins / "mistty-checks").mkdir()
        code, out = self.run_cli("--list")
        self.assertEqual(code, 0)
        self.assertIn("mistty-gates: unknown, copied, on (enabled_plugins)", out)
        self.assertIn("mistty-tmux: unknown, copied, off (disabled_plugins)", out)
        self.assertIn("mistty-checks: unknown, copied, on (not listed)", out)

    def test_list_after_enable_reflects_the_config(self) -> None:
        plugins = self.home / "plugins"
        plugins.mkdir()
        (plugins / "mistty-checks").mkdir()
        self.run_cli("--enable", "mistty-checks")
        code, out = self.run_cli("--list", "mistty-checks")
        self.assertEqual(code, 0)
        self.assertIn("mistty-checks: unknown, copied, on (enabled_plugins)", out)

    def test_enable_alone_does_not_install(self) -> None:
        code, _ = self.run_cli("--enable", "mistty-checks")
        self.assertEqual(code, 0)
        self.assertFalse((self.home / "plugins").exists())

    def test_list_with_names_does_not_install(self) -> None:
        code, _ = self.run_cli("--list", "mistty-checks")
        self.assertEqual(code, 0)
        self.assertFalse((self.home / "plugins").exists())


if __name__ == "__main__":
    unittest.main()
