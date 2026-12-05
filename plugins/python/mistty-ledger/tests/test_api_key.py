"""The key reader: the environment first, then Vibe's keyring entry.

Run: python3 -m unittest discover -s plugins/python/mistty-ledger/tests
"""

from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys
from typing import Any
import unittest
from unittest import mock

PLUGIN = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PLUGIN / "lib"))

import api_key  # noqa: E402

KEYCHAIN_COMMAND = [
    "/usr/bin/security",
    "find-generic-password",
    "-s",
    "ai.mistral.vibe",
    "-a",
    "PLUGIN_TEST_KEY",
    "-w",
]


class ApiKey(unittest.TestCase):
    def setUp(self) -> None:
        api_key._keyring_value.cache_clear()
        self.addCleanup(api_key._keyring_value.cache_clear)
        env = {k: v for k, v in os.environ.items() if k not in {"VIBE_TEST_DISABLE_KEYRING", "PLUGIN_TEST_KEY"}}
        patcher = mock.patch.dict(os.environ, env, clear=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.calls: list[list[str]] = []

    def keyring(self, stdout: str = "", returncode: int = 0) -> None:
        def run(command: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
            self.calls.append(command)
            return subprocess.CompletedProcess(command, returncode, stdout, "")

        patcher = mock.patch.object(api_key.subprocess, "run", run)
        patcher.start()
        self.addCleanup(patcher.stop)

    def platform(self, name: str) -> None:
        patcher = mock.patch.object(api_key.sys, "platform", name)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_the_environment_wins_over_the_keyring(self) -> None:
        os.environ["PLUGIN_TEST_KEY"] = "from-env"
        self.keyring(stdout="from-keyring\n")

        self.assertEqual(api_key.api_key("PLUGIN_TEST_KEY"), "from-env")
        self.assertEqual(self.calls, [])

    def test_the_macos_keychain_entry_vibe_stored_is_read(self) -> None:
        self.platform("darwin")
        self.keyring(stdout="from-keyring\n")

        self.assertEqual(api_key.api_key("PLUGIN_TEST_KEY"), "from-keyring")
        self.assertEqual(self.calls, [KEYCHAIN_COMMAND])

    def test_the_secret_service_entry_is_read_elsewhere(self) -> None:
        self.platform("linux")
        self.keyring(stdout="from-keyring")
        with mock.patch.object(api_key.shutil, "which", lambda _name: "/bin/secret-tool"):
            self.assertEqual(api_key.api_key("PLUGIN_TEST_KEY"), "from-keyring")
        self.assertEqual(
            self.calls,
            [["/bin/secret-tool", "lookup", "service", "ai.mistral.vibe", "username", "PLUGIN_TEST_KEY"]],
        )

    def test_a_missing_entry_is_no_key(self) -> None:
        self.platform("darwin")
        self.keyring(stdout="leftover", returncode=44)

        self.assertIsNone(api_key.api_key("PLUGIN_TEST_KEY"))

    def test_a_keyring_that_does_not_answer_is_no_key(self) -> None:
        def run(command: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
            raise subprocess.TimeoutExpired(command, api_key.KEYRING_TIMEOUT_S)

        self.platform("darwin")
        with mock.patch.object(api_key.subprocess, "run", run):
            self.assertIsNone(api_key.api_key("PLUGIN_TEST_KEY"))

    def test_no_variable_or_a_disabled_keyring_reads_nothing(self) -> None:
        self.keyring(stdout="from-keyring")

        self.assertIsNone(api_key.api_key(None))
        os.environ["VIBE_TEST_DISABLE_KEYRING"] = "1"
        self.assertIsNone(api_key.api_key("PLUGIN_TEST_KEY"))
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
