"""Tests for the Stage 2 Mistral client foundation. Stdlib only, no network.

Every call injects its transport, so no test here touches the network. The
one live smoke test is opt-in: it runs only with MISTTY_MEMORY_LIVE_MISTRAL=1
and MISTRAL_API_KEY set, and uses the default urllib transport.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest

PLUGIN = Path(__file__).resolve().parent.parent
FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "mistty-memory" / "mistral"
sys.path.insert(0, str(PLUGIN / "lib"))

import config  # noqa: E402
import measures  # noqa: E402
import mistral  # noqa: E402
import memory_store as ms  # noqa: E402

OK_SCHEMA = {
    "type": "object",
    "required": ["ok"],
    "properties": {"ok": {"type": "boolean"}},
    "additionalProperties": False,
}
OK_ROW_KEYS = {
    "event", "date", "repo", "session_id", "task", "model", "prompt_version",
    "status", "latency_ms", "prompt_tokens", "completion_tokens", "cost_eur",
    "cache_hit", "attempts",
}
_FIXTURE = object()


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

    def write_config(self, value: object) -> Path:
        path = self.root / "config.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding="utf-8")
        return path

    def fixture(self, name: str) -> dict:
        return json.loads((FIXTURES / name).read_text(encoding="utf-8"))

    def sleep_recorder(self):
        sleeps = []

        def record(seconds: float) -> None:
            sleeps.append(seconds)

        return record, sleeps

    def call(
        self,
        fixture_name: str,
        responder=None,
        *,
        key="test-key",
        sleep=None,
        at=None,
        task="triage",
        prompt_version="v1",
        model=_FIXTURE,
        messages=_FIXTURE,
        schema=_FIXTURE,
        default_root=False,
    ):
        """Call call_mistral on a shared fixture; returns (result, calls, fixture)."""
        fixture = self.fixture(fixture_name)
        if key is None:
            os.environ.pop("MISTRAL_API_KEY", None)
        else:
            os.environ["MISTRAL_API_KEY"] = key
        calls = []

        def transport(url, headers, body, timeout_seconds):
            calls.append({"url": url, "headers": dict(headers), "body": body, "timeout": timeout_seconds})
            if responder is None:
                return 200, json.dumps(fixture["response"]).encode("utf-8")
            return responder(url, headers, body, timeout_seconds)

        result = mistral.call_mistral(
            self.repo,
            "s1",
            task,
            prompt_version,
            fixture["request"]["messages"] if messages is _FIXTURE else messages,
            fixture["schema"] if schema is _FIXTURE else schema,
            model=fixture["request"]["model"] if model is _FIXTURE else model,
            root=None if default_root else self.root,
            at=at,
            transport=transport,
            sleep=sleep,
        )
        return result, calls, fixture

    def rows(self) -> list[dict]:
        return measures.read_measures(self.root)

    def last_row(self) -> dict:
        return self.rows()[-1]


class ConfigRows(Isolated):
    def test_missing_file_gives_all_defaults(self) -> None:
        loaded = config.load_config(self.root)
        self.assertEqual(loaded, config.DEFAULT_CONFIG)
        self.assertTrue(config.capture_auto_write(self.root))
        self.assertEqual(loaded["mistral_base_url"], "https://api.eu.mistral.ai/v1")
        self.assertEqual(loaded["mistral_batch_base_url"], "https://api.mistral.ai/v1")
        self.assertEqual(loaded["mistral_model"], "mistral-5-nano")
        self.assertEqual(loaded["mistral_models"]["triage"], "mistral-5-nano")
        self.assertEqual(loaded["mistral_timeout_seconds"], 15.0)
        self.assertEqual(loaded["mistral_max_tokens"], 512)
        self.assertEqual(loaded["mistral_max_retries"], 2)
        self.assertEqual(loaded["mistral_retry_backoff_seconds"], 0.5)
        self.assertEqual(loaded["mistral_daily_budget_eur"], 30.0)
        self.assertEqual(loaded["mistral_api_key"], "")
        self.assertEqual(loaded["mistral_prices_eur"]["mistral-5-nano"], {"input": 0.105, "output": 0.3})

    def test_merging_does_not_mutate_the_defaults(self) -> None:
        self.write_config({
            "mistral_models": {"triage": "custom"},
            "mistral_prices_eur": {"mistral-5-nano": {"input": 1, "output": 1}},
        })
        config.load_config(self.root)
        self.assertEqual(config.DEFAULT_CONFIG["mistral_models"]["triage"], "mistral-5-nano")
        self.assertEqual(
            config.DEFAULT_CONFIG["mistral_prices_eur"]["mistral-5-nano"], {"input": 0.105, "output": 0.3}
        )

    def test_partial_config_merges_over_defaults(self) -> None:
        self.write_config({"capture_auto_write": False, "mistral_model": "m", "mistral_max_tokens": 64})
        loaded = config.load_config(self.root)
        self.assertFalse(loaded["capture_auto_write"])
        self.assertEqual(loaded["mistral_model"], "m")
        self.assertEqual(loaded["mistral_max_tokens"], 64)
        self.assertEqual(loaded["mistral_base_url"], config.DEFAULT_CONFIG["mistral_base_url"])
        self.assertEqual(loaded["mistral_models"], config.DEFAULT_CONFIG["mistral_models"])

    def test_bad_json_and_non_object_fall_back_to_defaults(self) -> None:
        path = self.root / "config.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        for text in ("{not json", "[1, 2]", '"text"', "null"):
            path.write_text(text, encoding="utf-8")
            self.assertEqual(config.load_config(self.root), config.DEFAULT_CONFIG, text)

    def test_unknown_keys_are_ignored(self) -> None:
        self.write_config({"unknown_key": 1, "mistral_model": "m"})
        loaded = config.load_config(self.root)
        self.assertNotIn("unknown_key", loaded)
        self.assertEqual(loaded["mistral_model"], "m")

    def test_invalid_scalars_fall_back_individually(self) -> None:
        cases = [
            ({"capture_auto_write": "no"}, "capture_auto_write", True),
            ({"capture_auto_write": 1}, "capture_auto_write", True),
            ({"mistral_base_url": ""}, "mistral_base_url", "https://api.eu.mistral.ai/v1"),
            ({"mistral_base_url": 5}, "mistral_base_url", "https://api.eu.mistral.ai/v1"),
            ({"mistral_batch_base_url": ""}, "mistral_batch_base_url", "https://api.mistral.ai/v1"),
            ({"mistral_batch_base_url": 5}, "mistral_batch_base_url", "https://api.mistral.ai/v1"),
            ({"mistral_model": ""}, "mistral_model", "mistral-5-nano"),
            ({"mistral_model": 5}, "mistral_model", "mistral-5-nano"),
            ({"mistral_api_key": 5}, "mistral_api_key", ""),
            ({"mistral_timeout_seconds": True}, "mistral_timeout_seconds", 15.0),
            ({"mistral_timeout_seconds": 0}, "mistral_timeout_seconds", 15.0),
            ({"mistral_timeout_seconds": -1}, "mistral_timeout_seconds", 15.0),
            ({"mistral_timeout_seconds": "15"}, "mistral_timeout_seconds", 15.0),
            ({"mistral_max_tokens": True}, "mistral_max_tokens", 512),
            ({"mistral_max_tokens": 0}, "mistral_max_tokens", 512),
            ({"mistral_max_tokens": 1.5}, "mistral_max_tokens", 512),
            ({"mistral_max_retries": True}, "mistral_max_retries", 2),
            ({"mistral_max_retries": -1}, "mistral_max_retries", 2),
            ({"mistral_max_retries": 1.5}, "mistral_max_retries", 2),
            ({"mistral_retry_backoff_seconds": True}, "mistral_retry_backoff_seconds", 0.5),
            ({"mistral_retry_backoff_seconds": -0.5}, "mistral_retry_backoff_seconds", 0.5),
            ({"mistral_daily_budget_eur": True}, "mistral_daily_budget_eur", 30.0),
            ({"mistral_daily_budget_eur": -1}, "mistral_daily_budget_eur", 30.0),
            ({"mistral_daily_budget_eur": "30"}, "mistral_daily_budget_eur", 30.0),
        ]
        for raw, key, expected in cases:
            with self.subTest(raw=raw):
                self.write_config(raw)
                self.assertEqual(config.load_config(self.root)[key], expected)

    def test_valid_scalars_are_accepted(self) -> None:
        cases = [
            ({"capture_auto_write": False}, "capture_auto_write", False),
            ({"mistral_base_url": "https://example.test/v1"}, "mistral_base_url", "https://example.test/v1"),
            ({"mistral_model": "m"}, "mistral_model", "m"),
            ({"mistral_api_key": "k"}, "mistral_api_key", "k"),
            ({"mistral_api_key": ""}, "mistral_api_key", ""),
            ({"mistral_timeout_seconds": 3}, "mistral_timeout_seconds", 3.0),
            ({"mistral_timeout_seconds": 2.5}, "mistral_timeout_seconds", 2.5),
            ({"mistral_max_tokens": 1}, "mistral_max_tokens", 1),
            ({"mistral_max_tokens": 64.0}, "mistral_max_tokens", 64),
            ({"mistral_max_retries": 0}, "mistral_max_retries", 0),
            ({"mistral_max_retries": 5}, "mistral_max_retries", 5),
            ({"mistral_retry_backoff_seconds": 0}, "mistral_retry_backoff_seconds", 0.0),
            ({"mistral_retry_backoff_seconds": 0.25}, "mistral_retry_backoff_seconds", 0.25),
            ({"mistral_daily_budget_eur": 0}, "mistral_daily_budget_eur", 0.0),
            ({"mistral_daily_budget_eur": 12.5}, "mistral_daily_budget_eur", 12.5),
        ]
        for raw, key, expected in cases:
            with self.subTest(raw=raw):
                self.write_config(raw)
                self.assertEqual(config.load_config(self.root)[key], expected)

    def test_mistral_models_merges_only_valid_task_entries(self) -> None:
        self.write_config({"mistral_models": {"triage": "custom", "capture": 5, "dedup": "", "bogus": "x"}})
        models = config.load_config(self.root)["mistral_models"]
        self.assertEqual(models["triage"], "custom")
        self.assertEqual(models["capture"], "ministral-8b-latest")
        self.assertEqual(models["dedup"], "ministral-8b-latest")
        self.assertEqual(models["prose"], "shieldstral-1-0-3b")
        self.assertNotIn("bogus", models)

    def test_mistral_models_non_object_falls_back(self) -> None:
        self.write_config({"mistral_models": ["triage"]})
        self.assertEqual(config.load_config(self.root)["mistral_models"], config.DEFAULT_CONFIG["mistral_models"])

    def test_mistral_prices_merge_valid_entries(self) -> None:
        self.write_config({"mistral_prices_eur": {
            "my-model": {"input": 1, "output": 2},
            "negative": {"input": -1, "output": 2},
            "boolish": {"input": True, "output": 2},
            "no-output": {"input": 1},
            "not-object": 5,
            "mistral-5-nano": {"input": 0.5, "output": 0.25},
        }})
        prices = config.load_config(self.root)["mistral_prices_eur"]
        self.assertEqual(prices["my-model"], {"input": 1.0, "output": 2.0})
        self.assertEqual(prices["mistral-5-nano"], {"input": 0.5, "output": 0.25})
        self.assertEqual(prices["ministral-8b-latest"], {"input": 0.15, "output": 0.15})
        for name in ("negative", "boolish", "no-output", "not-object"):
            self.assertNotIn(name, prices)

    def test_model_for_uses_the_task_mapping_then_the_default(self) -> None:
        self.assertEqual(config.model_for("triage", self.root), "mistral-5-nano")
        self.assertEqual(config.model_for("capture", self.root), "ministral-8b-latest")
        self.assertEqual(config.model_for("dedup", self.root), "ministral-8b-latest")
        self.assertEqual(config.model_for("prose", self.root), "shieldstral-1-0-3b")
        self.assertEqual(config.model_for("unknown", self.root), "mistral-5-nano")
        self.write_config({"mistral_models": {"triage": "custom"}, "mistral_model": "fallback-model"})
        self.assertEqual(config.model_for("triage", self.root), "custom")
        self.assertEqual(config.model_for("unknown", self.root), "fallback-model")

    def test_api_key_env_precedence_and_fallback(self) -> None:
        self.write_config({"mistral_api_key": "config-key"})
        os.environ["MISTRAL_API_KEY"] = "env-key"
        self.assertEqual(config.mistral_api_key(self.root), "env-key")
        os.environ["MISTRAL_API_KEY"] = "   "
        self.assertEqual(config.mistral_api_key(self.root), "config-key")
        os.environ.pop("MISTRAL_API_KEY")
        self.assertEqual(config.mistral_api_key(self.root), "config-key")
        self.write_config({"mistral_api_key": ""})
        self.assertEqual(config.mistral_api_key(self.root), "")
        self.write_config({})
        self.assertEqual(config.mistral_api_key(self.root), "")


class ValidateSchema(unittest.TestCase):
    def test_object_required_properties_and_additional_properties(self) -> None:
        self.assertTrue(mistral.validate_schema({"ok": True}, OK_SCHEMA))
        self.assertFalse(mistral.validate_schema({"ok": "yes"}, OK_SCHEMA))
        self.assertFalse(mistral.validate_schema({"ok": True, "extra": 1}, OK_SCHEMA))
        self.assertFalse(mistral.validate_schema({}, OK_SCHEMA))
        self.assertFalse(mistral.validate_schema({"ok": 1}, OK_SCHEMA))
        self.assertFalse(mistral.validate_schema(["ok"], OK_SCHEMA))
        self.assertFalse(mistral.validate_schema("ok", OK_SCHEMA))

    def test_additional_properties_true_allows_extras(self) -> None:
        schema = {"type": "object", "properties": {"ok": {"type": "boolean"}}, "additionalProperties": True}
        self.assertTrue(mistral.validate_schema({"ok": True, "extra": 1}, schema))

    def test_nested_object_properties(self) -> None:
        schema = {
            "type": "object",
            "properties": {
                "a": {"type": "object", "required": ["b"], "properties": {"b": {"type": "integer"}}}
            },
        }
        self.assertTrue(mistral.validate_schema({"a": {"b": 1}}, schema))
        self.assertFalse(mistral.validate_schema({"a": {"b": 1.5}}, schema))
        self.assertFalse(mistral.validate_schema({"a": {}}, schema))
        self.assertTrue(mistral.validate_schema({}, schema))

    def test_array_items_and_bounds(self) -> None:
        schema = {"type": "array", "items": {"type": "integer"}, "minItems": 1, "maxItems": 3}
        self.assertTrue(mistral.validate_schema([1, 2], schema))
        self.assertFalse(mistral.validate_schema([], schema))
        self.assertFalse(mistral.validate_schema([1, 2, 3, 4], schema))
        self.assertFalse(mistral.validate_schema([1, "x"], schema))
        self.assertFalse(mistral.validate_schema([True], schema))
        self.assertFalse(mistral.validate_schema("not array", schema))

    def test_enum_uses_exact_json_equality(self) -> None:
        schema = {"enum": [1, "a", True, None, [1], {"k": 1}]}
        self.assertTrue(mistral.validate_schema(1, schema))
        self.assertTrue(mistral.validate_schema(1.0, schema))
        self.assertTrue(mistral.validate_schema("a", schema))
        self.assertTrue(mistral.validate_schema(True, schema))
        self.assertTrue(mistral.validate_schema(None, schema))
        self.assertTrue(mistral.validate_schema([1], schema))
        self.assertTrue(mistral.validate_schema({"k": 1}, schema))
        self.assertFalse(mistral.validate_schema("1", schema))
        self.assertFalse(mistral.validate_schema([1, 2], schema))
        self.assertFalse(mistral.validate_schema({"k": 2}, schema))
        self.assertFalse(mistral.validate_schema(True, {"enum": [1]}))
        self.assertFalse(mistral.validate_schema(1, {"enum": [True]}))
        self.assertFalse(mistral.validate_schema(0, {"enum": [False]}))

    def test_integer_refuses_bool_and_fractions(self) -> None:
        self.assertTrue(mistral.validate_schema(3, {"type": "integer"}))
        self.assertTrue(mistral.validate_schema(3.0, {"type": "integer"}))
        self.assertTrue(mistral.validate_schema(-3, {"type": "integer"}))
        self.assertFalse(mistral.validate_schema(True, {"type": "integer"}))
        self.assertFalse(mistral.validate_schema(3.5, {"type": "integer"}))
        self.assertFalse(mistral.validate_schema("3", {"type": "integer"}))
        self.assertFalse(mistral.validate_schema(None, {"type": "integer"}))

    def test_number_and_boolean_refuse_each_other(self) -> None:
        self.assertTrue(mistral.validate_schema(3, {"type": "number"}))
        self.assertTrue(mistral.validate_schema(3.5, {"type": "number"}))
        self.assertFalse(mistral.validate_schema(True, {"type": "number"}))
        self.assertTrue(mistral.validate_schema(True, {"type": "boolean"}))
        self.assertFalse(mistral.validate_schema(1, {"type": "boolean"}))
        self.assertTrue(mistral.validate_schema(None, {"type": "null"}))
        self.assertFalse(mistral.validate_schema(0, {"type": "null"}))
        self.assertFalse(mistral.validate_schema(False, {"type": "null"}))

    def test_type_list_accepts_any_listed_type(self) -> None:
        schema = {"type": ["string", "null"]}
        self.assertTrue(mistral.validate_schema("x", schema))
        self.assertTrue(mistral.validate_schema(None, schema))
        self.assertFalse(mistral.validate_schema(5, schema))

    def test_string_length_bounds(self) -> None:
        schema = {"type": "string", "minLength": 2, "maxLength": 4}
        self.assertTrue(mistral.validate_schema("ab", schema))
        self.assertTrue(mistral.validate_schema("abcd", schema))
        self.assertFalse(mistral.validate_schema("a", schema))
        self.assertFalse(mistral.validate_schema("abcde", schema))
        self.assertFalse(mistral.validate_schema(12, schema))
        self.assertTrue(mistral.validate_schema("😀", {"type": "string", "maxLength": 1}))

    def test_unknown_keywords_are_ignored(self) -> None:
        schema = {"type": "object", "title": "T", "description": "d", "unknownKeyword": {"anything": 1}}
        self.assertTrue(mistral.validate_schema({}, schema))

    def test_invalid_schema_shapes_validate_nothing(self) -> None:
        bad = [
            None,
            True,
            "schema",
            [1],
            {"type": "weird"},
            {"type": 5},
            {"type": []},
            {"type": ["string", "weird"]},
            {"type": [1]},
            {"enum": "a"},
            {"properties": []},
            {"properties": {"a": 5}},
            {"properties": {"a": {"type": "weird"}}},
            {"required": "ok"},
            {"required": [1]},
            {"additionalProperties": "false"},
            {"additionalProperties": {"type": "string"}},
            {"items": []},
            {"items": {"type": "weird"}},
            {"minItems": -1},
            {"minItems": 1.5},
            {"minItems": True},
            {"maxLength": -1},
            {"minLength": "2"},
        ]
        for schema in bad:
            with self.subTest(schema=schema):
                self.assertFalse(mistral.validate_schema({"ok": True}, schema))
                self.assertFalse(mistral.validate_schema(None, schema))


class RequestHash(unittest.TestCase):
    def test_deterministic_hex_digest(self) -> None:
        messages = [{"role": "user", "content": "hi"}]
        first = mistral.request_hash("m", "v1", messages, {"type": "object"})
        second = mistral.request_hash("m", "v1", messages, {"type": "object"})
        self.assertEqual(first, second)
        self.assertEqual(len(first), 64)
        self.assertTrue(all(c in "0123456789abcdef" for c in first))

    def test_key_order_does_not_matter(self) -> None:
        left = mistral.request_hash(
            "m", "v", [{"role": "user", "content": "hi"}],
            {"type": "object", "properties": {"b": 1, "a": 2}},
        )
        right = mistral.request_hash(
            "m", "v", [{"content": "hi", "role": "user"}],
            {"properties": {"a": 2, "b": 1}, "type": "object"},
        )
        self.assertEqual(left, right)

    def test_canonical_form_is_pinned(self) -> None:
        canonical = '{"messages":[{"content":"hi","role":"user"}],"model":"m","prompt_version":"v","schema":{"type":"object"}}'
        expected = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        self.assertEqual(
            mistral.request_hash("m", "v", [{"role": "user", "content": "hi"}], {"type": "object"}),
            expected,
        )

    def test_non_ascii_is_not_escaped(self) -> None:
        canonical = '{"messages":[{"content":"héllo","role":"user"}],"model":"m","prompt_version":"v","schema":null}'
        expected = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        self.assertEqual(
            mistral.request_hash("m", "v", [{"role": "user", "content": "héllo"}], None),
            expected,
        )

    def test_every_input_changes_the_hash(self) -> None:
        messages = [{"role": "user", "content": "hi"}]
        schema = {"type": "object"}
        base = mistral.request_hash("m", "v", messages, schema)
        self.assertNotEqual(base, mistral.request_hash("m2", "v", messages, schema))
        self.assertNotEqual(base, mistral.request_hash("m", "v2", messages, schema))
        self.assertNotEqual(base, mistral.request_hash("m", "v", [{"role": "user", "content": "bye"}], schema))
        self.assertNotEqual(base, mistral.request_hash("m", "v", messages, {"type": "array"}))


class CallSuccess(Isolated):
    def test_success_result_request_and_measure_row(self) -> None:
        result, calls, fixture = self.call("chat-ok.json")
        self.assertEqual(result, {"ok": True})
        self.assertEqual(len(calls), 1)
        call = calls[0]
        self.assertEqual(call["url"], "https://api.eu.mistral.ai/v1/chat/completions")
        self.assertEqual(call["headers"], {
            "Authorization": "Bearer test-key",
            "Content-Type": "application/json",
            "Accept": "application/json",
        })
        self.assertEqual(call["timeout"], 15.0)
        self.assertEqual(json.loads(call["body"].decode("utf-8")), fixture["request"])
        rows = self.rows()
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(set(row), OK_ROW_KEYS)
        self.assertEqual(row["event"], "model_call")
        self.assertEqual(row["date"], ms.today())
        self.assertEqual(row["repo"], ms.repo_hash(self.repo))
        self.assertEqual(row["session_id"], "s1")
        self.assertEqual(row["task"], "triage")
        self.assertEqual(row["model"], "mistral-5-nano")
        self.assertEqual(row["prompt_version"], "v1")
        self.assertEqual(row["status"], "ok")
        self.assertIsInstance(row["latency_ms"], int)
        self.assertGreaterEqual(row["latency_ms"], 0)
        self.assertEqual(row["prompt_tokens"], 12)
        self.assertEqual(row["completion_tokens"], 7)
        self.assertEqual(row["cost_eur"], round((12 * 0.105 + 7 * 0.3) / 1_000_000, 6))
        self.assertFalse(row["cache_hit"])
        self.assertEqual(row["attempts"], 1)

    def test_content_blocks_use_only_text_blocks(self) -> None:
        response = {
            "choices": [{
                "message": {
                    "content": [
                        {"type": "thinking", "thinking": [{"type": "text", "text": "hidden"}]},
                        {"type": "text", "text": "{\"ok\": true}"},
                    ],
                },
            }],
            "usage": {"prompt_tokens": 12, "completion_tokens": 9},
        }
        payload = json.dumps(response).encode("utf-8")
        result, calls, fixture = self.call(
            "chat-ok.json", responder=lambda u, h, b, t: (200, payload)
        )
        self.assertEqual(result, {"ok": True})
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.last_row()["prompt_tokens"], 12)
        self.assertEqual(self.last_row()["completion_tokens"], 9)

    def test_cache_file_is_0600_in_a_0700_directory(self) -> None:
        result, calls, fixture = self.call("chat-ok.json")
        self.assertEqual(result, {"ok": True})
        digest = mistral.request_hash(
            fixture["request"]["model"], "v1", fixture["request"]["messages"], fixture["schema"]
        )
        cache_dir = self.root / "cache" / "mistral"
        path = cache_dir / f"{digest}.json"
        self.assertTrue(path.is_file())
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(cache_dir.stat().st_mode), 0o700)
        self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"value": {"ok": True}})
        self.assertEqual([p.name for p in cache_dir.iterdir()], [path.name])

    def test_custom_base_url_timeout_and_max_tokens(self) -> None:
        self.write_config({
            "mistral_base_url": "https://example.test/v1/",
            "mistral_timeout_seconds": 3,
            "mistral_max_tokens": 64,
        })
        result, calls, fixture = self.call("chat-ok.json")
        self.assertEqual(result, {"ok": True})
        self.assertEqual(calls[0]["url"], "https://example.test/v1/chat/completions")
        self.assertEqual(calls[0]["timeout"], 3.0)
        body = json.loads(calls[0]["body"].decode("utf-8"))
        self.assertEqual(body["max_tokens"], 64)
        self.assertNotIn("temperature", body)
        self.assertEqual(body["response_format"], {"type": "json_object"})

    def test_model_comes_from_the_task_mapping(self) -> None:
        result, calls, fixture = self.call("chat-ok.json", task="capture", model=None)
        self.assertEqual(result, {"ok": True})
        body = json.loads(calls[0]["body"].decode("utf-8"))
        self.assertEqual(body["model"], "ministral-8b-latest")
        row = self.last_row()
        self.assertEqual(row["model"], "ministral-8b-latest")
        self.assertEqual(row["task"], "capture")
        self.assertEqual(row["cost_eur"], round((12 * 0.15 + 7 * 0.15) / 1_000_000, 6))

    def test_config_key_is_used_when_the_env_is_absent(self) -> None:
        self.write_config({"mistral_api_key": "config-key"})
        result, calls, fixture = self.call("chat-ok.json", key=None)
        self.assertEqual(result, {"ok": True})
        self.assertEqual(calls[0]["headers"]["Authorization"], "Bearer config-key")

    def test_unknown_model_costs_zero(self) -> None:
        result, calls, fixture = self.call("chat-ok.json", model="unpriced-model")
        self.assertEqual(result, {"ok": True})
        self.assertEqual(self.last_row()["cost_eur"], 0.0)

    def test_root_defaults_to_the_memory_root(self) -> None:
        result, calls, fixture = self.call("chat-ok.json", default_root=True)
        self.assertEqual(result, {"ok": True})
        self.assertEqual(len(self.rows()), 1)
        self.assertTrue((self.root / "cache" / "mistral").is_dir())

    def test_at_sets_the_row_date(self) -> None:
        result, calls, fixture = self.call("chat-ok.json", at="2026-01-02")
        self.assertEqual(result, {"ok": True})
        self.assertEqual(self.last_row()["date"], "2026-01-02")


class CacheHit(Isolated):
    def test_second_call_hits_cache_without_transport_or_key(self) -> None:
        first, calls, fixture = self.call("chat-ok.json")
        self.assertEqual(first, {"ok": True})
        second, calls2, fixture = self.call(
            "chat-ok.json", key=None, responder=lambda u, h, b, t: (500, b"must not be called")
        )
        self.assertEqual(second, {"ok": True})
        self.assertEqual(calls2, [])
        rows = self.rows()
        self.assertEqual(len(rows), 2)
        row = rows[-1]
        self.assertEqual(set(row), OK_ROW_KEYS)
        self.assertEqual(row["status"], "ok")
        self.assertTrue(row["cache_hit"])
        self.assertEqual(row["latency_ms"], 0)
        self.assertEqual(row["prompt_tokens"], 0)
        self.assertEqual(row["completion_tokens"], 0)
        self.assertEqual(row["cost_eur"], 0)
        self.assertEqual(row["attempts"], 0)

    def test_cache_hit_wins_over_budget_and_missing_key(self) -> None:
        self.call("chat-ok.json")
        self.write_config({"mistral_daily_budget_eur": 0})
        second, calls, fixture = self.call("chat-ok.json", key=None)
        self.assertEqual(second, {"ok": True})
        self.assertEqual(calls, [])
        self.assertTrue(self.last_row()["cache_hit"])

    def test_corrupt_or_invalid_cache_is_a_miss(self) -> None:
        fixture = self.fixture("chat-ok.json")
        digest = mistral.request_hash(
            fixture["request"]["model"], "v1", fixture["request"]["messages"], fixture["schema"]
        )
        cache_dir = self.root / "cache" / "mistral"
        cache_dir.mkdir(parents=True)
        path = cache_dir / f"{digest}.json"
        contents = (
            "{not json",
            '{"no_value": 1}',
            '{"value": {"ok": "yes"}}',
            '{"value": {"ok": true, "extra": 1}}',
        )
        for content in contents:
            with self.subTest(content=content):
                path.write_text(content, encoding="utf-8")
                result, calls, fixture = self.call("chat-ok.json")
                self.assertEqual(result, {"ok": True})
                self.assertEqual(len(calls), 1)


class CallErrors(Isolated):
    def test_bad_json_fixture(self) -> None:
        result, calls, fixture = self.call("chat-bad-json.json")
        self.assertIsNone(result)
        self.assertEqual(len(calls), 1)
        row = self.last_row()
        self.assertEqual(set(row), OK_ROW_KEYS | {"error"})
        self.assertEqual(row["status"], "error")
        self.assertEqual(row["error"], "bad_json")
        self.assertEqual(row["attempts"], 1)
        self.assertEqual(row["prompt_tokens"], 0)
        self.assertEqual(row["completion_tokens"], 0)
        self.assertEqual(row["cost_eur"], 0.0)
        self.assertFalse(row["cache_hit"])
        self.assertFalse((self.root / "cache" / "mistral").exists())

    def test_schema_invalid_fixture(self) -> None:
        result, calls, fixture = self.call("chat-schema-invalid.json")
        self.assertIsNone(result)
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.last_row()["error"], "schema")
        self.assertEqual(self.last_row()["attempts"], 1)

    def test_empty_choices_fixture_is_bad_envelope(self) -> None:
        result, calls, fixture = self.call("chat-empty.json")
        self.assertIsNone(result)
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.last_row()["error"], "bad_envelope")

    def test_bad_envelope_variants(self) -> None:
        variants = [
            b"not json",
            b"[1, 2]",
            json.dumps({"choices": "no"}).encode("utf-8"),
            json.dumps({"choices": []}).encode("utf-8"),
            json.dumps({"choices": [{"message": {"content": 5}}]}).encode("utf-8"),
            json.dumps({"choices": [{"no_message": 1}]}).encode("utf-8"),
        ]
        for payload in variants:
            with self.subTest(payload=payload):
                result, calls, fixture = self.call(
                    "chat-ok.json", responder=lambda u, h, b, t, p=payload: (200, p)
                )
                self.assertIsNone(result)
                self.assertEqual(self.last_row()["error"], "bad_envelope")

    def test_http_400_is_not_retried(self) -> None:
        record, sleeps = self.sleep_recorder()
        result, calls, fixture = self.call(
            "chat-ok.json", responder=lambda u, h, b, t: (400, b'{"error": "bad request"}'), sleep=record
        )
        self.assertIsNone(result)
        self.assertEqual(len(calls), 1)
        self.assertEqual(sleeps, [])
        row = self.last_row()
        self.assertEqual(row["status"], "error")
        self.assertEqual(row["error"], "http_400")
        self.assertEqual(row["attempts"], 1)

    def test_missing_key_means_no_transport(self) -> None:
        result, calls, fixture = self.call("chat-ok.json", key=None)
        self.assertIsNone(result)
        self.assertEqual(calls, [])
        row = self.last_row()
        self.assertEqual(row["status"], "error")
        self.assertEqual(row["error"], "missing_key")
        self.assertEqual(row["attempts"], 0)

    def test_budget_exceeded_by_an_earlier_row_today(self) -> None:
        measures.record_model_call(
            self.repo, "s1", task="triage", model="m", prompt_version="v0",
            status="ok", latency_ms=1, cost_eur=30.0, at=ms.today(), root=self.root,
        )
        result, calls, fixture = self.call("chat-ok.json")
        self.assertIsNone(result)
        self.assertEqual(calls, [])
        row = self.last_row()
        self.assertEqual(row["error"], "budget_exceeded")
        self.assertEqual(row["attempts"], 0)

    def test_budget_ignores_rows_from_yesterday(self) -> None:
        measures.record_model_call(
            self.repo, "s1", task="triage", model="m", prompt_version="v0",
            status="ok", latency_ms=1, cost_eur=30.0, at="2000-01-01", root=self.root,
        )
        result, calls, fixture = self.call("chat-ok.json")
        self.assertEqual(result, {"ok": True})
        self.assertEqual(len(calls), 1)

    def test_budget_sums_todays_rows_across_repos(self) -> None:
        other = Path(self.tmp.name) / "other-repo"
        (other / ".git").mkdir(parents=True)
        measures.record_model_call(
            other, "s2", task="triage", model="m", prompt_version="v0",
            status="ok", latency_ms=1, cost_eur=20.0, at=ms.today(), root=self.root,
        )
        measures.record_model_call(
            self.repo, "s1", task="triage", model="m", prompt_version="v0",
            status="ok", latency_ms=1, cost_eur=15.0, at=ms.today(), root=self.root,
        )
        result, calls, fixture = self.call("chat-ok.json")
        self.assertIsNone(result)
        self.assertEqual(calls, [])
        self.assertEqual(self.last_row()["error"], "budget_exceeded")


class Retries(Isolated):
    def test_timeout_then_success_retries_with_backoff(self) -> None:
        fixture = self.fixture("chat-ok.json")
        state = {"n": 0}

        def responder(url, headers, body, timeout_seconds):
            state["n"] += 1
            if state["n"] < 3:
                raise TimeoutError("slow")
            return 200, json.dumps(fixture["response"]).encode("utf-8")

        record, sleeps = self.sleep_recorder()
        result, calls, fixture = self.call("chat-ok.json", responder=responder, sleep=record)
        self.assertEqual(result, {"ok": True})
        self.assertEqual(len(calls), 3)
        self.assertEqual(sleeps, [0.5, 1.0])
        row = self.last_row()
        self.assertEqual(row["status"], "ok")
        self.assertEqual(row["attempts"], 3)
        self.assertFalse(row["cache_hit"])

    def test_network_error_exhausts_retries(self) -> None:
        def responder(url, headers, body, timeout_seconds):
            raise OSError("connection refused")

        record, sleeps = self.sleep_recorder()
        result, calls, fixture = self.call("chat-ok.json", responder=responder, sleep=record)
        self.assertIsNone(result)
        self.assertEqual(len(calls), 3)
        self.assertEqual(sleeps, [0.5, 1.0])
        row = self.last_row()
        self.assertEqual(row["error"], "network")
        self.assertEqual(row["attempts"], 3)

    def test_http_429_and_5xx_are_retried(self) -> None:
        fixture = self.fixture("chat-ok.json")
        statuses = iter([429, 503, 200])

        def responder(url, headers, body, timeout_seconds):
            status = next(statuses)
            if status == 200:
                return 200, json.dumps(fixture["response"]).encode("utf-8")
            return status, b'{"error": "busy"}'

        record, sleeps = self.sleep_recorder()
        result, calls, fixture = self.call("chat-ok.json", responder=responder, sleep=record)
        self.assertEqual(result, {"ok": True})
        self.assertEqual(len(calls), 3)
        self.assertEqual(sleeps, [0.5, 1.0])
        self.assertEqual(self.last_row()["attempts"], 3)

    def test_http_408_is_retried(self) -> None:
        fixture = self.fixture("chat-ok.json")
        state = {"n": 0}

        def responder(url, headers, body, timeout_seconds):
            state["n"] += 1
            if state["n"] == 1:
                return 408, b""
            return 200, json.dumps(fixture["response"]).encode("utf-8")

        record, sleeps = self.sleep_recorder()
        result, calls, fixture = self.call("chat-ok.json", responder=responder, sleep=record)
        self.assertEqual(result, {"ok": True})
        self.assertEqual(len(calls), 2)
        self.assertEqual(sleeps, [0.5])

    def test_persistent_500_exhausts_retries(self) -> None:
        record, sleeps = self.sleep_recorder()
        result, calls, fixture = self.call(
            "chat-ok.json", responder=lambda u, h, b, t: (500, b"boom"), sleep=record
        )
        self.assertIsNone(result)
        self.assertEqual(len(calls), 3)
        self.assertEqual(sleeps, [0.5, 1.0])
        row = self.last_row()
        self.assertEqual(row["error"], "http_500")
        self.assertEqual(row["attempts"], 3)

    def test_zero_backoff_never_sleeps(self) -> None:
        self.write_config({"mistral_retry_backoff_seconds": 0})

        def responder(url, headers, body, timeout_seconds):
            raise TimeoutError("slow")

        record, sleeps = self.sleep_recorder()
        result, calls, fixture = self.call("chat-ok.json", responder=responder, sleep=record)
        self.assertIsNone(result)
        self.assertEqual(len(calls), 3)
        self.assertEqual(sleeps, [])
        self.assertEqual(self.last_row()["error"], "timeout")

    def test_zero_max_retries_means_one_attempt(self) -> None:
        self.write_config({"mistral_max_retries": 0})
        record, sleeps = self.sleep_recorder()
        result, calls, fixture = self.call(
            "chat-ok.json", responder=lambda u, h, b, t: (503, b""), sleep=record
        )
        self.assertIsNone(result)
        self.assertEqual(len(calls), 1)
        self.assertEqual(sleeps, [])
        row = self.last_row()
        self.assertEqual(row["error"], "http_503")
        self.assertEqual(row["attempts"], 1)

    def test_custom_backoff_doubles_per_retry(self) -> None:
        self.write_config({"mistral_retry_backoff_seconds": 0.25, "mistral_max_retries": 3})

        def responder(url, headers, body, timeout_seconds):
            raise OSError("down")

        record, sleeps = self.sleep_recorder()
        result, calls, fixture = self.call("chat-ok.json", responder=responder, sleep=record)
        self.assertIsNone(result)
        self.assertEqual(len(calls), 4)
        self.assertEqual(sleeps, [0.25, 0.5, 1.0])
        self.assertEqual(self.last_row()["attempts"], 4)

    def test_retry_then_parse_failure_stops(self) -> None:
        fixture = self.fixture("chat-bad-json.json")
        state = {"n": 0}

        def responder(url, headers, body, timeout_seconds):
            state["n"] += 1
            if state["n"] == 1:
                raise TimeoutError("slow")
            return 200, json.dumps(fixture["response"]).encode("utf-8")

        record, sleeps = self.sleep_recorder()
        result, calls, fixture = self.call("chat-bad-json.json", responder=responder, sleep=record)
        self.assertIsNone(result)
        self.assertEqual(len(calls), 2)
        self.assertEqual(sleeps, [0.5])
        row = self.last_row()
        self.assertEqual(row["error"], "bad_json")
        self.assertEqual(row["attempts"], 2)


class FailOpen(Isolated):
    def test_logging_failure_still_returns_the_result(self) -> None:
        (self.root / "measures.jsonl").mkdir(parents=True)
        result, calls, fixture = self.call("chat-ok.json")
        self.assertEqual(result, {"ok": True})
        self.assertEqual(len(calls), 1)

    def test_logging_failure_still_returns_none_on_error(self) -> None:
        (self.root / "measures.jsonl").mkdir(parents=True)
        result, calls, fixture = self.call("chat-bad-json.json")
        self.assertIsNone(result)
        self.assertEqual(len(calls), 1)

    def test_rows_and_cache_names_carry_no_key_or_prompt_text(self) -> None:
        secret_key = "SECRET-KEY-123"
        secret_prompt = "SECRET-PROMPT-TEXT"
        messages = [{"role": "user", "content": secret_prompt}]
        result, calls, fixture = self.call("chat-ok.json", key=secret_key, messages=messages)
        self.assertEqual(result, {"ok": True})
        measures_text = (self.root / "measures.jsonl").read_text(encoding="utf-8")
        self.assertNotIn(secret_key, measures_text)
        self.assertNotIn(secret_prompt, measures_text)
        self.assertNotIn("Bearer", measures_text)
        cache_dir = self.root / "cache" / "mistral"
        names = [p.name for p in cache_dir.iterdir()]
        self.assertEqual(len(names), 1)
        for name in names:
            self.assertNotIn(secret_key, name)
            self.assertNotIn(secret_prompt, name)
        cache_text = (cache_dir / names[0]).read_text(encoding="utf-8")
        self.assertNotIn(secret_key, cache_text)
        self.assertNotIn(secret_prompt, cache_text)
        self.assertEqual(set(self.last_row()), OK_ROW_KEYS)

    def test_error_rows_carry_no_key_or_prompt_text(self) -> None:
        secret_key = "SECRET-KEY-123"
        messages = [{"role": "user", "content": "SECRET-PROMPT-TEXT"}]
        result, calls, fixture = self.call("chat-bad-json.json", key=secret_key, messages=messages)
        self.assertIsNone(result)
        text = (self.root / "measures.jsonl").read_text(encoding="utf-8")
        self.assertNotIn(secret_key, text)
        self.assertNotIn("SECRET-PROMPT-TEXT", text)
        self.assertNotIn("Bearer", text)
        self.assertEqual(self.last_row()["error"], "bad_json")


class LiveSmoke(Isolated):
    @unittest.skipUnless(
        os.environ.get("MISTTY_MEMORY_LIVE_MISTRAL") == "1"
        and bool(os.environ.get("MISTRAL_API_KEY", "").strip()),
        "live smoke test needs MISTTY_MEMORY_LIVE_MISTRAL=1 and MISTRAL_API_KEY",
    )
    def test_live_mistral_5_nano_with_a_tiny_schema(self) -> None:
        os.environ["MISTRAL_API_KEY"] = self.saved["MISTRAL_API_KEY"]
        result = mistral.call_mistral(
            self.repo,
            "s1",
            "triage",
            "live-smoke-v1",
            [{"role": "user", "content": "Answer with a JSON object with one boolean field ok, set to true."}],
            OK_SCHEMA,
            model="mistral-5-nano",
            root=self.root,
        )
        self.assertIsInstance(result, dict)
        self.assertIsInstance(result.get("ok"), bool)


if __name__ == "__main__":
    unittest.main()
