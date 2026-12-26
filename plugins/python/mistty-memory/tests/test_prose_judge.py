"""Tests for the Stage 3C prose rule judge shadow pass. Stdlib only, no network."""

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
REPLY_HOOK = PLUGIN / "hooks" / "rule_check_reply.py"
sys.path.insert(0, str(PLUGIN / "lib"))

import config  # noqa: E402
import measures  # noqa: E402
import memory_store as ms  # noqa: E402
import mistral  # noqa: E402
import prose_judge as pj  # noqa: E402
import shadow  # noqa: E402

RULE = "Always answer in short sentences."
LONG_REPLY = (
    "The build is broken because the configuration file has a missing comma "
    "and the deployment script cannot parse it."
)
PRIMARY_HASH = "ed8433338b861f8e6c572b4083009d83b78564f4d3a00d920610c1b3bc5c79f1"
FALLBACK_VERSION_HASH = "3c1dd35affd74f15104e588e8c93e819226d67ce1951d0a3ac5c6d5791d73400"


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

    def add_rule(self, statement: str = RULE, subject: str = "short-answers", **extra) -> dict:
        record = ms.make_record(
            type_="rule",
            scope="repo",
            subject=subject,
            statement=statement,
            origin="capture",
            **extra,
        )
        self.assertEqual(self.store().admit(record)[0], ms.NEW)
        return record

    def transport_for(self, names: list[str], key: str = "test-key"):
        fixtures = [self.fixture(name) for name in names]
        calls: list[dict] = []
        os.environ["MISTRAL_API_KEY"] = key

        def transport(url, headers, body, timeout_seconds):
            index = len(calls)
            calls.append({"url": url, "headers": dict(headers), "body": body, "timeout": timeout_seconds})
            return 200, json.dumps(fixtures[index]["response"]).encode("utf-8")

        return transport, calls

    def write_cache(self, model: str, version: str, messages: list, schema: dict, value: object) -> Path:
        digest = mistral.request_hash(model, version, messages, schema)
        directory = self.root / "cache" / "mistral"
        directory.mkdir(parents=True, mode=0o700, exist_ok=True)
        path = directory / f"{digest}.json"
        path.write_text(json.dumps({"value": value}), encoding="utf-8")
        os.chmod(path, 0o600)
        return path

    def hook(self, reply: str = LONG_REPLY, *, parent: str | None = None, turn_id: str = "t1") -> subprocess.CompletedProcess[str]:
        event = {
            "hook_event_name": "post_agent",
            "session_id": "s1",
            "parent_session_id": parent,
            "cwd": str(self.repo),
            "response_text": reply,
            "turn_id": turn_id,
        }
        return subprocess.run(
            [sys.executable, str(REPLY_HOOK)],
            input=json.dumps(event),
            capture_output=True,
            text=True,
            env=self.env(),
            check=True,
        )


class ConfigAndHelpers(Isolated):
    def test_config_prose_judge_default_off_and_reads_shadow(self) -> None:
        self.assertEqual(config.prose_judge(self.root), "off")
        self.assertEqual(config.load_config(self.root)["prose_judge"], "off")
        self.write_config({"prose_judge": "shadow"})
        self.assertEqual(config.prose_judge(self.root), "shadow")
        for invalid in ("yes", 1, None, ["shadow"]):
            self.write_config({"prose_judge": invalid})
            self.assertEqual(config.prose_judge(self.root), "off")

    def test_bounded_text_redacts_and_caps_code_points(self) -> None:
        text = "token=SECRET123 " + "\U0001f600" * 5000
        bounded = pj.bounded_text(text)
        self.assertNotIn("SECRET123", bounded)
        self.assertEqual(len(bounded), pj.PROSE_MAX_CHARS)
        self.assertTrue(bounded.endswith("\U0001f600"))
        messages = pj.prose_messages(RULE + " token=SECRET123", LONG_REPLY + " token=SECRET456")
        self.assertEqual([item["role"] for item in messages], ["system", "user"])
        payload = json.loads(messages[1]["content"])
        self.assertEqual(payload, {
            "rule": "Always answer in short sentences. token=[REDACTED]",
            "reply": LONG_REPLY + " token=[REDACTED]",
        })
        self.assertNotIn("SECRET", messages[1]["content"])

    def test_normalize_prose_verdict_valid_and_invalid(self) -> None:
        self.assertEqual(
            pj.normalize_prose_verdict({"violated": True, "how_to_apply": "  token=SECRET123  "}),
            (True, "token=[REDACTED]"),
        )
        self.assertEqual(pj.normalize_prose_verdict({"violated": False, "how_to_apply": ""}), (False, ""))
        self.assertEqual(pj.normalize_prose_verdict({"violated": False, "how_to_apply": "x" * 400}), (False, "x" * 300))
        for invalid in (
            None,
            {},
            {"violated": 1, "how_to_apply": "x"},
            {"violated": "true", "how_to_apply": "x"},
            {"violated": True, "how_to_apply": ""},
            {"violated": True, "how_to_apply": "   "},
            {"violated": False},
            {"violated": False, "how_to_apply": 1},
        ):
            self.assertIsNone(pj.normalize_prose_verdict(invalid))

    def test_request_hashes_match_shared_fixtures_and_twin_contract(self) -> None:
        messages = pj.prose_messages(RULE, LONG_REPLY)
        self.assertEqual(
            mistral.request_hash("shieldstral-1-0-3b", pj.PROSE_PROMPT_VERSION, messages, pj.PROSE_SCHEMA),
            PRIMARY_HASH,
        )
        self.assertEqual(
            mistral.request_hash("shieldstral-1-0-3b", pj.PROSE_FALLBACK_PROMPT_VERSION, messages, pj.PROSE_SCHEMA),
            FALLBACK_VERSION_HASH,
        )
        for name in ("prose-violated", "prose-not-violated", "prose-fallback"):
            fixture = self.fixture(name)
            self.assertEqual(fixture["request"]["messages"], messages)
            self.assertEqual(fixture["schema"], pj.PROSE_SCHEMA)


class ShadowCalls(Isolated):
    def test_unchecked_rule_is_judged_and_store_is_unchanged(self) -> None:
        rule = self.add_rule()
        checked = self.add_rule("Never write notes.", subject="no-notes", check={"kind": "reply_regex", "value": "done"})
        pref = ms.make_record(type_="preference", scope="repo", subject="short", statement="Prefer short answers.")
        self.store().admit(pref)
        transport, calls = self.transport_for(["prose-violated"])
        before = self.store().records()
        entries = pj.prose_shadow(
            self.repo,
            "s1",
            LONG_REPLY,
            "t1",
            root=self.root,
            at="2026-12-26",
            transport=transport,
        )
        self.assertEqual(len(entries), 1)
        self.assertEqual(len(calls), 1)
        entry = entries[0]
        self.assertEqual(entry, {
            "event": "shadow_prose",
            "at": "2026-12-26",
            "turn_id": "t1",
            "rule_key": rule["key"],
            "rule_hash": rule["content_hash"],
            "rule_statement": RULE,
            "status": "ok",
            "violated": True,
            "how_to_apply": "Answer in short sentences.",
            "model": "shieldstral-1-0-3b",
            "prompt_version": "prose-judge-v1",
            "fallback": False,
        })
        self.assertNotEqual(entry["rule_key"], checked["key"])
        path = shadow.shadow_path(self.repo, self.root)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(shadow.read_shadow(self.repo, self.root), entries)
        body = json.loads(calls[0]["body"])
        self.assertEqual(body["model"], "shieldstral-1-0-3b")
        self.assertEqual(body["messages"], pj.prose_messages(RULE, LONG_REPLY))
        rows = measures.read_measures(self.root)
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["task"], rows[0]["model"], rows[0]["prompt_version"]), ("prose_judge", "shieldstral-1-0-3b", "prose-judge-v1"))
        self.assertEqual((rows[0]["status"], rows[0]["prompt_tokens"], rows[0]["completion_tokens"]), ("ok", 61, 17))
        self.assertGreater(rows[0]["cost_eur"], 0)
        self.assertEqual(self.store().records(), before)

    def test_not_violated_fixture_allows_empty_how_to_apply(self) -> None:
        self.add_rule()
        transport, calls = self.transport_for(["prose-not-violated"])
        entries = pj.prose_shadow(
            self.repo, "s1", "Tests pass.", "t1", root=self.root, at="2026-12-26", transport=transport
        )
        self.assertEqual(len(entries), 1)
        self.assertEqual(len(calls), 1)
        self.assertEqual((entries[0]["status"], entries[0]["violated"], entries[0]["how_to_apply"]), ("ok", False, ""))
        self.assertEqual(entries[0]["model"], "shieldstral-1-0-3b")
        self.assertFalse(entries[0]["fallback"])

    def test_model_failure_falls_back_to_dedup_model_and_fallback_prompt(self) -> None:
        self.add_rule()
        self.write_config({"mistral_max_retries": 0})
        os.environ["MISTRAL_API_KEY"] = "test-key"
        fallback = self.fixture("prose-fallback")
        calls: list[dict] = []

        def transport(url, headers, body, timeout_seconds):
            index = len(calls)
            calls.append({"url": url, "headers": dict(headers), "body": body, "timeout": timeout_seconds})
            if index == 0:
                return 500, "{}"
            return 200, json.dumps(fallback["response"]).encode("utf-8")

        entries = pj.prose_shadow(
            self.repo, "s1", LONG_REPLY, "t1", root=self.root, at="2026-12-26", transport=transport
        )
        self.assertEqual(len(entries), 1)
        self.assertEqual(len(calls), 2)
        first, second = (json.loads(call["body"]) for call in calls)
        self.assertEqual(first["model"], "shieldstral-1-0-3b")
        self.assertEqual(second["model"], "ministral-8b-latest")
        self.assertEqual(first["messages"], second["messages"])
        entry = entries[0]
        self.assertEqual((entry["status"], entry["violated"], entry["how_to_apply"]), ("ok", True, "Answer in short sentences."))
        self.assertEqual((entry["model"], entry["prompt_version"], entry["fallback"]), ("ministral-8b-latest", "prose-judge-v1-fallback", True))
        rows = measures.read_measures(self.root)
        self.assertEqual([(row["status"], row["model"], row["prompt_version"]) for row in rows], [
            ("error", "shieldstral-1-0-3b", "prose-judge-v1"),
            ("ok", "ministral-8b-latest", "prose-judge-v1-fallback"),
        ])
        self.assertEqual(rows[0]["error"], "http_500")

    def test_schema_invalid_or_empty_reason_when_violated_falls_back(self) -> None:
        self.add_rule()
        bad = self.fixture("prose-violated")["response"].copy()
        bad["choices"] = [{"message": {"role": "assistant", "content": "{\"violated\": false}"}, "finish_reason": "stop"}]
        fallback = self.fixture("prose-fallback")
        os.environ["MISTRAL_API_KEY"] = "test-key"
        payloads = [bad, fallback["response"]]
        calls: list[dict] = []

        def transport(url, headers, body, timeout_seconds):
            calls.append({"url": url, "headers": dict(headers), "body": body, "timeout": timeout_seconds})
            return 200, json.dumps(payloads[len(calls) - 1]).encode("utf-8")

        entries = pj.prose_shadow(
            self.repo, "s1", LONG_REPLY, "t1", root=self.root, at="2026-12-26", transport=transport
        )
        self.assertEqual(len(calls), 2)
        self.assertEqual(entries[0]["model"], "ministral-8b-latest")
        self.assertTrue(entries[0]["fallback"])
        self.assertEqual(entries[0]["status"], "ok")
        self.assertEqual(measures.read_measures(self.root)[0]["error"], "schema")

    def test_both_models_failing_logs_error_entry_and_no_store_change(self) -> None:
        self.add_rule()
        self.write_config({"mistral_max_retries": 0})
        os.environ["MISTRAL_API_KEY"] = "test-key"
        replies = [(500, "{}"), (400, "{}")]
        calls: list[dict] = []

        def transport(url, headers, body, timeout_seconds):
            calls.append({"url": url, "headers": dict(headers), "body": body, "timeout": timeout_seconds})
            return replies[len(calls) - 1]

        before = self.store().records()
        entries = pj.prose_shadow(
            self.repo, "s1", LONG_REPLY, "t1", root=self.root, at="2026-12-26", transport=transport
        )
        self.assertEqual(len(calls), 2)
        entry = entries[0]
        self.assertEqual((entry["status"], entry["violated"], entry["how_to_apply"]), ("error", None, ""))
        self.assertEqual((entry["model"], entry["prompt_version"], entry["fallback"]), ("ministral-8b-latest", "prose-judge-v1-fallback", True))
        self.assertEqual(measures.read_measures(self.root)[-1]["error"], "http_400")
        self.assertEqual(self.store().records(), before)

    def test_three_rule_cap_per_turn_and_same_turn_skip(self) -> None:
        statements = [
            "Always answer in short sentences.",
            "Never include long logs in replies.",
            "Prefer active voice in final summaries.",
            "Keep explanations focused on changed files.",
        ]
        for index, statement in enumerate(statements):
            self.add_rule(statement, subject=f"short-{index}")
        transport, calls = self.transport_for(["prose-violated"] * 6)
        first = pj.prose_shadow(
            self.repo, "s1", LONG_REPLY, "t1", root=self.root, at="2026-12-26", transport=transport
        )
        self.assertEqual(len(first), 3)
        self.assertEqual(len(calls), 3)
        self.assertEqual(len({entry["rule_key"] for entry in first}), 3)
        second = pj.prose_shadow(
            self.repo, "s1", LONG_REPLY, "t1", root=self.root, at="2026-12-26", transport=transport
        )
        self.assertEqual(second, [])
        self.assertEqual(len(calls), 3)
        third = pj.prose_shadow(
            self.repo, "s1", LONG_REPLY + " Again.", "t2", root=self.root, at="2026-12-27", transport=transport
        )
        self.assertEqual(len(third), 3)
        self.assertEqual(len(calls), 6)

    def test_error_row_skips_rest_of_turn_and_retries_next_turn(self) -> None:
        self.add_rule()
        self.write_config({"mistral_max_retries": 0})
        os.environ["MISTRAL_API_KEY"] = "test-key"

        def failing(url, headers, body, timeout_seconds):
            return 500, "{}"

        first = pj.prose_shadow(
            self.repo, "s1", LONG_REPLY, "t1", root=self.root, at="2026-12-26", transport=failing
        )
        self.assertEqual((first[0]["status"], first[0]["fallback"]), ("error", True))
        same_turn = pj.prose_shadow(
            self.repo, "s1", LONG_REPLY, "t1", root=self.root, at="2026-12-26", transport=failing
        )
        self.assertEqual(same_turn, [])
        transport, calls = self.transport_for(["prose-violated"])
        next_turn = pj.prose_shadow(
            self.repo, "s1", LONG_REPLY, "t2", root=self.root, at="2026-12-27", transport=transport
        )
        self.assertEqual(len(calls), 1)
        self.assertEqual((next_turn[0]["status"], next_turn[0]["violated"]), ("ok", True))
        self.assertEqual(len(shadow.read_shadow(self.repo, self.root)), 2)

    def test_redaction_covers_prompt_and_shadow_log(self) -> None:
        self.add_rule("Always keep token=SECRET123 hidden.", subject="secret-rule")
        response = self.fixture("prose-violated")["response"].copy()
        response["choices"] = [{
            "message": {"role": "assistant", "content": "{\"violated\": true, \"how_to_apply\": \"Use token=SECRET789.\"}"},
            "finish_reason": "stop",
        }]
        os.environ["MISTRAL_API_KEY"] = "test-key"
        calls: list[dict] = []

        def transport(url, headers, body, timeout_seconds):
            calls.append({"body": body})
            return 200, json.dumps(response).encode("utf-8")

        entries = pj.prose_shadow(
            self.repo, "s1", "Reply token=SECRET456.", "t1", root=self.root, at="2026-12-26", transport=transport
        )
        self.assertEqual(entries[0]["rule_statement"], "Always keep token=[REDACTED] hidden.")
        self.assertEqual(entries[0]["how_to_apply"], "Use token=[REDACTED]")
        self.assertNotIn("SECRET", calls[0]["body"].decode("utf-8"))
        log_text = shadow.shadow_path(self.repo, self.root).read_text(encoding="utf-8")
        self.assertNotIn("SECRET", log_text)
        self.assertNotIn("SECRET", measures.measures_path(self.root).read_text(encoding="utf-8"))


class HookAndEval(Isolated):
    def test_hook_shadow_judges_rule_from_cache(self) -> None:
        rule = self.add_rule()
        self.write_config({"prose_judge": "shadow"})
        self.write_cache(
            "shieldstral-1-0-3b",
            pj.PROSE_PROMPT_VERSION,
            pj.prose_messages(RULE, LONG_REPLY),
            pj.PROSE_SCHEMA,
            {"violated": True, "how_to_apply": "Answer in short sentences."},
        )
        before = self.store().records()
        run = self.hook()
        self.assertEqual((run.returncode, run.stdout), (0, ""))
        entries = shadow.read_shadow(self.repo, self.root)
        self.assertEqual(len(entries), 1)
        self.assertEqual((entries[0]["event"], entries[0]["rule_key"], entries[0]["status"], entries[0]["violated"]), (
            "shadow_prose", rule["key"], "ok", True,
        ))
        rows = measures.read_measures(self.root)
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["event"], rows[0]["cache_hit"], rows[0]["task"]), ("model_call", True, "prose_judge"))
        self.assertEqual(self.store().records(), before)

    def test_hook_default_off_and_subagent_skip_prose_judge(self) -> None:
        self.add_rule()
        run = self.hook()
        self.assertEqual((run.returncode, run.stdout), (0, ""))
        self.assertFalse(shadow.shadow_path(self.repo, self.root).exists())
        self.assertEqual(measures.read_measures(self.root), [])
        self.write_config({"prose_judge": "shadow"})
        run = self.hook(parent="parent-1")
        self.assertEqual((run.returncode, run.stdout), (0, ""))
        self.assertFalse(shadow.shadow_path(self.repo, self.root).exists())
        self.assertEqual(measures.read_measures(self.root), [])

    def test_hook_deterministic_deny_still_prints_and_shadow_logs(self) -> None:
        self.add_rule("Never use an em dash.", subject="no-emdash", check={"kind": "reply_regex", "value": "\u2014"})
        self.add_rule()
        self.write_config({"prose_judge": "shadow"})
        self.write_cache(
            "shieldstral-1-0-3b",
            pj.PROSE_PROMPT_VERSION,
            pj.prose_messages(RULE, "All done \u2014 now."),
            pj.PROSE_SCHEMA,
            {"violated": False, "how_to_apply": ""},
        )
        run = self.hook("All done \u2014 now.")
        self.assertEqual(run.returncode, 0)
        self.assertEqual(json.loads(run.stdout), {
            "decision": "deny",
            "reason": "broke the rule 'no-emdash': Never use an em dash.",
        })
        entries = shadow.read_shadow(self.repo, self.root)
        self.assertEqual(len(entries), 1)
        self.assertEqual((entries[0]["rule_key"], entries[0]["violated"]), ("rule/repo/short-answers", False))
        events = [row["event"] for row in measures.read_measures(self.root)]
        self.assertEqual(events, ["rule_denial", "model_call"])

    def test_eval_scores_prose_shadow_agreement_false_blocks_and_retries(self) -> None:
        def shadow_entry(rule_key: str, turn_id: str, status: str, violated: bool | None) -> None:
            shadow.append_shadow(self.repo, {
                "event": "shadow_prose",
                "at": "2026-12-26",
                "turn_id": turn_id,
                "rule_key": rule_key,
                "rule_hash": "a",
                "rule_statement": "Rule.",
                "status": status,
                "violated": violated,
                "how_to_apply": "",
                "model": "shieldstral-1-0-3b",
                "prompt_version": "prose-judge-v1",
                "fallback": False,
            }, self.root)

        shadow_entry("rule/repo/a", "t1", "ok", True)
        shadow_entry("rule/repo/b", "t2", "ok", False)
        shadow_entry("rule/repo/c", "t3", "error", None)
        shadow_entry("rule/repo/d", "t4", "ok", True)
        labels = Path(self.tmp.name) / "prose.jsonl"
        labels.write_text("".join(
            json.dumps(row) + "\n"
            for row in [
                {"rule": "rule/repo/a", "turn_id": "t1", "violated": False},
                {"rule_key": "rule/repo/b", "turn_id": "t2", "violated": False},
                {"rule_key": "rule/repo/c", "turn_id": "t3", "violated": True},
                {"rule_key": "rule/repo/d", "turn_id": "t4", "violated": True, "how_to_apply": "Fix it."},
                {"rule_key": "rule/repo/e", "turn_id": "t5", "violated": False},
            ]
        ), encoding="utf-8")
        result = measures.evaluate(self.repo, self.root, prose_labels=labels)
        self.assertEqual(result["prose_judge"], {"total": 5, "agreed": 2, "false_blocks": 1, "retries": 2})
        self.assertEqual(result["prose_judge_agreement"], 0.4)
        human = measures.format_eval(result)
        self.assertIn("prose judge agreement: 0.4000 (agreed 2/5)", human)
        self.assertIn("prose judge false blocks: 1", human)
        self.assertIn("prose judge retries: 2", human)


if __name__ == "__main__":
    unittest.main()
