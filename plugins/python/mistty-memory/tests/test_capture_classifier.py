"""Tests for the Stage 3A capture classifier shadow pass. Stdlib only, no network."""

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
import capture_classifier as cc  # noqa: E402
import config  # noqa: E402
import measures  # noqa: E402
import memory_store as ms  # noqa: E402
import mistral  # noqa: E402
import shadow  # noqa: E402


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
        return json.loads((FIXTURES / name).read_text(encoding="utf-8"))

    def transport_for(self, names: list[str], key: str = "test-key"):
        fixture_list = [self.fixture(name) for name in names]
        calls: list[dict] = []

        def transport(url, headers, body, timeout_seconds):
            index = len(calls)
            calls.append({"url": url, "headers": dict(headers), "body": body, "timeout": timeout_seconds})
            fixture = fixture_list[index]
            return 200, json.dumps(fixture["response"]).encode("utf-8")

        os.environ["MISTRAL_API_KEY"] = key
        return transport, calls

    def write_cache(self, model: str, prompt_version: str, messages: list, schema: dict, value: object) -> Path:
        digest = mistral.request_hash(model, prompt_version, messages, schema)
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
    def test_config_capture_classifier_default_off_and_reads_shadow(self) -> None:
        self.assertEqual(config.capture_classifier(self.root), "off")
        self.assertEqual(config.load_config(self.root)["capture_classifier"], "off")
        self.write_config({"capture_classifier": "shadow"})
        self.assertEqual(config.capture_classifier(self.root), "shadow")
        for invalid in ("yes", 1, None, ["shadow"]):
            self.write_config({"capture_classifier": invalid})
            self.assertEqual(config.capture_classifier(self.root), "off")

    def test_bounded_input_redacts_and_caps_code_points(self) -> None:
        prompt = "token=SECRET123 " + "\U0001f600" * 5000
        bounded = cc.bounded_input(prompt)
        self.assertNotIn("SECRET123", bounded)
        self.assertEqual(len(bounded), cc.CLASSIFIER_MAX_CHARS)
        self.assertTrue(bounded.endswith("\U0001f600"))
        messages = cc.gate_messages(prompt)
        self.assertEqual([item["role"] for item in messages], ["system", "user"])
        self.assertEqual(json.loads(messages[1]["content"]), {"message": bounded})
        self.assertNotIn("SECRET123", messages[1]["content"])

    def test_normalize_candidates_cleans_redacts_dedups_and_caps(self) -> None:
        result = {
            "candidates": [
                {
                    "type": "rule",
                    "scope": "repo",
                    "subject": "Bad Slug!",
                    "statement": "  Keep token=SECRET123 in the rule.  ",
                    "why": "why token=SECRET123",
                    "how_to_apply": "use token=SECRET123",
                },
                {
                    "type": "rule",
                    "scope": "repo",
                    "subject": "duplicate",
                    "statement": "Keep token=[REDACTED] in the rule.",
                    "why": "",
                    "how_to_apply": "",
                },
                {"type": "rule", "scope": "repo", "subject": "blank", "statement": "   ", "why": "", "how_to_apply": ""},
                {"type": "bogus", "scope": "repo", "subject": "x", "statement": "Dropped type.", "why": "", "how_to_apply": ""},
                {"type": "rule", "scope": "repo", "subject": "good-slug", "statement": "Second kept rule.", "why": "", "how_to_apply": ""},
                {"type": "preference", "scope": "global", "subject": "third", "statement": "Third kept rule.", "why": "", "how_to_apply": ""},
                {"type": "decision", "scope": "repo", "subject": "fourth", "statement": "Fourth kept rule.", "why": "", "how_to_apply": ""},
                {"type": "rule", "scope": "repo", "subject": "fifth", "statement": "Fifth kept rule.", "why": "", "how_to_apply": ""},
                {"type": "rule", "scope": "repo", "subject": "sixth", "statement": "Sixth kept rule.", "why": "", "how_to_apply": ""},
            ]
        }
        out = cc.normalize_candidates(result, "t1")
        self.assertEqual(len(out), 5)
        self.assertEqual(out[0]["statement"], "Keep token=[REDACTED] in the rule.")
        self.assertEqual(out[0]["subject"], ms.subject_for(out[0]["statement"]))
        self.assertEqual(out[0]["id"], capture.candidate_id("t1", out[0]["statement"]))
        self.assertEqual(out[0]["why"], "why token=[REDACTED]")
        self.assertEqual(out[0]["how_to_apply"], "use token=[REDACTED]")
        self.assertEqual(out[1]["subject"], "good-slug")
        self.assertEqual(len({item["statement"] for item in out}), 5)

    def test_message_content_json_escapes_like_python(self) -> None:
        self.assertEqual(cc.message_content("a \"b\"\n"), '{"message":"a \\"b\\"\\n"}')

    def test_request_hash_matches_twin_contract(self) -> None:
        prompt = "Remember: this repo indents with tabs, never spaces. Answer in French when I write in French."
        self.assertEqual(
            mistral.request_hash("mistral-5-nano", cc.GATE_PROMPT_VERSION, cc.gate_messages(prompt), cc.GATE_SCHEMA),
            "190b2afc3c0ce351cb88d2b7efc626107c562f595f604743c0bc96865f2ec461",
        )
        self.assertEqual(
            mistral.request_hash("ministral-8b-latest", cc.EXTRACT_PROMPT_VERSION, cc.extract_messages(prompt), cc.EXTRACT_SCHEMA),
            "eb121bf475d55d4b550d7adb6f2fd5d5f3c935e7d86761d1d6dca14f04f7186a",
        )


class ShadowCalls(Isolated):
    def test_gate_false_skips_extraction_and_logs_shadow_and_measure(self) -> None:
        transport, calls = self.transport_for(["capture-gate-false.json"])
        prompt = "ok thanks token=SECRET123"
        entry = cc.capture_shadow(
            self.repo,
            "s1",
            prompt,
            "t1",
            root=self.root,
            at="2026-12-26",
            transport=transport,
        )
        self.assertEqual(len(calls), 1)
        self.assertEqual(entry, {
            "event": "shadow_capture",
            "at": "2026-12-26",
            "turn_id": "t1",
            "status": "gate_false",
            "gate": False,
            "model_gate": "mistral-5-nano",
            "model_extract": "ministral-8b-latest",
            "candidates": [],
        })
        body = calls[0]["body"].decode("utf-8")
        self.assertNotIn("SECRET123", body)
        self.assertIn("token=[REDACTED]", body)
        path = shadow.shadow_path(self.repo, self.root)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(shadow.read_shadow(self.repo, self.root), [entry])
        self.assertEqual(
            path.read_text(encoding="utf-8"),
            '{"event": "shadow_capture", "at": "2026-12-26", "turn_id": "t1", "status": "gate_false", '
            '"gate": false, "model_gate": "mistral-5-nano", "model_extract": "ministral-8b-latest", "candidates": []}\n',
        )
        self.assertNotIn("SECRET123", path.read_text(encoding="utf-8"))
        rows = measures.read_measures(self.root)
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["event"], "model_call")
        self.assertEqual(row["task"], "capture_gate")
        self.assertEqual(row["model"], "mistral-5-nano")
        self.assertEqual(row["prompt_version"], "capture-gate-v1")
        self.assertEqual(row["status"], "ok")
        self.assertEqual(row["prompt_tokens"], 25)
        self.assertEqual(row["completion_tokens"], 5)
        self.assertEqual(row["cache_hit"], False)
        self.assertEqual(row["attempts"], 1)
        self.assertGreater(row["cost_eur"], 0)
        self.assertNotIn("SECRET123", measures.measures_path(self.root).read_text(encoding="utf-8"))

    def test_gate_true_extracts_candidates_and_logs_two_calls(self) -> None:
        transport, calls = self.transport_for(["capture-gate-true.json", "capture-extract.json"])
        prompt = "Remember: this repo indents with tabs, never spaces. Answer in French when I write in French."
        entry = cc.capture_shadow(
            self.repo,
            "s1",
            prompt,
            "t1",
            root=self.root,
            at="2026-12-26",
            transport=transport,
        )
        self.assertEqual(len(calls), 2)
        self.assertEqual(entry["status"], "ok")
        self.assertEqual(entry["gate"], True)
        candidates = entry["candidates"]
        self.assertEqual(len(candidates), 2)
        self.assertEqual(candidates[0]["id"], capture.candidate_id("t1", "This repo indents with tabs, never spaces."))
        self.assertEqual(candidates[0]["subject"], "indent-with-tabs")
        self.assertEqual(candidates[0]["how_to_apply"], "Use tabs for indentation.")
        self.assertEqual(candidates[1]["scope"], "global")
        first = json.loads(calls[0]["body"])
        second = json.loads(calls[1]["body"])
        self.assertEqual(first["model"], "mistral-5-nano")
        self.assertEqual(second["model"], "ministral-8b-latest")
        self.assertEqual(first["messages"], cc.gate_messages(prompt))
        self.assertEqual(second["messages"], cc.extract_messages(prompt))
        self.assertEqual(first["response_format"], {"type": "json_object"})
        rows = measures.read_measures(self.root)
        self.assertEqual([row["task"] for row in rows], ["capture_gate", "capture_extract"])
        self.assertEqual([row["prompt_version"] for row in rows], ["capture-gate-v1", "capture-extract-v1"])
        self.assertEqual([row["model"] for row in rows], ["mistral-5-nano", "ministral-8b-latest"])
        self.assertEqual(shadow.read_shadow(self.repo, self.root), [entry])

    def test_gate_error_and_extract_error_are_fail_open(self) -> None:
        self.write_config({"mistral_max_retries": 0})
        os.environ["MISTRAL_API_KEY"] = "test-key"

        def failing(url, headers, body, timeout_seconds):
            return 500, "{}"

        entry = cc.capture_shadow(
            self.repo, "s1", "Remember: something.", "t1", root=self.root, at="2026-12-26", transport=failing
        )
        self.assertEqual((entry["status"], entry["gate"], entry["candidates"]), ("error", False, []))
        rows = measures.read_measures(self.root)
        self.assertEqual(rows[-1]["status"], "error")
        self.assertEqual(rows[-1]["error"], "http_500")

        gate_fixture = self.fixture("capture-gate-true.json")
        calls = {"n": 0}

        def extract_bad(url, headers, body, timeout_seconds):
            calls["n"] += 1
            if calls["n"] == 1:
                return 200, json.dumps(gate_fixture["response"]).encode("utf-8")
            return 200, json.dumps({"choices": [{"message": {"content": "not json"}}]}).encode("utf-8")

        entry = cc.capture_shadow(
            self.repo, "s1", "Remember: something.", "t2", root=self.root, at="2026-12-26", transport=extract_bad
        )
        self.assertEqual((entry["status"], entry["gate"], entry["candidates"]), ("error", True, []))
        self.assertEqual(measures.read_measures(self.root)[-1]["error"], "bad_json")


class HookAndEval(Isolated):
    def test_hook_shadow_uses_cache_and_keeps_deterministic_capture(self) -> None:
        prompt = "Remember: purge the deploy cache every Friday morning."
        self.write_config({"capture_classifier": "shadow"})
        self.write_cache(
            "mistral-5-nano",
            cc.GATE_PROMPT_VERSION,
            cc.gate_messages(prompt),
            cc.GATE_SCHEMA,
            {"has_memory": True},
        )
        extraction = {
            "candidates": [{
                "type": "decision",
                "scope": "repo",
                "subject": "deploy-cache",
                "statement": "Purge the deploy cache every Friday morning.",
                "why": "",
                "how_to_apply": "",
            }]
        }
        self.write_cache(
            "ministral-8b-latest",
            cc.EXTRACT_PROMPT_VERSION,
            cc.extract_messages(prompt),
            cc.EXTRACT_SCHEMA,
            extraction,
        )
        run = self.hook(prompt)
        self.assertEqual((run.returncode, run.stdout), (0, ""))
        entries = shadow.read_shadow(self.repo, self.root)
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["status"], "ok")
        self.assertEqual(entries[0]["gate"], True)
        self.assertEqual(entries[0]["candidates"][0]["statement"], "Purge the deploy cache every Friday morning.")
        store = ms.Store.for_scope("repo", self.repo)
        self.assertEqual(len(store.current()), 1)
        rows = measures.read_measures(self.root)
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[-2]["event"], "model_call")
        self.assertEqual(rows[-2]["cache_hit"], True)
        self.assertEqual(rows[-1]["event"], "model_call")
        self.assertEqual(rows[-1]["cache_hit"], True)
        self.assertEqual(stat.S_IMODE(shadow.shadow_path(self.repo, self.root).stat().st_mode), 0o600)

    def test_hook_default_off_writes_no_shadow_log(self) -> None:
        self.hook("Remember: purge the deploy cache every Friday morning.")
        self.assertFalse(shadow.shadow_path(self.repo, self.root).exists())
        self.assertEqual(len(measures.read_measures(self.root)), 1)

    def test_eval_scores_shadow_capture(self) -> None:
        entry = {
            "event": "shadow_capture",
            "at": "2026-12-26",
            "turn_id": "t1",
            "status": "ok",
            "gate": True,
            "model_gate": "mistral-5-nano",
            "model_extract": "ministral-8b-latest",
            "candidates": [
                {"id": "a", "type": "rule", "scope": "repo", "subject": "a", "statement": "Keep alpha rule.", "why": "", "how_to_apply": ""},
                {"id": "b", "type": "rule", "scope": "repo", "subject": "b", "statement": "Keep beta rule.", "why": "", "how_to_apply": ""},
            ],
        }
        shadow.append_shadow(self.repo, entry, self.root)
        shadow.append_shadow(self.repo, {**entry, "status": "gate_false", "candidates": []}, self.root)
        labels = Path(self.tmp.name) / "capture.jsonl"
        labels.write_text("".join(
            json.dumps(row) + "\n"
            for row in [
                {"id": "a", "keep": True},
                {"statement": "Keep beta rule.", "keep": False},
                {"statement": "Keep gamma rule.", "keep": True},
                {"statement": "Keep delta rule.", "keep": False},
            ]
        ), encoding="utf-8")
        result = measures.evaluate(self.repo, self.root, capture_labels=labels)
        self.assertEqual(result["capture_shadow"], {"true_positive": 1, "false_positive": 1, "false_negative": 1, "true_negative": 1})
        self.assertEqual(result["shadow_capture_precision"], 0.5)
        self.assertEqual(result["shadow_capture_recall"], 0.5)
        human = measures.format_eval(result)
        self.assertIn("shadow capture precision: 0.5000 (tp 1, fp 1)", human)
        self.assertIn("shadow capture recall: 0.5000 (tp 1, fn 1)", human)

    def test_shadow_log_prunes_old_and_caps_entries(self) -> None:
        for index in range(205):
            shadow.append_shadow(self.repo, {"event": "shadow_capture", "at": ms.today(), "turn_id": f"t{index}"}, self.root)
        self.assertEqual(len(shadow.read_shadow(self.repo, self.root)), shadow.SHADOW_MAX_ENTRIES)
        shadow.append_shadow(self.repo, {"event": "shadow_capture", "at": "2000-01-01", "turn_id": "old"}, self.root)
        entries = shadow.read_shadow(self.repo, self.root)
        self.assertEqual(len(entries), shadow.SHADOW_MAX_ENTRIES)
        self.assertTrue(all(item["turn_id"] != "old" for item in entries))


if __name__ == "__main__":
    unittest.main()
