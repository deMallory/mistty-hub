"""Tests for the worker-terms trigger and the pre_agent hook.

Run after `python3 scripts/build.py` (it fills _shared/): the hook subprocess
imports vibe_hook from _shared.
"""

from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))

from terms import RULE_TEXT, matches  # noqa: E402

HOOK = ROOT / "hooks" / "worker_terms.py"


def run_hook(stdin_text: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(HOOK)],
        input=stdin_text,
        capture_output=True,
        text=True,
    )


class TriggerTests(unittest.TestCase):
    def test_worker_terms_match(self) -> None:
        for text in [
            "sic the workers on issue 12",
            "start lite workers for this",
            "headless workers only, please",
            "a worker panicked",
            "HEADLESS",
        ]:
            self.assertTrue(matches(text), text)

    def test_other_prompts_do_not_match(self) -> None:
        for text in ["what is up", "edit the README", "orchestrate the run", ""]:
            self.assertFalse(matches(text), text)


class HookTests(unittest.TestCase):
    def test_injects_rule_on_trigger(self) -> None:
        proc = run_hook(json.dumps({"hook_event_name": "pre_agent", "prompt": "sic the workers"}))
        self.assertEqual(proc.returncode, 0)
        out = json.loads(proc.stdout)
        self.assertEqual(out["hook_specific_output"]["additional_context"], RULE_TEXT)

    def test_silent_without_trigger(self) -> None:
        proc = run_hook(json.dumps({"hook_event_name": "pre_agent", "prompt": "hello"}))
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, "")

    def test_wrong_event_name_is_silent(self) -> None:
        proc = run_hook(json.dumps({"hook_event_name": "post_agent", "prompt": "sic the workers"}))
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, "")

    def test_garbage_stdin_exits_zero_empty(self) -> None:
        proc = run_hook("not json")
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, "")


if __name__ == "__main__":
    unittest.main()
