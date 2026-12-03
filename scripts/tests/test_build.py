"""Tests for the ai.mistral.vibe `opens` check in scripts/build.py.

Vibe drops a plugin's whole extension block when one opener is malformed, so
the toolNamespace goes with it; build.py has to refuse that before CI passes.
"""
from __future__ import annotations

from pathlib import Path
import sys
from typing import Any
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import build  # noqa: E402 - imported after the sys.path insert


def manifest(opens: object) -> dict[str, Any]:
    return {
        "$schema": build.SCHEMA,
        "name": "mistty-demo",
        "version": "0.1.0",
        "extensions": {
            build.VIBE_EXTENSION: {
                "schemaVersion": 1,
                "toolNamespace": "mistty_demo",
                "opens": opens,
            }
        },
    }


def opens_problems(opens: object) -> list[str]:
    problems = build.manifest_problems(manifest(opens), "mistty-demo (python)")
    return [problem for problem in problems if "opens" in problem]


class OpensTest(unittest.TestCase):
    def test_a_bare_glob_is_refused(self) -> None:
        self.assertTrue(opens_problems(["**/site-packages/vibe/_bin/vibe-rs"]))

    def test_an_opener_with_a_view_passes(self) -> None:
        self.assertEqual(opens_problems([{"match": ["wiki/**/*.md"], "view": "wiki"}]), [])

    def test_an_opener_with_an_entrypoint_passes(self) -> None:
        entrypoint = {"server": "wiki", "tool": "open_page"}
        self.assertEqual(opens_problems([{"match": ["*.md"], "entrypoint": entrypoint}]), [])

    def test_an_opener_needs_a_match(self) -> None:
        self.assertTrue(opens_problems([{"view": "wiki"}]))

    def test_an_opener_needs_exactly_one_of_view_and_entrypoint(self) -> None:
        entrypoint = {"server": "wiki", "tool": "open_page"}
        self.assertTrue(opens_problems([{"match": ["*.md"]}]))
        self.assertTrue(opens_problems([{"match": ["*.md"], "view": "wiki", "entrypoint": entrypoint}]))

    def test_opens_must_be_a_list(self) -> None:
        self.assertTrue(opens_problems({"match": ["*.md"], "view": "wiki"}))


if __name__ == "__main__":
    unittest.main()
