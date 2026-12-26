"""Rows for the check field, the three matchers and the two rule-check hooks. Stdlib only: python3 -m unittest discover tests"""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

PLUGIN = Path(__file__).resolve().parent.parent
CALL_HOOK = PLUGIN / "hooks" / "rule_check_call.py"
REPLY_HOOK = PLUGIN / "hooks" / "rule_check_reply.py"
sys.path.insert(0, str(PLUGIN / "lib"))

import memory_store as ms  # noqa: E402
import rule_check  # noqa: E402

REPLY_RULE = {
    "kind": "reply_regex",
    "value": r"full (test )?suite",
}
TOOL_RULE = {"kind": "tool_pattern", "value": r"rm\s+-rf"}
PATH_RULE = {"kind": "path_glob", "value": "*/secrets/*"}


def rule(subject: str, statement: str, check: dict) -> dict:
    return ms.make_record(type_="rule", scope="repo", subject=subject, statement=statement, check=check)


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

    def seed(self, *records: dict) -> None:
        store = ms.Store.for_scope("repo", self.repo)
        for record in records:
            store.put(record)

    def run_hook(self, hook: Path, event: dict) -> subprocess.CompletedProcess[str]:
        # The real wire shape, built from the vibe SKILL.md payloads.
        base = {
            "session_id": "s1",
            "parent_session_id": None,
            "transcript_path": str(Path(self.tmp.name) / "transcript.jsonl"),
            "cwd": str(self.repo),
        }
        return subprocess.run(
            [sys.executable, str(hook)],
            input=json.dumps({**base, **event}),
            capture_output=True,
            text=True,
            env=self.env(),
            check=True,
        )

    def pre_tool(self, tool_name: str, tool_input: dict, **extra: object) -> subprocess.CompletedProcess[str]:
        return self.run_hook(
            CALL_HOOK,
            {
                "hook_event_name": "pre_tool",
                "tool_name": tool_name,
                "tool_call_id": "call_1",
                "tool_input": tool_input,
                **extra,
            },
        )

    def post_agent(self, response_text: str, **extra: object) -> subprocess.CompletedProcess[str]:
        return self.run_hook(
            REPLY_HOOK,
            {"hook_event_name": "post_agent", "agent_name": "default", "turn_id": "t1", "response_text": response_text, **extra},
        )


class Parse(unittest.TestCase):
    def test_each_kind_parses(self) -> None:
        for check in (REPLY_RULE, TOOL_RULE, PATH_RULE):
            self.assertEqual(rule_check.parse_check(check), check)

    def test_a_bad_regex_is_refused(self) -> None:
        with self.assertRaises(rule_check.CheckError):
            rule_check.parse_check({"kind": "reply_regex", "value": "(["})
        with self.assertRaises(ms.RecordError):
            rule("bad-regex", "Never do this.", {"kind": "tool_pattern", "value": "(["})

    def test_a_bad_shape_or_kind_is_refused(self) -> None:
        for bad in ("x", {"kind": "nope", "value": "x"}, {"kind": "reply_regex", "value": ""}, {"kind": "reply_regex"}):
            with self.assertRaises(rule_check.CheckError):
                rule_check.parse_check(bad)

    def test_a_pattern_whose_meaning_differs_between_the_twins_is_refused(self) -> None:
        cases = [
            (r"\Afoo", r"\A means different things in the Python and JavaScript twins; use ^."),
            (r"foo\Z", r"\Z means different things in the Python and JavaScript twins; use $."),
            (r"foo\z", r"\z means different things in the Python and JavaScript twins."),
            (r"(?P<name>x)", "(?P<name> means different things in the Python and JavaScript twins."),
            (r"(?<name>x)", "(?<name> means different things in the Python and JavaScript twins."),
            (r"x\k<name>", r"\k< means different things in the Python and JavaScript twins."),
            (r"\u{41}", r"\u{ means different things in the Python and JavaScript twins."),
            (r"(?>x)", "(?> means different things in the Python and JavaScript twins."),
            (r"(?# note)x", "(?# means different things in the Python and JavaScript twins."),
            (r"(?i)x", "(?i) means different things in the Python and JavaScript twins."),
            (r"a++", "++ means different things in the Python and JavaScript twins."),
        ]
        for value, reason in cases:
            with self.assertRaises(rule_check.CheckError) as caught:
                rule_check.parse_check({"kind": "tool_pattern", "value": value})
            self.assertEqual(str(caught.exception), reason, value)
            with self.assertRaises(ms.RecordError):
                rule("refuse", "Never do this.", {"kind": "reply_regex", "value": value})

    def test_the_lookbehinds_stay_allowed(self) -> None:
        for value in (r"(?<=a)b", r"(?<!a)b"):
            check = {"kind": "reply_regex", "value": value}
            self.assertEqual(rule_check.parse_check(check), check)

    def test_only_rule_records_carry_a_check(self) -> None:
        with self.assertRaises(ms.RecordError):
            ms.make_record(type_="preference", scope="repo", subject="s", statement="Prefer tea.", check=REPLY_RULE)
        record = rule("no-full-suite", "Never run the full test suite.", REPLY_RULE)
        self.assertEqual(record["check"], REPLY_RULE)
        plain = ms.make_record(type_="rule", scope="repo", subject="s", statement="Run the linter.")
        self.assertNotIn("check", plain)


class Matchers(unittest.TestCase):
    def test_reply_regex_searches_the_reply(self) -> None:
        self.assertTrue(rule_check.match_reply(REPLY_RULE, "I ran the full suite today."))
        self.assertFalse(rule_check.match_reply(REPLY_RULE, "I ran the targeted tests."))

    def test_tool_pattern_searches_the_leaf_name_plus_the_json_input(self) -> None:
        hay = rule_check.tool_haystack("bash", {"command": "rm -rf /tmp/x"})
        self.assertIn("bash", hay)
        self.assertTrue(rule_check.match_tool(TOOL_RULE, "bash", {"command": "rm -rf /tmp/x"}))
        self.assertFalse(rule_check.match_tool(TOOL_RULE, "bash", {"command": "ls"}))

    def test_path_glob_fnmatches_the_path_fields(self) -> None:
        self.assertTrue(rule_check.match_path(PATH_RULE, {"file_path": "config/secrets/a.env"}))
        self.assertTrue(rule_check.match_path(PATH_RULE, {"path": "x/secrets/b"}))
        self.assertTrue(rule_check.match_path(PATH_RULE, {"file": "cfg/secrets/c"}))
        self.assertFalse(rule_check.match_path(PATH_RULE, {"file_path": "src/main.py"}))
        self.assertFalse(rule_check.match_path(PATH_RULE, {"command": "touch x/secrets/y"}))
        self.assertFalse(rule_check.match_path(PATH_RULE, None))


class CallHook(Isolated):
    def test_a_breaking_pre_tool_call_denies_with_subject_and_statement(self) -> None:
        record = rule("no-rm-rf", "Never run rm -rf on a path.", TOOL_RULE)
        self.seed(record)
        run = self.pre_tool("file_system.bash", {"command": "rm -rf /tmp/x"})
        self.assertEqual(run.returncode, 0)
        payload = json.loads(run.stdout)
        self.assertEqual(payload["decision"], "deny")
        self.assertIn("no-rm-rf", payload["reason"])
        self.assertIn("Never run rm -rf on a path.", payload["reason"])

    def test_pre_tool_checks_subagent_calls_too(self) -> None:
        self.seed(rule("no-rm-rf", "Never run rm -rf on a path.", TOOL_RULE))
        run = self.pre_tool("file_system.bash", {"command": "rm -rf /tmp/x"}, parent_session_id="p1")
        self.assertEqual(json.loads(run.stdout)["decision"], "deny")

    def test_a_path_glob_rule_denies_on_a_matching_file_path(self) -> None:
        record = rule("no-secrets", "Never touch files under secrets.", PATH_RULE)
        self.seed(record)
        run = self.pre_tool("file_system.read_file", {"file_path": "config/secrets/a.env"})
        payload = json.loads(run.stdout)
        self.assertEqual(payload["decision"], "deny")
        self.assertIn("no-secrets", payload["reason"])

    def test_a_clean_call_is_silent(self) -> None:
        self.seed(
            rule("no-rm-rf", "Never run rm -rf on a path.", TOOL_RULE),
            rule("no-secrets", "Never touch files under secrets.", PATH_RULE),
            rule("no-full-suite", "Never run the full test suite.", REPLY_RULE),
        )
        for tool_name, tool_input in (
            ("file_system.bash", {"command": "ls"}),
            ("file_system.read_file", {"file_path": "src/main.py"}),
            ("file_system.write_file", {"path": "notes.txt", "content": "hello"}),
        ):
            run = self.pre_tool(tool_name, tool_input)
            self.assertEqual((run.returncode, run.stdout), (0, ""), tool_name)

    def test_a_rule_without_a_check_never_denies(self) -> None:
        self.seed(ms.make_record(type_="rule", scope="repo", subject="plain", statement="Never run rm -rf on a path."))
        run = self.pre_tool("file_system.bash", {"command": "rm -rf /tmp/x"})
        self.assertEqual((run.returncode, run.stdout), (0, ""))


class ReplyHook(Isolated):
    def test_a_breaking_main_reply_gets_the_retry(self) -> None:
        record = rule("no-full-suite", "Never say you ran the full test suite.", REPLY_RULE)
        self.seed(record)
        run = self.post_agent("Done, I ran the full suite to be sure.")
        self.assertEqual(run.returncode, 0)
        payload = json.loads(run.stdout)
        self.assertEqual(payload["decision"], "deny")
        self.assertIn("no-full-suite", payload["reason"])
        self.assertIn("Never say you ran the full test suite.", payload["reason"])

    def test_a_clean_reply_is_silent(self) -> None:
        self.seed(rule("no-full-suite", "Never say you ran the full test suite.", REPLY_RULE))
        run = self.post_agent("Done, I ran the targeted tests.")
        self.assertEqual((run.returncode, run.stdout), (0, ""))

    def test_a_subagent_reply_is_allowed_at_once(self) -> None:
        self.seed(rule("no-full-suite", "Never say you ran the full test suite.", REPLY_RULE))
        run = self.post_agent("I ran the full suite.", parent_session_id="p1")
        self.assertEqual((run.returncode, run.stdout), (0, ""))

    def test_a_closed_rule_never_enforces(self) -> None:
        record = rule("no-full-suite", "Never say you ran the full test suite.", REPLY_RULE)
        store = ms.Store.for_scope("repo", self.repo)
        store.put(record)
        store.forget(record["key"])
        run = self.post_agent("I ran the full suite.")
        self.assertEqual((run.returncode, run.stdout), (0, ""))
        run = self.pre_tool("file_system.bash", {"command": "rm -rf /tmp/x"})
        self.assertEqual((run.returncode, run.stdout), (0, ""))

    def test_a_stored_check_this_twin_cannot_parse_is_skipped(self) -> None:
        self.seed(rule("no-full-suite", "Never say you ran the full test suite.", REPLY_RULE))
        store = ms.Store.for_scope("repo", self.repo)
        with store.path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps({"content_hash": "zz", "key": "rule/repo/bad", "type": "rule", "status": "current", "subject": "bad", "statement": "bad", "check": {"kind": "reply_regex", "value": 42}}) + "\n")
        run = self.post_agent("I ran the full suite.")
        self.assertEqual(run.returncode, 0)
        payload = json.loads(run.stdout)
        self.assertEqual(payload["decision"], "deny")
        self.assertIn("no-full-suite", payload["reason"])
        self.assertIn("skipped", run.stderr)

    def test_a_stored_non_portable_pattern_is_skipped_never_thrown(self) -> None:
        self.seed(rule("no-full-suite", "Never say you ran the full test suite.", REPLY_RULE))
        store = ms.Store.for_scope("repo", self.repo)
        with store.path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps({"content_hash": "yy", "key": "rule/repo/legacy", "type": "rule", "status": "current", "subject": "legacy", "statement": "Stored before the refusal existed.", "check": {"kind": "reply_regex", "value": r"\Afull suite"}}) + "\n")
        run = self.post_agent("I ran the full suite.")
        self.assertEqual(run.returncode, 0)
        payload = json.loads(run.stdout)
        self.assertEqual(payload["decision"], "deny")
        self.assertIn("no-full-suite", payload["reason"])
        self.assertIn(r"\A", run.stderr)

    def test_a_non_matching_event_is_silent(self) -> None:
        self.seed(rule("no-full-suite", "Never say you ran the full test suite.", REPLY_RULE))
        run = self.run_hook(REPLY_HOOK, {"hook_event_name": "pre_agent", "prompt": "I ran the full suite."})
        self.assertEqual((run.returncode, run.stdout), (0, ""))
        bad = subprocess.run([sys.executable, str(REPLY_HOOK)], input="not json", capture_output=True, text=True, env=self.env())
        self.assertEqual((bad.returncode, bad.stdout), (0, ""))


if __name__ == "__main__":
    unittest.main()
