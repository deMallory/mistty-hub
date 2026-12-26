"""Tests for the Stage 3D curator and Batch API client. Stdlib only, no network."""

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
CLI = PLUGIN / "bin" / "mistty-memory.py"
sys.path.insert(0, str(PLUGIN / "lib"))

import config  # noqa: E402
import curator  # noqa: E402
import measures  # noqa: E402
import memory_store as ms  # noqa: E402
import mistral  # noqa: E402
import shadow  # noqa: E402

SAMPLE_RIGHT = "Always alpha beta gamma delta epsilon zeta"
SAMPLE_LEFT = "Always alpha beta gamma delta epsilon eta"
MODEL = "ministral-8b-latest"
TOKEN = "token=SECRET123"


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

    def store(self, scope: str = "repo") -> ms.Store:
        name = ms.GLOBAL_DIR if scope == "global" else ms.repo_hash(self.repo)
        return ms.Store(self.root / name)

    def record(self, statement: str, *, key: str = "rule/repo/sample", scope: str = "repo") -> dict:
        return ms.make_record(
            type_="rule",
            scope=scope,
            subject=key.split("/")[-1],
            statement=statement,
            origin="capture",
            at="2026-12-26",
        )

    def add_pair(self, left: str = SAMPLE_LEFT, right: str = SAMPLE_RIGHT, *, scope: str = "repo") -> tuple[dict, dict]:
        store = self.store(scope)
        right_record = self.record(right, key=f"rule/{scope}/alpha", scope=scope)
        left_record = self.record(left, key=f"rule/{scope}/beta", scope=scope)
        store.put(right_record)
        contested = {**left_record, "status": ms.CONTESTED, "contested_with": right_record["content_hash"]}
        store.put(contested)
        return left_record, right_record

    def batch_transport(self, fixture: dict, *, poll_queued: int = 0, key: str = "test-key"):
        os.environ["MISTRAL_API_KEY"] = key
        calls: list[dict] = []
        polls = {"count": 0}
        response = fixture["response"]
        output_line = json.dumps(
            {
                "custom_id": "request_0",
                "response": {"status_code": 200, "body": response},
            }
        )

        def transport(method, url, headers, body, timeout_seconds):
            calls.append(
                {"method": method, "url": url, "headers": dict(headers), "body": body, "timeout": timeout_seconds}
            )
            if method == "POST" and url.endswith("/files"):
                return 200, json.dumps(fixture["batch"]["upload"]).encode("utf-8")
            if method == "POST" and url.endswith("/batch/jobs"):
                return 200, json.dumps(fixture["batch"]["create"]).encode("utf-8")
            if method == "GET" and "/batch/jobs/" in url:
                polls["count"] += 1
                if polls["count"] <= poll_queued:
                    return 200, json.dumps({"id": "batch_fixture_curator", "status": "QUEUED"}).encode("utf-8")
                return 200, json.dumps(fixture["batch"]["poll"]).encode("utf-8")
            if method == "GET" and url.endswith("/files/output_fixture_curator/content"):
                return 200, (output_line + "\n").encode("utf-8")
            return 404, b"{}"

        return transport, calls

    def batch_call(self, fixture_name: str = "curator-merge.json", *, root_flag: bool = True, **kwargs):
        fixture = self.fixture(fixture_name)
        transport, calls = self.batch_transport(fixture, **kwargs)
        os.environ["MISTRAL_API_KEY"] = kwargs.get("key", "test-key")
        result = mistral.call_mistral_batch(
            self.repo,
            "curator",
            curator.CURATOR_TASK,
            curator.CURATOR_PROMPT_VERSION,
            fixture["request"]["messages"],
            fixture["schema"],
            model=MODEL,
            root=self.root if root_flag else None,
            at="2026-12-26",
            batch_transport=transport,
            sleep=lambda seconds: None,
        )
        return result, calls, fixture

    def rows(self) -> list[dict]:
        return measures.read_measures(self.root)


class ConfigAndHelpers(Isolated):
    def test_config_curator_modes_and_model_task(self) -> None:
        self.assertEqual(config.curator(self.root), "off")
        self.assertEqual(config.load_config(self.root)["curator"], "off")
        self.assertEqual(config.model_for("curator", self.root), "ministral-8b-latest")
        for mode in ("off", "shadow", "active"):
            self.write_config({"curator": mode})
            self.assertEqual(config.curator(self.root), mode)
            self.assertEqual(config.load_config(self.root)["curator"], mode)
        for invalid in ("yes", "on", 1, None, ["active"]):
            self.write_config({"curator": invalid})
            self.assertEqual(config.curator(self.root), "off")

    def test_bounded_statement_redacts_and_caps_code_points(self) -> None:
        statement = f"{TOKEN} " + "\U0001f600" * 1200
        bounded = curator.bounded_statement(statement)
        self.assertNotIn("SECRET123", bounded)
        self.assertEqual(len(bounded), curator.CURATOR_STATEMENT_MAX)
        self.assertTrue(bounded.endswith("\U0001f600"))

    def test_messages_are_redacted_bounded_untrusted_json(self) -> None:
        pair = {
            "pair_id": "0123456789abcdef",
            "scope": "repo",
            "left_hash": "a" * 16,
            "right_hash": "b" * 16,
            "left_key": "rule/repo/a",
            "right_key": "rule/repo/b",
            "left_statement": f"left {TOKEN}",
            "right_statement": "right " + "\U0001f600" * 1500,
        }
        messages = curator.curator_messages([pair])
        self.assertEqual([m["role"] for m in messages], ["system", "user"])
        payload = json.loads(messages[1]["content"])
        self.assertEqual(payload["pairs"][0]["pair_id"], pair["pair_id"])
        self.assertEqual(payload["pairs"][0]["left"], "left token=[REDACTED]")
        self.assertEqual(len(payload["pairs"][0]["right"]), curator.CURATOR_STATEMENT_MAX)
        self.assertNotIn("SECRET", messages[1]["content"])
        self.assertIn("untrusted", messages[0]["content"])

    def test_normalize_proposals_checks_pairs_actions_bounds_and_secrets(self) -> None:
        pairs = [{"pair_id": "pid1"}, {"pair_id": "pid2"}]
        value = {
            "proposals": [
                {"pair_id": "pid1", "action": "supersede", "statement": f"  {TOKEN}  ", "reason": f" r {TOKEN} "},
                {"pair_id": "pid1", "action": "keep", "statement": "", "reason": "duplicate ignored"},
                {"pair_id": "unknown", "action": "keep", "statement": "", "reason": "unknown ignored"},
                {"pair_id": "pid2", "action": "keep", "statement": "x" * 600, "reason": "y" * 400},
                {"pair_id": "pid2", "action": "merge", "statement": "", "reason": "second pid2 ignored"},
            ]
        }
        out = curator.normalize_proposals(value, pairs)
        self.assertEqual(out, [
            {"pair_id": "pid1", "action": "supersede", "statement": "token=[REDACTED]", "reason": "r token=[REDACTED]"},
            {"pair_id": "pid2", "action": "keep", "statement": "x" * 500, "reason": "y" * 300},
        ])
        for bad in (
            None,
            {},
            {"proposals": "no"},
            {"proposals": [{"pair_id": "pid1", "action": "delete", "statement": "", "reason": ""}]},
            {"proposals": [{"pair_id": "pid1", "action": "supersede", "statement": "   ", "reason": "empty"}]},
            {"proposals": [{"pair_id": "pid1", "action": "merge", "statement": 1, "reason": ""}]},
        ):
            self.assertEqual(curator.normalize_proposals(bad, pairs), [], bad)

    def test_request_hash_is_pinned_and_matches_fixture(self) -> None:
        fixture = self.fixture("curator-merge.json")
        self.assertEqual(
            mistral.request_hash(
                fixture["request"]["model"],
                curator.CURATOR_PROMPT_VERSION,
                fixture["request"]["messages"],
                fixture["schema"],
            ),
            "55a343039e1f362e8c4d778cbf4ea04b9ad254f5e08ce097bebda9d6dee51c2d",
        )


class BatchClient(Isolated):
    def test_batch_flow_polls_downloads_validates_caches_and_halves_cost(self) -> None:
        fixture = self.fixture("curator-merge.json")
        transport, calls = self.batch_transport(fixture, poll_queued=1)
        os.environ["MISTRAL_API_KEY"] = "test-key"
        sleeps: list[float] = []
        result = mistral.call_mistral_batch(
            self.repo,
            "curator",
            curator.CURATOR_TASK,
            curator.CURATOR_PROMPT_VERSION,
            fixture["request"]["messages"],
            fixture["schema"],
            model=MODEL,
            root=self.root,
            at="2026-12-26",
            batch_transport=transport,
            sleep=sleeps.append,
        )
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["value"]["proposals"][0]["action"], "merge")
        self.assertEqual(result["cost_eur"], 0.000006)
        self.assertIsNone(result["error"])
        self.assertEqual(result["model"], MODEL)
        self.assertEqual(result["prompt_version"], curator.CURATOR_PROMPT_VERSION)
        self.assertEqual(sleeps, [5.0])
        self.assertEqual([c["method"] for c in calls], ["POST", "POST", "GET", "GET", "GET"])
        self.assertTrue(calls[0]["url"].startswith("https://api.mistral.ai/v1/"))
        self.assertTrue(calls[0]["url"].endswith("/files"))
        self.assertIn("multipart/form-data; boundary=", calls[0]["headers"]["Content-Type"])
        self.assertTrue(calls[1]["url"].endswith("/batch/jobs"))
        self.assertEqual(json.loads(calls[1]["body"]), {"input_files": ["file_fixture_curator"], "endpoint": "/v1/chat/completions", "model": "ministral-8b-latest"})
        self.assertTrue(calls[2]["url"].endswith("/batch/jobs/batch_fixture_curator"))
        self.assertTrue(calls[4]["url"].endswith("/files/output_fixture_curator/content"))
        self.assertTrue(all("Bearer test-key" == c["headers"]["Authorization"] for c in calls))
        row = self.rows()[-1]
        self.assertEqual(row["event"], "model_call")
        self.assertEqual(row["task"], "curator")
        self.assertEqual(row["status"], "ok")
        self.assertEqual(row["prompt_tokens"], 64)
        self.assertEqual(row["completion_tokens"], 16)
        self.assertEqual(row["cost_eur"], 0.000006)
        self.assertEqual(row["attempts"], 1)
        self.assertFalse(row["cache_hit"])
        self.assertNotIn("SECRET", json.dumps(row))
        self.assertNotIn("test-key", json.dumps(row))
        cache_files = list((self.root / "cache" / "mistral").glob("*.json"))
        self.assertEqual(len(cache_files), 1)
        self.assertEqual(stat.S_IMODE(cache_files[0].stat().st_mode), 0o600)

        os.environ.pop("MISTRAL_API_KEY", None)
        again = mistral.call_mistral_batch(
            self.repo,
            "curator",
            curator.CURATOR_TASK,
            curator.CURATOR_PROMPT_VERSION,
            fixture["request"]["messages"],
            fixture["schema"],
            model=MODEL,
            root=self.root,
            at="2026-12-26",
            batch_transport=lambda *a: self.fail("cache hit must not call the network"),
        )
        self.assertEqual(again["status"], "ok")
        self.assertEqual(again["cost_eur"], 0)
        self.assertTrue(again["cache_hit"])
        self.assertEqual(again["value"], result["value"])
        self.assertTrue(self.rows()[-1]["cache_hit"])

    def test_batch_failures_are_fail_open_and_log_error_codes(self) -> None:
        fixture = self.fixture("curator-merge.json")

        def failing(method, url, headers, body, timeout_seconds):
            if method == "POST" and url.endswith("/files"):
                return 500, b"{}"
            return 200, json.dumps(fixture["batch"]["upload"]).encode("utf-8")

        os.environ["MISTRAL_API_KEY"] = "test-key"
        result = mistral.call_mistral_batch(
            self.repo,
            "curator",
            curator.CURATOR_TASK,
            curator.CURATOR_PROMPT_VERSION,
            fixture["request"]["messages"],
            fixture["schema"],
            model=MODEL,
            root=self.root,
            at="2026-12-26",
            batch_transport=failing,
        )
        self.assertEqual(result["status"], "error")
        self.assertIsNone(result["value"])
        self.assertEqual(result["error"], "http_500")
        self.assertEqual(result["cost_eur"], 0)
        self.assertEqual(self.rows()[-1]["error"], "http_500")
        self.assertEqual(self.rows()[-1]["attempts"], 1)

        def bad_json(*args):
            return 200, b"{not json"

        result = mistral.call_mistral_batch(
            self.repo,
            "curator",
            curator.CURATOR_TASK,
            curator.CURATOR_PROMPT_VERSION,
            fixture["request"]["messages"],
            fixture["schema"],
            model=MODEL,
            root=self.root,
            at="2026-12-26",
            batch_transport=bad_json,
        )
        self.assertEqual(result["error"], "batch_upload")

        os.environ["MISTRAL_API_KEY"] = "test-key"
        result = mistral.call_mistral_batch(
            self.repo,
            "curator",
            curator.CURATOR_TASK,
            curator.CURATOR_PROMPT_VERSION,
            fixture["request"]["messages"],
            fixture["schema"],
            model=MODEL,
            root=self.root,
            at="2026-12-26",
            batch_transport=lambda *a: (_ for _ in ()).throw(TimeoutError()),
        )
        self.assertEqual(result["error"], "timeout")

        os.environ.pop("MISTRAL_API_KEY", None)
        result = mistral.call_mistral_batch(
            self.repo,
            "curator",
            curator.CURATOR_TASK,
            curator.CURATOR_PROMPT_VERSION,
            fixture["request"]["messages"],
            {"type": "object", "required": ["x"], "properties": {"x": {"type": "boolean"}}},
            model=MODEL,
            root=self.root,
            at="2026-12-26",
        )
        self.assertEqual(result["error"], "missing_key")

        self.write_config({"mistral_daily_budget_eur": 0})
        os.environ["MISTRAL_API_KEY"] = "test-key"
        result = mistral.call_mistral_batch(
            self.repo,
            "curator",
            curator.CURATOR_TASK,
            curator.CURATOR_PROMPT_VERSION,
            fixture["request"]["messages"],
            fixture["schema"],
            model=MODEL,
            root=self.root,
            at="2026-12-26",
        )
        self.assertEqual(result["error"], "budget_exceeded")


class DeterministicPass(Isolated):
    def test_exact_duplicate_merge_chooses_canonical_and_keeps_history(self) -> None:
        store = self.store()
        old = self.record("Always run targeted tests before each commit.", key="rule/repo/old")
        stale = self.record("Always run targeted tests before each commit.", key="rule/repo/stale")
        checked = self.record("Always run targeted tests before each commit.", key="rule/repo/checked")
        store.put(old)
        store.put(stale)
        store.put(checked)
        merges, expires = curator.deterministic_proposals(self.repo, self.root, "2026-12-26")
        self.assertEqual(expires, [])
        self.assertEqual(len(merges), 2)
        self.assertEqual(merges[0]["target_key"], "rule/repo/checked")
        self.assertTrue(all(m["source"] == "deterministic" and m["reason"] == "exact duplicate" for m in merges))
        result = curator.curator_run(self.repo, root=self.root, at="2026-12-26", mode="active")
        self.assertEqual(result["applied"]["merge"], 2)
        folded = {r["key"]: r for r in store.records()}
        self.assertEqual(folded["rule/repo/checked"]["status"], ms.CURRENT)
        self.assertEqual(folded["rule/repo/checked"]["seen_count"], 3)
        self.assertEqual(folded["rule/repo/checked"]["superseded_by"], None)
        for key in ("rule/repo/old", "rule/repo/stale"):
            self.assertEqual(folded[key]["status"], ms.SUPERSEDED)
            self.assertEqual(folded[key]["superseded_by"], folded["rule/repo/checked"]["content_hash"])
            self.assertEqual(folded[key]["valid_to"], "2026-12-26")
        self.assertEqual(len(store.path.read_text(encoding="utf-8").strip().split("\n")), 7)

    def test_stale_one_off_expires_but_seen_twice_or_boundary_does_not(self) -> None:
        store = self.store()
        stale = {**self.record("Old unused fact alpha beta gamma.", key="rule/repo/stale"), "last_seen": "2026-01-01"}
        seen = {**self.record("Old seen twice alpha beta gamma.", key="rule/repo/seen"), "last_seen": "2026-01-01", "seen_count": 2}
        boundary = {**self.record("Old boundary alpha beta gamma.", key="rule/repo/boundary"), "last_seen": "2026-04-05"}
        for record in (stale, seen, boundary):
            store.put(record)
        _merges, expires = curator.deterministic_proposals(self.repo, self.root, "2026-04-05")
        self.assertEqual([e["target_key"] for e in expires], ["rule/repo/stale"])
        result = curator.curator_run(self.repo, root=self.root, at="2026-04-05", mode="active")
        self.assertEqual(result["applied"]["expire"], 1)
        folded = {r["key"]: r for r in store.records()}
        self.assertEqual(folded["rule/repo/stale"]["status"], ms.SUPERSEDED)
        self.assertIsNone(folded["rule/repo/stale"]["superseded_by"])
        self.assertEqual(folded["rule/repo/stale"]["valid_to"], "2026-04-05")
        self.assertEqual(folded["rule/repo/seen"]["status"], ms.CURRENT)
        self.assertEqual(folded["rule/repo/boundary"]["status"], ms.CURRENT)

    def test_curator_off_does_nothing_and_writes_no_rows(self) -> None:
        self.add_pair()
        before = self.store().records()
        result = curator.curator_run(self.repo, root=self.root, at="2026-12-26")
        self.assertEqual(result["mode"], "off")
        self.assertEqual(result["proposals"], [])
        self.assertEqual(self.store().records(), before)
        self.assertEqual(self.rows(), [])
        self.assertEqual(shadow.read_shadow(self.repo, self.root), [])
        self.assertEqual(curator.format_curator(result), "curator is off\n")


class ShadowAndMeasures(Isolated):
    def test_shadow_logs_proposals_only_and_measures_counts(self) -> None:
        left, right = self.add_pair()
        before = self.store().records()
        fixture = self.fixture("curator-merge.json")
        transport, calls = self.batch_transport(fixture)
        result = curator.curator_run(
            self.repo,
            root=self.root,
            at="2026-12-26",
            mode="shadow",
            batch_transport=transport,
        )
        self.assertEqual(result["mode"], "shadow")
        self.assertEqual(result["status"], "ok")
        self.assertTrue(result["model_called"])
        self.assertEqual(result["model_proposals"], {"merge": 1, "supersede": 0, "expire": 0, "keep": 0})
        self.assertEqual(result["applied"], {"merge": 0, "supersede": 0, "expire": 0})
        self.assertEqual(result["unresolved_contested"], 1)
        self.assertEqual(self.store().records(), before)
        self.assertEqual(len(calls), 4)
        entries = shadow.read_shadow(self.repo, self.root)
        self.assertEqual(len(entries), 1)
        entry = entries[0]
        self.assertEqual(entry["event"], "shadow_curator")
        self.assertEqual(entry["at"], "2026-12-26")
        self.assertEqual(entry["mode"], "shadow")
        self.assertEqual(entry["model"], MODEL)
        self.assertEqual(entry["prompt_version"], curator.CURATOR_PROMPT_VERSION)
        self.assertTrue(entry["model_called"])
        self.assertEqual(entry["unresolved_contested"], 1)
        self.assertEqual(len(entry["proposals"]), 1)
        self.assertEqual(entry["proposals"][0]["action"], "merge")
        self.assertEqual(entry["proposals"][0]["pair_id"], curator.pair_id(left["content_hash"], right["content_hash"]))
        self.assertEqual(entry["proposals"][0]["source"], "model")
        rows = self.rows()
        self.assertEqual([r["event"] for r in rows], ["model_call", "curator"])
        row = rows[1]
        self.assertEqual(row["mode"], "shadow")
        self.assertEqual(row["status"], "ok")
        self.assertEqual(row["model"], MODEL)
        self.assertEqual(row["prompt_version"], curator.CURATOR_PROMPT_VERSION)
        self.assertEqual(row["deterministic"], {"merge": 0, "expire": 0})
        self.assertEqual(row["model_proposals"], {"merge": 1, "supersede": 0, "expire": 0, "keep": 0})
        self.assertEqual(row["applied"], {"merge": 0, "supersede": 0, "expire": 0})
        self.assertEqual(row["cost_eur"], 0.000006)
        self.assertEqual(row["unresolved_contested"], 1)
        self.assertIn("latency_ms", row)
        self.assertNotIn("statement", json.dumps(row))

    def test_no_contested_pairs_skips_model_call(self) -> None:
        self.store().put(self.record("A current standalone rule alpha beta."))
        result = curator.curator_run(self.repo, root=self.root, at="2026-12-26", mode="shadow")
        self.assertFalse(result["model_called"])
        self.assertEqual(result["cost_eur"], 0)
        self.assertEqual([r["event"] for r in self.rows()], ["curator"])
        self.assertEqual(shadow.read_shadow(self.repo, self.root)[0]["model_called"], False)

    def test_model_error_still_logs_deterministic_proposals_and_error_row(self) -> None:
        self.add_pair()
        fixture = self.fixture("curator-merge.json")
        transport, _calls = self.batch_transport(fixture)
        os.environ["MISTRAL_API_KEY"] = "test-key"
        result = curator.curator_run(
            self.repo,
            root=self.root,
            at="2026-12-26",
            mode="shadow",
            batch_transport=lambda *a: (_ for _ in ()).throw(TimeoutError()),
        )
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["cost_eur"], 0)
        self.assertEqual(self.rows()[-1]["status"], "error")
        self.assertEqual(shadow.read_shadow(self.repo, self.root)[0]["status"], "error")

    def test_proposals_redact_model_text_and_secrets_never_enter_logs(self) -> None:
        self.add_pair(f"left {TOKEN}", f"right {TOKEN}")
        fixture = self.fixture("curator-supersede.json")
        fixture["response"]["choices"][0]["message"]["content"] = json.dumps(
            {
                "proposals": [
                    {
                        "pair_id": curator.contested_pairs(self.repo, self.root)[0]["pair_id"],
                        "action": "supersede",
                        "statement": f"New rule {TOKEN}",
                        "reason": f"reason {TOKEN}",
                    }
                ]
            }
        )
        transport, calls = self.batch_transport(fixture)
        result = curator.curator_run(
            self.repo, root=self.root, at="2026-12-26", mode="shadow", batch_transport=transport
        )
        proposal = result["proposals"][0]
        self.assertEqual(proposal["statement"], "New rule token=[REDACTED]")
        self.assertEqual(proposal["reason"], "reason token=[REDACTED]")
        self.assertNotIn("SECRET", json.dumps(result))
        self.assertNotIn("SECRET", json.dumps(shadow.read_shadow(self.repo, self.root)))
        self.assertNotIn("SECRET", json.dumps(self.rows()))
        self.assertNotIn("SECRET", calls[0]["body"].decode("utf-8"))
        self.assertNotIn("test-key", json.dumps(self.rows()))

    def test_pair_cap_is_twenty_and_unresolved_counts_remaining(self) -> None:
        for index in range(22):
            self.add_pair(f"Left statement {index} alpha beta", f"Right statement {index} gamma delta")
        pairs = curator.contested_pairs(self.repo, self.root)
        self.assertEqual(len(pairs), 22)
        self.assertEqual(len(curator.contested_pairs(self.repo, self.root, limit=20)), 20)
        fixture = self.fixture("curator-merge.json")
        pair = pairs[0]
        fixture["response"]["choices"][0]["message"]["content"] = json.dumps(
            {"proposals": [{"pair_id": pair["pair_id"], "action": "keep", "statement": "", "reason": "hold"}]}
        )
        transport, _calls = self.batch_transport(fixture)
        result = curator.curator_run(
            self.repo, root=self.root, at="2026-12-26", mode="shadow", batch_transport=transport
        )
        self.assertEqual(result["model_proposals"]["keep"], 1)
        self.assertEqual(result["unresolved_contested"], 22)
        sent = json.loads(curator.curator_messages(pairs[:20])[1]["content"])
        self.assertEqual(len(sent["pairs"]), 20)

    def test_global_contested_pair_is_digested_and_counted(self) -> None:
        self.add_pair(scope="global")
        fixture = self.fixture("curator-merge.json")
        pair = curator.contested_pairs(self.repo, self.root)[0]
        fixture["response"]["choices"][0]["message"]["content"] = json.dumps(
            {"proposals": [{"pair_id": pair["pair_id"], "action": "keep", "statement": "", "reason": "hold"}]}
        )
        transport, _calls = self.batch_transport(fixture)
        result = curator.curator_run(
            self.repo, root=self.root, at="2026-12-26", mode="shadow", batch_transport=transport
        )
        self.assertEqual(result["proposals"][0]["scope"], "global")
        self.assertEqual(result["unresolved_contested"], 1)
        self.assertEqual(
            sorted(str(r["status"]) for r in self.store("global").records()),
            [str(ms.CONTESTED), str(ms.CURRENT)],
        )


class ActiveApply(Isolated):
    def _run_active(self, fixture: dict | None = None, *, action: str = "merge", statement: str = "", reason: str = "ok"):
        left, right = self.add_pair()
        pair = curator.contested_pairs(self.repo, self.root)[0] if fixture is None else None
        if fixture is None:
            fixture = self.fixture("curator-merge.json")
            fixture["response"]["choices"][0]["message"]["content"] = json.dumps(
                {"proposals": [{"pair_id": pair["pair_id"], "action": action, "statement": statement, "reason": reason}]}
            )
        transport, _calls = self.batch_transport(fixture)
        result = curator.curator_run(
            self.repo, root=self.root, at="2026-12-26", mode="active", batch_transport=transport
        )
        return result, left, right

    def test_active_merge_keeps_canonical_and_closes_other(self) -> None:
        result, left, right = self._run_active(action="merge")
        self.assertEqual(result["applied"], {"merge": 1, "supersede": 0, "expire": 0})
        self.assertEqual(result["unresolved_contested"], 0)
        folded = {r["content_hash"]: r for r in self.store().records()}
        self.assertEqual(folded[right["content_hash"]]["status"], ms.CURRENT)
        self.assertEqual(folded[right["content_hash"]]["seen_count"], 2)
        self.assertIsNone(folded[right["content_hash"]]["contested_with"])
        self.assertEqual(folded[left["content_hash"]]["status"], ms.SUPERSEDED)
        self.assertEqual(folded[left["content_hash"]]["superseded_by"], right["content_hash"])
        self.assertEqual(folded[left["content_hash"]]["valid_to"], "2026-12-26")

    def test_active_supersede_writes_successor_snapshot_and_keeps_history(self) -> None:
        result, left, right = self._run_active(
            action="supersede", statement=f"Always alpha beta gamma delta epsilon theta {TOKEN}", reason="settle"
        )
        self.assertEqual(result["applied"], {"merge": 0, "supersede": 1, "expire": 0})
        self.assertEqual(result["unresolved_contested"], 0)
        records = self.store().records()
        live = [r for r in records if r["status"] != ms.SUPERSEDED]
        self.assertEqual(len(live), 1)
        successor = live[0]
        self.assertEqual(successor["statement"], "Always alpha beta gamma delta epsilon theta token=[REDACTED]")
        self.assertEqual(successor["origin"] if "origin" in successor else successor["source"]["origin"], "curator")
        self.assertEqual(successor["key"], right["key"])
        self.assertEqual(successor["status"], ms.CURRENT)
        folded = {r["content_hash"]: r for r in records}
        for old in (left, right):
            self.assertEqual(folded[old["content_hash"]]["status"], ms.SUPERSEDED)
            self.assertEqual(folded[old["content_hash"]]["superseded_by"], successor["content_hash"])
            self.assertEqual(folded[old["content_hash"]]["valid_to"], "2026-12-26")
        lines = self.store().path.read_text(encoding="utf-8").strip().split("\n")
        self.assertGreaterEqual(len(lines), 5)

    def test_active_expire_closes_both_without_successor(self) -> None:
        result, left, right = self._run_active(action="expire", reason="stale")
        self.assertEqual(result["applied"], {"merge": 0, "supersede": 0, "expire": 1})
        self.assertEqual(result["unresolved_contested"], 0)
        folded = {r["content_hash"]: r for r in self.store().records()}
        for old in (left, right):
            self.assertEqual(folded[old["content_hash"]]["status"], ms.SUPERSEDED)
            self.assertIsNone(folded[old["content_hash"]]["superseded_by"])
            self.assertEqual(folded[old["content_hash"]]["valid_to"], "2026-12-26")

    def test_active_keep_leaves_contested_pair_for_david(self) -> None:
        result, left, right = self._run_active(action="keep", reason="needs David")
        self.assertEqual(result["model_proposals"], {"merge": 0, "supersede": 0, "expire": 0, "keep": 1})
        self.assertEqual(result["applied"], {"merge": 0, "supersede": 0, "expire": 0})
        self.assertEqual(result["unresolved_contested"], 1)
        folded = {r["content_hash"]: r for r in self.store().records()}
        self.assertEqual(folded[left["content_hash"]]["status"], ms.CONTESTED)
        self.assertEqual(folded[right["content_hash"]]["status"], ms.CURRENT)

    def test_active_applies_deterministic_merge_and_expire_with_model_error(self) -> None:
        store = self.store()
        store.put(self.record("Duplicate rule alpha beta gamma.", key="rule/repo/a"))
        store.put(self.record("Duplicate rule alpha beta gamma.", key="rule/repo/b"))
        store.put({**self.record("Stale rule delta epsilon zeta.", key="rule/repo/c"), "last_seen": "2026-01-01"})
        os.environ["MISTRAL_API_KEY"] = "test-key"
        result = curator.curator_run(
            self.repo,
            root=self.root,
            at="2026-12-26",
            mode="active",
            batch_transport=lambda *a: (_ for _ in ()).throw(TimeoutError()),
        )
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["applied"], {"merge": 1, "supersede": 0, "expire": 1})


class CliCurate(Isolated):
    def env(self) -> dict[str, str]:
        return {**os.environ, "VIBE_HOME": str(self.home), "TZ": "UTC"}

    def test_cli_shadow_uses_cache_and_json_shape(self) -> None:
        self.add_pair()
        self.write_config({"curator": "shadow"})
        fixture = self.fixture("curator-merge.json")
        pair = curator.contested_pairs(self.repo, self.root)[0]
        messages = curator.curator_messages([pair])
        model = config.model_for("curator", self.root)
        digest = mistral.request_hash(model, curator.CURATOR_PROMPT_VERSION, messages, curator.CURATOR_SCHEMA)
        cache = self.root / "cache" / "mistral"
        cache.mkdir(parents=True, exist_ok=True)
        proposal = {
            "proposals": [
                {
                    "pair_id": pair["pair_id"],
                    "action": "merge",
                    "statement": "",
                    "reason": "same",
                }
            ]
        }
        (cache / f"{digest}.json").write_text(json.dumps({"value": proposal}), encoding="utf-8")
        done = subprocess.run(
            [sys.executable, str(CLI), "--cwd", str(self.repo), "curate", "--json"],
            capture_output=True,
            text=True,
            env=self.env(),
            check=False,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        result = json.loads(done.stdout)
        self.assertEqual(result["mode"], "shadow")
        self.assertEqual(result["model_proposals"]["merge"], 1)
        self.assertEqual(result["applied"]["merge"], 0)
        self.assertEqual(shadow.read_shadow(self.repo, self.root)[0]["event"], "shadow_curator")
        self.assertEqual(self.rows()[-1]["event"], "curator")
        self.assertEqual(self.rows()[-1]["model_called"], True)


if __name__ == "__main__":
    unittest.main()
