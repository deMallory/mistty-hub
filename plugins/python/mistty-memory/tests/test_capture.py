"""Rows for the capture scorer, the candidates log and the capture hook. Stdlib only: python3 -m unittest discover tests"""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

PLUGIN = Path(__file__).resolve().parent.parent
HOOK = PLUGIN / "hooks" / "memory_capture.py"
CLI = PLUGIN / "bin" / "mistty-memory.py"
sys.path.insert(0, str(PLUGIN / "lib"))

import capture  # noqa: E402
import memory_store as ms  # noqa: E402

LONG = (
    "run only the targeted tests for each change, never the whole suite, "
    "because a complete pass takes ten minutes on this machine and blocks "
    "every next step of the batch while nobody reads its output"
)


def live_record(statement: str = LONG) -> dict:
    return ms.make_record(type_="rule", scope="repo", subject="no-full-suite", statement=statement)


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

    def hook(self, prompt: str, **extra: object) -> subprocess.CompletedProcess[str]:
        # The real pre_agent wire shape: no response_text, prompt and turn_id present.
        event = {
            "hook_event_name": "pre_agent",
            "session_id": "s1",
            "parent_session_id": None,
            "transcript_path": str(Path(self.tmp.name) / "transcript.jsonl"),
            "cwd": str(self.repo),
            "agent_name": "default",
            "turn_id": "t1",
            "prompt": prompt,
            **extra,
        }
        return subprocess.run(
            [sys.executable, str(HOOK)], input=json.dumps(event), capture_output=True, text=True, env=self.env(), check=True
        )


class Scorer(unittest.TestCase):
    def test_each_signal_fires_and_a_plain_sentence_scores_nothing(self) -> None:
        cases = {
            "Remember: purge the cache before each deploy.": "remember",
            "Actually, pin the runner image to a digest.": "correction:actually",
            "Never commit secrets to the repo, always use the vault.": "rule-shape:never",
            "From now on, run the linter on every change.": "rule-shape:from now on",
            "Set the token in `config/secrets.env` instead.": "quoted-path",
            "Read https://example.com/runbook first.": "url",
        }
        for sentence, signal in cases.items():
            self.assertIn(signal, capture.signals(sentence), sentence)
        self.assertEqual(capture.signals("How do I list the pods?"), [])

    def test_the_score_counts_the_signals_of_one_sentence(self) -> None:
        matched = capture.signals("Remember: never run the full suite, always the targeted tests.")
        self.assertEqual(matched, ["remember", "rule-shape:never", "rule-shape:always"])

    def test_the_turn_is_capped_at_twenty_sentences(self) -> None:
        text = " ".join(f"Remember this fact number {i} about deploys." for i in range(30))
        self.assertEqual(len(capture.sentences(text)), capture.SENTENCE_CAP)
        self.assertEqual(len(capture.score_turn(text, [], "t1")), capture.SENTENCE_CAP)


class Log(Isolated):
    def test_a_duplicate_gets_the_ladder_verdict_and_is_never_proposed(self) -> None:
        entries = capture.score_turn(f"Remember: {LONG}", [live_record()], "t1")
        self.assertEqual([e["verdict"] for e in entries], [ms.RESIGHTING])
        capture.append_log(self.repo, entries)
        self.assertEqual(capture.proposed(self.repo), [])
        self.assertEqual(len(capture.read_log(self.repo)), 1)

    def test_a_new_candidate_is_proposed_until_an_accept_line_claims_it(self) -> None:
        entries = capture.score_turn("Remember: purge the deploy cache every Friday morning.", [], "t1")
        self.assertEqual(entries[0]["verdict"], ms.NEW)
        capture.append_log(self.repo, entries)
        entry = capture.proposed(self.repo)[0]
        self.assertEqual(entry["id"], entries[0]["id"])
        capture.mark_accepted(self.repo, entry["id"], ms.NEW)
        self.assertEqual(capture.proposed(self.repo), [])
        self.assertIsNone(capture.find_candidate(self.repo, entry["id"]))

    def test_a_corrupt_line_is_skipped(self) -> None:
        capture.append_log(self.repo, [{"id": "aa", "verdict": "new"}])
        path = capture.candidates_path(self.repo)
        with path.open("a", encoding="utf-8") as handle:
            handle.write("{not json\n")
        self.assertEqual(len(capture.read_log(self.repo)), 1)


class EndToEnd(Isolated):
    PROMPT = "Remember: never run the full suite, always run the targeted tests for each change and nothing else."

    def disable_auto_write(self) -> None:
        config = self.home / "mistty-hub" / "memory" / "config.json"
        config.parent.mkdir(parents=True, exist_ok=True)
        config.write_text('{"capture_auto_write": false}', encoding="utf-8")

    def test_hook_candidates_accept_accept_again(self) -> None:
        self.disable_auto_write()
        run = self.hook(self.PROMPT)
        self.assertEqual((run.returncode, run.stdout), (0, ""))
        listing = self.cli("candidates").stdout
        self.assertIn("score 3", listing)
        entry_id = capture.proposed(self.repo)[0]["id"]
        self.assertIn(entry_id, listing)
        first = self.cli("accept", entry_id)
        self.assertIn(f"stored: rule/repo/", first.stdout)
        self.assertIn("no proposed candidates", self.cli("candidates").stdout)
        second = self.cli("accept", entry_id)
        self.assertEqual(second.returncode, 1)
        self.assertIn("no proposed candidate", second.stdout)
        records = ms.Store.for_scope("repo", self.repo).records()
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["seen_count"], 1)
        self.assertEqual(records[0]["source"], {"origin": "capture"})

    def test_a_repeated_turn_is_logged_as_a_resighting_not_proposed(self) -> None:
        self.hook(self.PROMPT)
        records = ms.Store.for_scope("repo", self.repo).current()
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["seen_count"], 1)
        self.hook(self.PROMPT, turn_id="t2")
        entries = [e for e in capture.read_log(self.repo) if e.get("turn_id") == "t2"]
        self.assertEqual([e["verdict"] for e in entries], [ms.RESIGHTING])
        self.assertEqual([e.get("action") for e in entries], ["resighted"])
        records = ms.Store.for_scope("repo", self.repo).current()
        self.assertEqual(records[0]["seen_count"], 2)
        self.assertIn("no proposed candidates", self.cli("candidates").stdout)

    def test_a_subagent_turn_and_bad_input_log_nothing(self) -> None:
        self.hook(self.PROMPT, parent_session_id="p1")
        result = subprocess.run([sys.executable, str(HOOK)], input="not json", capture_output=True, text=True, env=self.env())
        self.assertEqual((result.returncode, result.stdout), (0, ""))
        self.assertEqual(capture.read_log(self.repo), [])

    def test_a_post_agent_event_logs_nothing(self) -> None:
        # The post_agent payload has no prompt field; capture must ignore it.
        event = {
            "hook_event_name": "post_agent",
            "session_id": "s1",
            "parent_session_id": None,
            "transcript_path": str(Path(self.tmp.name) / "transcript.jsonl"),
            "cwd": str(self.repo),
            "agent_name": "default",
            "turn_id": "t1",
            "response_text": self.PROMPT,
        }
        result = subprocess.run(
            [sys.executable, str(HOOK)], input=json.dumps(event), capture_output=True, text=True, env=self.env(), check=True
        )
        self.assertEqual((result.returncode, result.stdout), (0, ""))
        self.assertEqual(capture.read_log(self.repo), [])


if __name__ == "__main__":
    unittest.main()
