"""Rows for capture auto-write, config, measures, report and eval. Stdlib only."""

from __future__ import annotations

import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest

PLUGIN = Path(__file__).resolve().parent.parent
CAPTURE_HOOK = PLUGIN / "hooks" / "memory_capture.py"
CLI = PLUGIN / "bin" / "mistty-memory.py"
sys.path.insert(0, str(PLUGIN / "lib"))

import capture  # noqa: E402
import config  # noqa: E402
import measures  # noqa: E402
import memory_store as ms  # noqa: E402

SECRET_PROMPT = "Remember: token=SECRET123 is the deploy key, never print it."
PLAIN_PROMPT = "Remember: purge the deploy cache every Friday morning."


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
        return {**os.environ, "VIBE_HOME": str(self.home), "TZ": "UTC"}

    def cli(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(CLI), "--cwd", str(self.repo), *args],
            capture_output=True, text=True, env=self.env(),
        )

    def hook(self, prompt: str, **extra: object) -> subprocess.CompletedProcess[str]:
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
            [sys.executable, str(CAPTURE_HOOK)], input=json.dumps(event), capture_output=True, text=True, env=self.env(), check=True
        )

    def write_config(self, value: object) -> Path:
        path = self.home / "mistty-hub" / "memory" / "config.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding="utf-8")
        return path

    def write_labels(self, name: str, rows: list[dict]) -> Path:
        path = Path(self.tmp.name) / name
        path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
        return path

    def store(self) -> ms.Store:
        return ms.Store.for_scope("repo", self.repo)


class ConfigRows(Isolated):
    def test_capture_auto_write_defaults_on_and_reads_false(self) -> None:
        self.assertTrue(config.capture_auto_write())
        self.assertEqual(config.load_config(), {"capture_auto_write": True})
        self.write_config({"capture_auto_write": False})
        self.assertFalse(config.capture_auto_write())
        self.write_config({"capture_auto_write": "no"})
        self.assertTrue(config.capture_auto_write())
        (self.home / "mistty-hub" / "memory" / "config.json").write_text("{not json", encoding="utf-8")
        self.assertTrue(config.capture_auto_write())


class AutoWrite(Isolated):
    def test_default_hook_admits_new_and_logs_action_verdict_and_measures(self) -> None:
        run = self.hook(SECRET_PROMPT)
        self.assertEqual((run.returncode, run.stdout), (0, ""))
        records = self.store().current()
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["source"], {"origin": "capture"})
        entries = capture.read_log(self.repo)
        self.assertEqual(entries[0]["verdict"], ms.NEW)
        self.assertEqual(entries[0]["action"], "stored")
        self.assertEqual(capture.proposed(self.repo), [])
        rows = measures.read_measures()
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["event"], "capture")
        self.assertEqual(row["session_id"], "s1")
        self.assertEqual(row["repo"], ms.repo_hash(self.repo))
        self.assertEqual(row["count"], 1)
        self.assertEqual(row["auto_write"], True)
        self.assertEqual(row["actions"], {"stored": 1})
        self.assertEqual(row["verdicts"], {"new": 1})
        text = measures.measures_path().read_text(encoding="utf-8")
        self.assertNotIn("SECRET123", text)
        self.assertNotIn("deploy key", text)
        self.assertEqual(stat.S_IMODE(measures.measures_path().stat().st_mode), 0o600)

    def test_repeat_turn_resights_and_contested_is_logged(self) -> None:
        self.hook(PLAIN_PROMPT)
        self.hook(PLAIN_PROMPT, turn_id="t2")
        rows = measures.read_measures()
        self.assertEqual(rows[-1]["actions"], {"resighted": 1})
        self.assertEqual(rows[-1]["verdicts"], {"resighting": 1})
        self.assertEqual(self.store().current()[0]["seen_count"], 2)
        prompt = "Remember: purge the deploy cache every Monday morning."
        self.hook(prompt, turn_id="t3")
        self.assertEqual(measures.read_measures()[-1]["actions"], {"contested": 1})
        self.assertEqual(len(self.store().live()), 2)

    def test_config_off_keeps_legacy_accept_path(self) -> None:
        self.write_config({"capture_auto_write": False})
        self.hook(PLAIN_PROMPT)
        self.assertEqual(self.store().records(), [])
        entry = capture.read_log(self.repo)[0]
        self.assertEqual((entry["verdict"], entry["action"]), (ms.NEW, "proposed"))
        self.assertEqual(measures.read_measures()[0]["actions"], {"proposed": 1})
        proposed = capture.proposed(self.repo)
        self.assertEqual([item["id"] for item in proposed], [entry["id"]])
        accepted = self.cli("accept", entry["id"])
        self.assertEqual(accepted.returncode, 0, accepted.stderr)
        self.assertIn("stored: rule/repo/", accepted.stdout)
        self.assertEqual(len(self.store().current()), 1)
        self.assertIn("no proposed candidates", self.cli("candidates").stdout)

    def test_legacy_candidate_without_action_is_still_accepted(self) -> None:
        entry = {
            "id": "abcd1234", "at": capture.today(), "turn_id": "t1", "score": 1,
            "signals": ["remember"], "verdict": ms.NEW, "subject": "remember-this-fact",
            "statement": "Remember this fact for the project.",
        }
        capture.append_log(self.repo, [entry])
        self.assertIsNotNone(capture.find_candidate(self.repo, "abcd1234"))
        run = self.cli("accept", "abcd1234")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(len(self.store().current()), 1)


class MeasuresRows(Isolated):
    def test_helpers_append_0600_and_report_tallies(self) -> None:
        path = measures.measures_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("", encoding="utf-8")
        os.chmod(path, 0o644)
        measures.record_capture(self.repo, "s1", [
            {"verdict": "new", "action": "stored"},
            {"verdict": "resighting", "action": "resighted"},
        ], auto_write=True, at="2026-12-26")
        measures.record_recall(self.repo, "s1", 3, at="2026-12-26")
        measures.record_rule_denial(self.repo, "s1", ["rule/repo/no-full-suite"], at="2026-12-26")
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        with path.open("a", encoding="utf-8") as handle:
            handle.write("{not json\n")
        report = measures.build_report(self.repo)
        self.assertEqual(report["capture"]["events"], 1)
        self.assertEqual(report["capture"]["candidates"], 2)
        self.assertEqual(report["capture"]["actions"], {"resighted": 1, "stored": 1})
        self.assertEqual(report["capture"]["verdicts"], {"new": 1, "resighting": 1})
        self.assertEqual(report["recalls"], {"events": 1, "records": 3})
        self.assertEqual(report["rule_denials"], {"events": 1, "count": 1})

    def test_report_counts_store_statuses_and_json(self) -> None:
        store = self.store()
        store.admit(ms.make_record(type_="rule", scope="repo", subject="a", statement="Always run the linter before every commit."))
        store.admit(ms.make_record(type_="rule", scope="repo", subject="b", statement="Always run the linter before every single commit."))
        store.admit(ms.make_record(type_="rule", scope="repo", subject="c", statement="Never skip the linter before every commit."))
        store.put({**ms.make_record(type_="rule", scope="repo", subject="d", statement="Run docs checks too."), "status": ms.SUPERSEDED})
        self.hook(PLAIN_PROMPT)
        human = self.cli("report")
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("store counts:", human.stdout)
        self.assertIn("capture:", human.stdout)
        self.assertIn("actions: stored 1", human.stdout)
        self.assertIn("recalls:", human.stdout)
        self.assertIn("rule denials:", human.stdout)
        data = json.loads(self.cli("report", "--json").stdout)
        self.assertEqual(data["store"]["repo"]["total"], 5)
        self.assertEqual(data["store"]["repo"]["current"], 3)
        self.assertEqual(data["store"]["repo"]["contested"], 1)
        self.assertEqual(data["store"]["repo"]["superseded"], 1)
        self.assertEqual(data["store"]["repo"]["live"], 4)
        self.assertEqual(data["capture"]["actions"], {"stored": 1})


class EvalRows(Isolated):
    def test_eval_capture_duplicates_and_rule_adherence_human_and_json(self) -> None:
        self.hook(PLAIN_PROMPT)
        entries = capture.read_log(self.repo)
        entry_id = entries[0]["id"]
        capture_labels = self.write_labels("capture.jsonl", [
            {"id": entry_id, "keep": True},
            {"statement": PLAIN_PROMPT, "keep": True},
            {"statement": "Remember: this was never captured at all.", "keep": True},
            {"statement": PLAIN_PROMPT, "keep": False},
        ])
        duplicate_labels = self.write_labels("duplicates.jsonl", [
            {"id": "a", "duplicate": True},
            {"id": "b", "duplicate": False},
            {"id": "c", "duplicate": False},
            {"id": "d", "duplicate": False},
        ])
        rule_labels = self.write_labels("rules.jsonl", [
            {"rule": "rule/repo/a", "adhered": True},
            {"rule": "rule/repo/b", "followed": "yes"},
            {"rule": "rule/repo/c", "adhered": False},
            {"rule": "rule/repo/d", "ok": True},
        ])
        args = ("eval", "--capture-labels", str(capture_labels), "--duplicate-labels", str(duplicate_labels), "--rule-labels", str(rule_labels))
        human = self.cli(*args)
        self.assertEqual(human.returncode, 0, human.stderr)
        self.assertIn("duplicate rate: 0.2500 (1/4, labels)", human.stdout)
        self.assertIn("capture precision: 0.6667 (tp 2, fp 1)", human.stdout)
        self.assertIn("capture recall: 0.6667 (tp 2, fn 1)", human.stdout)
        self.assertIn("rule adherence: 0.7500 (3/4)", human.stdout)
        data = json.loads(self.cli(*args, "--json").stdout)
        self.assertEqual(data["duplicate_rate"], 0.25)
        self.assertEqual(data["capture_precision"], 0.6667)
        self.assertEqual(data["capture_recall"], 0.6667)
        self.assertEqual(data["rule_adherence"], 0.75)
        self.assertEqual(data["capture"], {"true_positive": 2, "false_positive": 1, "false_negative": 1, "true_negative": 0})

    def test_eval_duplicate_rate_defaults_to_capture_verdicts(self) -> None:
        self.hook(PLAIN_PROMPT)
        self.hook(PLAIN_PROMPT, turn_id="t2")
        data = json.loads(self.cli("eval", "--json").stdout)
        self.assertEqual(data["duplicates"]["source"], "candidates")
        self.assertEqual(data["duplicates"], {"source": "candidates", "total": 2, "duplicates": 1})
        self.assertEqual(data["duplicate_rate"], 0.5)
        self.assertIsNone(data["capture_precision"])
        self.assertIsNone(data["capture_recall"])
        self.assertIsNone(data["rule_adherence"])

    def test_eval_tolerates_non_string_verdict_and_action(self) -> None:
        capture.append_log(self.repo, [{"id": "x", "at": ms.today(), "verdict": ["weird"], "action": {"a": 1}}])
        run = self.cli("eval", "--json")
        self.assertEqual(run.returncode, 0, run.stderr)
        data = json.loads(run.stdout)
        self.assertEqual(data["duplicates"], {"source": "candidates", "total": 1, "duplicates": 0})

    def test_eval_missing_label_file_is_refused(self) -> None:
        run = self.cli("eval", "--capture-labels", str(Path(self.tmp.name) / "missing.jsonl"))
        self.assertEqual(run.returncode, 2)
        self.assertIn("refused:", run.stderr)


if __name__ == "__main__":
    unittest.main()
