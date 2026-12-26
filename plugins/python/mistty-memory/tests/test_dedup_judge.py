"""Tests for the Stage 3B dedup residue judge shadow pass. Stdlib only, no network."""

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
FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "mistty-memory" / "mistral"
CAPTURE_HOOK = PLUGIN / "hooks" / "memory_capture.py"
sys.path.insert(0, str(PLUGIN / "lib"))

import capture  # noqa: E402
import config  # noqa: E402
import dedup_judge as dj  # noqa: E402
import measures  # noqa: E402
import memory_store as ms  # noqa: E402
import mistral  # noqa: E402
import shadow  # noqa: E402

BASE_STATEMENT = "Always alpha beta gamma delta epsilon zeta"
CANDIDATE_STATEMENT = "Always alpha beta gamma delta epsilon eta"
SAMPLE_CANDIDATE = "Run only the targeted tests for each change, never the whole suite."
SAMPLE_RECORD = "Run only the targeted tests for each change, but always run the whole suite."


class Isolated(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name) / "home"
        self.repo = Path(self.tmp.name) / "repo"
        (self.repo / ".git").mkdir(parents=True)
        self.root = self.home / "mistty-hub" / "memory"
        self.saved = {name: os.environ.get(name) for name in ("VIBE_HOME", "MISTRAL_API_KEY")}
        os.environ["VIBE_HOME"] = str(self.home)
        os.environ.pop("MISTRAL_API_KEY", None)
        self.addCleanup(self.restore_env)

    def restore_env(self) -> None:
        for name, value in self.saved.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value

    def env(self) -> dict[str, str]:
        return {**os.environ, "VIBE_HOME": str(self.home), "TZ": "UTC"}

    def write_config(self, value: object) -> Path:
        path = self.root / "config.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding="utf-8")
        return path

    def fixture(self, name: str) -> dict:
        return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))

    def store(self) -> ms.Store:
        return ms.Store(self.root / ms.repo_hash(self.repo))

    def record(self, statement: str) -> dict:
        return ms.make_record(
            type_="rule",
            scope="repo",
            subject=ms.subject_for(statement),
            statement=statement,
            origin="capture",
        )

    def add_contested_pair(self) -> tuple[dict, dict]:
        store = self.store()
        base = self.record(BASE_STATEMENT)
        candidate = self.record(CANDIDATE_STATEMENT)
        self.assertEqual(store.admit(base)[0], ms.NEW)
        verdict, match = store.admit(candidate)
        self.assertEqual(verdict, ms.CONTESTED)
        self.assertIsNotNone(match)
        return base, candidate

    def transport_for(self, names: list[str], key: str = "test-key"):
        fixtures = [self.fixture(name) for name in names]
        calls: list[dict] = []
        os.environ["MISTRAL_API_KEY"] = key

        def transport(url, headers, body, timeout_seconds):
            index = len(calls)
            calls.append({"url": url, "headers": dict(headers), "body": body, "timeout": timeout_seconds})
            return 200, json.dumps(fixtures[index]["response"]).encode("utf-8")

        return transport, calls

    def write_cache(self, model: str, messages: list, schema: dict, value: object) -> Path:
        digest = mistral.request_hash(model, dj.DEDUP_PROMPT_VERSION, messages, schema)
        directory = self.root / "cache" / "mistral"
        directory.mkdir(parents=True, mode=0o700, exist_ok=True)
        path = directory / f"{digest}.json"
        path.write_text(json.dumps({"value": value}), encoding="utf-8")
        os.chmod(path, 0o600)
        return path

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
            [sys.executable, str(CAPTURE_HOOK)],
            input=json.dumps(event),
            capture_output=True,
            text=True,
            env=self.env(),
            check=True,
        )


class ConfigAndHelpers(Isolated):
    def test_config_dedup_judge_default_off_and_reads_shadow(self) -> None:
        self.assertEqual(config.dedup_judge(self.root), "off")
        self.assertEqual(config.load_config(self.root)["dedup_judge"], "off")
        self.write_config({"dedup_judge": "shadow"})
        self.assertEqual(config.dedup_judge(self.root), "shadow")
        for invalid in ("yes", 1, None, ["shadow"]):
            self.write_config({"dedup_judge": invalid})
            self.assertEqual(config.dedup_judge(self.root), "off")

    def test_bounded_statement_redacts_and_caps_code_points(self) -> None:
        statement = "token=SECRET123 " + "\U0001f600" * 5000
        bounded = dj.bounded_statement(statement)
        self.assertNotIn("SECRET123", bounded)
        self.assertEqual(len(bounded), dj.DEDUP_MAX_CHARS)
        self.assertTrue(bounded.endswith("\U0001f600"))
        messages = dj.dedup_messages(statement, "right token=SECRET456")
        self.assertEqual([item["role"] for item in messages], ["system", "user"])
        payload = json.loads(messages[1]["content"])
        self.assertEqual(payload["candidate"], bounded)
        self.assertEqual(payload["record"], "right token=[REDACTED]")
        self.assertNotIn("SECRET", messages[1]["content"])

    def test_normalize_verdict_redacts_and_trims_reason(self) -> None:
        self.assertEqual(
            dj.normalize_verdict({"verdict": "same", "reason": "  token=SECRET123  "}),
            ("same", "token=[REDACTED]"),
        )
        self.assertEqual(dj.normalize_verdict({"verdict": "unsure", "reason": "x" * 400}), ("unsure", "x" * 300))
        for invalid in (
            None,
            {},
            {"verdict": "maybe", "reason": ""},
            {"verdict": "same"},
            {"verdict": "same", "reason": 1},
            {"verdict": ["same"], "reason": ""},
        ):
            self.assertIsNone(dj.normalize_verdict(invalid))

    def test_pair_id_statements_key_and_request_hash_match_twin_contract(self) -> None:
        candidate = self.record(SAMPLE_CANDIDATE)
        record = self.record(SAMPLE_RECORD)
        self.assertEqual(dj.pair_id(candidate["content_hash"], record["content_hash"]), "998cd14ce719ad01")
        self.assertEqual(dj.pair_id(record["content_hash"], candidate["content_hash"]), "998cd14ce719ad01")
        self.assertEqual(
            dj.statements_key(SAMPLE_RECORD, SAMPLE_CANDIDATE),
            dj.statements_key(SAMPLE_CANDIDATE, SAMPLE_RECORD),
        )
        self.assertEqual(
            mistral.request_hash(
                "ministral-8b-latest",
                dj.DEDUP_PROMPT_VERSION,
                dj.dedup_messages(SAMPLE_CANDIDATE, SAMPLE_RECORD),
                dj.DEDUP_SCHEMA,
            ),
            "7f14fafe72f4342bc606ead7a396d28e8512337d34f8b9c85d6b8741804d508c",
        )


class ShadowCalls(Isolated):
    def test_store_contested_pair_is_judged_without_changing_store(self) -> None:
        base, candidate = self.add_contested_pair()
        transport, calls = self.transport_for(["dedup-contradicts"])
        before = self.store().records()
        entries = dj.dedup_shadow(
            self.repo,
            "s1",
            [],
            before,
            "t1",
            root=self.root,
            at="2026-12-26",
            transport=transport,
        )
        self.assertEqual(len(entries), 1)
        self.assertEqual(len(calls), 1)
        entry = entries[0]
        self.assertEqual(entry["event"], "shadow_dedup")
        self.assertEqual(entry["at"], "2026-12-26")
        self.assertEqual(entry["turn_id"], "t1")
        self.assertEqual(entry["pair_id"], dj.pair_id(base["content_hash"], candidate["content_hash"]))
        self.assertEqual(entry["source"], "store")
        self.assertIsNone(entry["candidate_id"])
        self.assertEqual(entry["candidate_hash"], candidate["content_hash"])
        self.assertEqual(entry["record_hash"], base["content_hash"])
        self.assertEqual(entry["candidate_statement"], CANDIDATE_STATEMENT)
        self.assertEqual(entry["record_statement"], BASE_STATEMENT)
        self.assertEqual(entry["jaccard"], 0.75)
        self.assertEqual(entry["status"], "ok")
        self.assertEqual(entry["verdict"], "contradicts")
        self.assertEqual(entry["reason"], "One skips the full suite and the other requires it.")
        self.assertEqual(entry["model"], "ministral-8b-latest")
        path = shadow.shadow_path(self.repo, self.root)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(shadow.read_shadow(self.repo, self.root), [entry])
        body = json.loads(calls[0]["body"])
        self.assertEqual(body["model"], "ministral-8b-latest")
        self.assertEqual(body["messages"], dj.dedup_messages(CANDIDATE_STATEMENT, BASE_STATEMENT))
        rows = measures.read_measures(self.root)
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual((row["task"], row["model"], row["prompt_version"]), ("dedup_judge", "ministral-8b-latest", "dedup-judge-v1"))
        self.assertEqual((row["status"], row["prompt_tokens"], row["completion_tokens"]), ("ok", 64, 19))
        self.assertGreater(row["cost_eur"], 0)
        self.assertNotIn("SECRET", measures.measures_path(self.root).read_text(encoding="utf-8"))
        after = self.store().records()
        self.assertEqual(after, before)
        self.assertEqual(len(self.store().current()), 1)
        self.assertEqual(len(self.store().live()), 2)

    def test_logged_pair_is_skipped_on_next_call(self) -> None:
        base, candidate = self.add_contested_pair()
        transport, calls = self.transport_for(["dedup-same"])
        live = self.store().records()
        first = dj.dedup_shadow(self.repo, "s1", [], live, "t1", root=self.root, at="2026-12-26", transport=transport)
        self.assertEqual(len(first), 1)
        second = dj.dedup_shadow(self.repo, "s1", [], live, "t2", root=self.root, at="2026-12-26", transport=transport)
        self.assertEqual(second, [])
        self.assertEqual(len(calls), 1)
        self.assertEqual(first[0]["pair_id"], dj.pair_id(base["content_hash"], candidate["content_hash"]))

    def test_store_pair_with_superseded_target_is_skipped(self) -> None:
        base, _ = self.add_contested_pair()
        store = self.store()
        store.put({**base, "status": ms.SUPERSEDED, "superseded_by": "other"})
        transport, calls = self.transport_for(["dedup-same"])
        entries = dj.dedup_shadow(
            self.repo,
            "s1",
            [],
            store.records(),
            "t1",
            root=self.root,
            at="2026-12-26",
            transport=transport,
        )
        self.assertEqual(entries, [])
        self.assertEqual(calls, [])

    def test_candidate_pair_is_judged_after_deterministic_capture(self) -> None:
        base = self.record(BASE_STATEMENT)
        self.assertEqual(self.store().admit(base)[0], ms.NEW)
        live = self.store().records()
        entries = capture.score_turn(CANDIDATE_STATEMENT, live, "t1", at="2026-12-26")
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["verdict"], ms.CONTESTED)
        capture.apply_candidates(self.repo, entries, auto_write=True, root=self.root)
        self.assertEqual(entries[0]["verdict"], ms.CONTESTED)
        transport, calls = self.transport_for(["dedup-same"])
        shadow_entries = dj.dedup_shadow(
            self.repo,
            "s1",
            entries,
            live,
            "t1",
            root=self.root,
            at="2026-12-26",
            transport=transport,
        )
        self.assertEqual(len(shadow_entries), 1)
        self.assertEqual(len(calls), 1)
        entry = shadow_entries[0]
        self.assertEqual(entry["source"], "candidate")
        self.assertEqual(entry["candidate_id"], entries[0]["id"])
        self.assertEqual(entry["status"], "ok")
        self.assertEqual(entry["verdict"], "same")
        self.assertEqual(entry["jaccard"], 0.75)
        self.assertEqual(entry["candidate_hash"], self.record(CANDIDATE_STATEMENT)["content_hash"])
        self.assertEqual(entry["record_hash"], base["content_hash"])
        self.assertEqual(len(self.store().records()), 2)
        self.assertEqual(self.store().records()[-1]["status"], ms.CONTESTED)

    def test_auto_write_off_still_judges_candidate_preview(self) -> None:
        base = self.record(BASE_STATEMENT)
        self.assertEqual(self.store().admit(base)[0], ms.NEW)
        live = self.store().records()
        entries = capture.score_turn(CANDIDATE_STATEMENT, live, "t1", at="2026-12-26")
        capture.apply_candidates(self.repo, entries, auto_write=False, root=self.root)
        self.assertEqual(entries[0]["verdict"], ms.CONTESTED)
        self.assertEqual(len(self.store().records()), 1)
        transport, calls = self.transport_for(["dedup-unsure"])
        shadow_entries = dj.dedup_shadow(
            self.repo, "s1", entries, live, "t1", root=self.root, at="2026-12-26", transport=transport
        )
        self.assertEqual(len(shadow_entries), 1)
        self.assertEqual(len(calls), 1)
        self.assertEqual(shadow_entries[0]["source"], "candidate")
        self.assertEqual(shadow_entries[0]["verdict"], "unsure")

    def test_five_pair_cap_per_turn_and_remaining_pair_next_turn(self) -> None:
        store = self.store()
        for index in range(6):
            base = self.record(f"Rule {index} alpha beta gamma delta")
            contested = {
                **self.record(f"Rule {index} alpha beta gamma epsilon"),
                "status": ms.CONTESTED,
                "contested_with": base["content_hash"],
            }
            store.put(base)
            store.put(contested)
        live = store.records()
        fixtures = ["dedup-unsure"] * 6
        transport, calls = self.transport_for(fixtures)
        first = dj.dedup_shadow(self.repo, "s1", [], live, "t1", root=self.root, at="2026-12-26", transport=transport)
        self.assertEqual(len(first), 5)
        self.assertEqual(len(calls), 5)
        self.assertEqual(len({entry["pair_id"] for entry in first}), 5)
        second = dj.dedup_shadow(self.repo, "s1", [], live, "t2", root=self.root, at="2026-12-26", transport=transport)
        self.assertEqual(len(second), 1)
        self.assertEqual(len(calls), 6)
        self.assertEqual(len({entry["pair_id"] for entry in first + second}), 6)

    def test_error_is_logged_and_pair_retries_next_turn(self) -> None:
        self.add_contested_pair()
        self.write_config({"mistral_max_retries": 0})
        os.environ["MISTRAL_API_KEY"] = "test-key"

        def failing(url, headers, body, timeout_seconds):
            return 500, "{}"

        live = self.store().records()
        first = dj.dedup_shadow(self.repo, "s1", [], live, "t1", root=self.root, at="2026-12-26", transport=failing)
        self.assertEqual(len(first), 1)
        self.assertEqual((first[0]["status"], first[0]["verdict"], first[0]["reason"]), ("error", None, ""))
        self.assertEqual(measures.read_measures(self.root)[-1]["error"], "http_500")
        transport, calls = self.transport_for(["dedup-different"])
        second = dj.dedup_shadow(self.repo, "s1", [], live, "t2", root=self.root, at="2026-12-26", transport=transport)
        self.assertEqual(len(second), 1)
        self.assertEqual(len(calls), 1)
        self.assertEqual((second[0]["status"], second[0]["verdict"]), ("ok", "different"))
        self.assertEqual(len(shadow.read_shadow(self.repo, self.root)), 2)


class HookAndEval(Isolated):
    def test_hook_shadow_judges_store_pair_from_cache(self) -> None:
        base, candidate = self.add_contested_pair()
        self.write_config({"dedup_judge": "shadow"})
        self.write_cache(
            "ministral-8b-latest",
            dj.dedup_messages(candidate["statement"], base["statement"]),
            dj.DEDUP_SCHEMA,
            {"verdict": "same", "reason": "Both say the same rule."},
        )
        before = self.store().records()
        run = self.hook("hello there")
        self.assertEqual((run.returncode, run.stdout), (0, ""))
        entries = shadow.read_shadow(self.repo, self.root)
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["event"], "shadow_dedup")
        self.assertEqual(entries[0]["status"], "ok")
        self.assertEqual(entries[0]["verdict"], "same")
        self.assertEqual(entries[0]["source"], "store")
        rows = measures.read_measures(self.root)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["event"], "model_call")
        self.assertEqual(rows[0]["cache_hit"], True)
        self.assertEqual(self.store().records(), before)

    def test_hook_default_off_skips_dedup_judge(self) -> None:
        self.add_contested_pair()
        self.hook("hello there")
        self.assertFalse(shadow.shadow_path(self.repo, self.root).exists())
        self.assertEqual(measures.read_measures(self.root), [])

    def test_eval_scores_dedup_shadow_and_false_supersedes(self) -> None:
        def shadow_entry(pair: str, left: str, right: str, status: str, verdict: str | None) -> None:
            shadow.append_shadow(self.repo, {
                "event": "shadow_dedup",
                "at": "2026-12-26",
                "turn_id": "t1",
                "pair_id": pair,
                "source": "store",
                "candidate_id": None,
                "candidate_hash": "a",
                "record_hash": "b",
                "candidate_statement": left,
                "record_statement": right,
                "jaccard": 0.75,
                "status": status,
                "verdict": verdict,
                "reason": "",
                "model": "ministral-8b-latest",
            }, self.root)

        shadow_entry("pair-a", "Left A rule.", "Right A rule.", "ok", "contradicts")
        shadow_entry("pair-b", "Left B rule.", "Right B rule.", "ok", "same")
        shadow_entry("pair-c", "Left C rule.", "Right C rule.", "error", None)
        labels = Path(self.tmp.name) / "dedup.jsonl"
        labels.write_text("".join(
            json.dumps(row) + "\n"
            for row in [
                {"pair_id": "pair-a", "verdict": "same"},
                {"left": "Right B rule.", "right": "Left B rule.", "verdict": "same"},
                {"pair_id": "pair-c", "verdict": "different"},
                {"pair_id": "missing", "left": "Other left.", "right": "Other right.", "verdict": "unsure"},
            ]
        ), encoding="utf-8")
        result = measures.evaluate(self.repo, self.root, dedup_labels=labels)
        self.assertEqual(result["dedup_judge"], {"total": 4, "agreed": 1, "false_supersedes": 1})
        self.assertEqual(result["dedup_judge_agreement"], 0.25)
        human = measures.format_eval(result)
        self.assertIn("dedup judge agreement: 0.2500 (agreed 1/4)", human)
        self.assertIn("dedup judge false supersedes: 1", human)


if __name__ == "__main__":
    unittest.main()
