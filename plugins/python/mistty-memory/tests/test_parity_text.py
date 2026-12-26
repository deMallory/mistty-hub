"""Rows for the cross-twin text, hash, budget, path and portability parity. Stdlib only."""

from __future__ import annotations

import os
from pathlib import Path
import pwd
import sys
import unittest

PLUGIN = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PLUGIN / "lib"))

import memory_store as ms  # noqa: E402
import rule_check  # noqa: E402


class RegexPortability(unittest.TestCase):
    def test_new_nonportable_constructs_are_refused_with_their_names(self) -> None:
        cases = [
            (r"\d+", r"\d means different things in the Python and JavaScript twins."),
            (r"\s+", r"\s means different things in the Python and JavaScript twins."),
            (r"\w+", r"\w means different things in the Python and JavaScript twins."),
            (r"\bword\b", r"\b means different things in the Python and JavaScript twins."),
            (r"\D", r"\D means different things in the Python and JavaScript twins."),
            (r"\S", r"\S means different things in the Python and JavaScript twins."),
            (r"\W", r"\W means different things in the Python and JavaScript twins."),
            (r"\B", r"\B means different things in the Python and JavaScript twins."),
            (r"(?-i:x)", "(?-i: means different things in the Python and JavaScript twins."),
            (r"(?i:x)", "(?i: means different things in the Python and JavaScript twins."),
            (r"\N{LATIN SMALL LETTER A}", r"\N{LATIN SMALL LETTER A} means different things in the Python and JavaScript twins."),
            (r"(a)(?(1)b|c)", "(?(... means different things in the Python and JavaScript twins."),
            (r"\p{L}", r"\p{L} means different things in the Python and JavaScript twins."),
            (r"\P{L}", r"\P{L} means different things in the Python and JavaScript twins."),
        ]
        for value, reason in cases:
            self.assertEqual(rule_check.portability_refusal(value), reason, value)
            with self.assertRaises(rule_check.CheckError) as caught:
                rule_check.parse_check({"kind": "reply_regex", "value": value})
            self.assertEqual(str(caught.exception), reason, value)

    def test_portable_patterns_still_parse(self) -> None:
        for value in (r"rm +-rf", r"full (test )?suite", r"(?<=a)b", r"(?<!a)b"):
            check = {"kind": "reply_regex", "value": value}
            self.assertEqual(rule_check.parse_check(check), check)


class TextParity(unittest.TestCase):
    def test_content_hash_folds_python_whitespace_including_u0085(self) -> None:
        plain = ms.content_hash("k", "a b")
        for separator in (" ", "\t", "\n", "\r", "\v", "\f", "\u0085", "\x1c", "\x1d", "\x1e", "\x1f", "\u00a0", "\u2003", "\u3000"):
            self.assertEqual(ms.content_hash("k", f"a{separator}b"), plain, repr(separator))
        self.assertNotEqual(ms.content_hash("k", "a\ufeffb"), plain)

    def test_number_flips_use_unicode_decimal_digits(self) -> None:
        self.assertFalse(ms.flips("Ⅷ", "Ⅶ"))
        self.assertTrue(ms.flips("١", "٢"))
        self.assertFalse(ms.flips("²", "³"))
        self.assertTrue(ms.flips("10", "20"))

    def test_terms_drop_one_code_point_letters_and_recall_budget_counts_code_points(self) -> None:
        self.assertEqual(ms.terms("𐐀 go"), ["go"])
        statement = "deploys " + "😀" * 3000
        rec = ms.make_record(type_="rule", scope="repo", subject="emoji", statement=statement)
        text, hashes = ms.recall_text("deploys", [rec], set())
        self.assertIsNotNone(text)
        self.assertIn(statement, text or "")
        self.assertEqual(hashes, [rec["content_hash"]])

    def test_tilde_user_expansion_matches_the_account_home(self) -> None:
        entry = pwd.getpwuid(os.getuid())
        old = os.environ.get("VIBE_HOME")
        try:
            os.environ["VIBE_HOME"] = f"~{entry.pw_name}/vibe-parity"
            self.assertEqual(ms.vibe_home(), Path(entry.pw_dir) / "vibe-parity")
            os.environ["VIBE_HOME"] = f"~{entry.pw_name}"
            self.assertEqual(ms.vibe_home(), Path(entry.pw_dir))
            self.assertEqual(ms.repo_root(Path(f"~{entry.pw_name}/repo")), (Path(entry.pw_dir) / "repo").resolve())
        finally:
            if old is None:
                os.environ.pop("VIBE_HOME", None)
            else:
                os.environ["VIBE_HOME"] = old


if __name__ == "__main__":
    unittest.main()
