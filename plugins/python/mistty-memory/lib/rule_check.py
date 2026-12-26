"""Rule checks: parse, validate and match a rule record's check field. Stdlib only.

A record of type rule may carry `check` = {"kind": ..., "value": ...} with
kind one of reply_regex, tool_pattern, path_glob. reply_regex tests the final
reply of a turn, tool_pattern tests the leaf tool name plus its JSON input,
and path_glob tests the input fields path, file_path and file with fnmatch.
A match means the rule broke. A rule without a check is recalled, never
enforced. Closed (superseded) records never enforce either.

A rule stored by one twin is enforced by whichever twin is installed, so a
pattern must mean the same in both or be refused at add time: parse_check
refuses any regex containing a construct whose meaning differs, with a
one-line reason naming the construct. At load time a stored pattern this
twin cannot parse or compile is skipped, never thrown.
"""

from __future__ import annotations

from fnmatch import fnmatchcase
from functools import lru_cache
import json
from pathlib import Path
import re
import sys
from typing import Any

from memory_store import Store

CHECK_KINDS = ("reply_regex", "tool_pattern", "path_glob")
REGEX_KINDS = ("reply_regex", "tool_pattern")
PATH_FIELDS = ("path", "file_path", "file")
RULE_TYPE = "rule"

# Constructs whose meaning differs between the Python and the JavaScript
# regex engines, in refusal order. The lookbehinds (?<= and (?<! mean the
# same in both and stay allowed. A None label means the matched text is the
# construct's name.
PORTABILITY = (
    (re.compile(r"\\A"), r"\A", "^"),
    (re.compile(r"\\Z"), r"\Z", "$"),
    (re.compile(r"\\z"), r"\z", None),
    (re.compile(r"\(\?P<"), "(?P<name>", None),
    (re.compile(r"\(\?<[A-Za-z_]"), "(?<name>", None),
    (re.compile(r"\\k<"), r"\k<", None),
    (re.compile(r"\\u\{"), r"\u{", None),
    # Python's \N{name} is not a JS escape; JS reads \N as a literal N.
    (re.compile(r"\\N(?:\{[^}]*\})?"), None, None),
    # Python conditionals (?(id)yes|no) are not JS groups.
    (re.compile(r"\(\?\("), "(?(...", None),
    # Python re has no Unicode property escapes; JS reads \p as a literal p.
    (re.compile(r"\\[pP](?:\{[^}]*\})?"), None, None),
    (re.compile(r"\(\?>"), "(?>", None),
    (re.compile(r"\(\?#"), "(?#", None),
    # An inline flag group such as (?i), (?i:) or (?-i:).
    (re.compile(r"\(\?[A-Za-z-]+[):]"), None, None),
    # A possessive quantifier: ++ *+ ?+ }+
    (re.compile(r"\+\+|\*\+|\?\+|\}\+"), None, None),
    # \d \s \w \b (and upper-case forms) are Unicode in Python re, ASCII in JS.
    (re.compile(r"\\[dDsSwWbB]"), None, None),
)


def portability_refusal(value: str) -> str | None:
    """The one-line refusal for the first construct the value contains, or None."""
    for pattern, label, hint in PORTABILITY:
        match = pattern.search(value)
        if match:
            name = label if label is not None else match.group(0)
            use = f"; use {hint}" if hint else ""
            return f"{name} means different things in the Python and JavaScript twins{use}."
    return None


class CheckError(ValueError):
    """A check the plugin refuses: bad shape, bad kind, a bad or non-portable regex."""


def parse_check(check: Any) -> dict[str, str]:
    """Validate a check and return it as a plain {"kind", "value"} dict."""
    if not isinstance(check, dict):
        raise CheckError(f"check is not an object: {check!r}")
    kind = check.get("kind")
    if kind not in CHECK_KINDS:
        raise CheckError(f"check kind must be one of {', '.join(CHECK_KINDS)}: {kind!r}")
    value = check.get("value")
    if not isinstance(value, str) or not value:
        raise CheckError(f"check value must be a non-empty string: {value!r}")
    if kind in REGEX_KINDS:
        refusal = portability_refusal(value)
        if refusal is not None:
            raise CheckError(refusal)
        try:
            re.compile(value)
        except re.error as error:
            raise CheckError(f"check value is not a valid regex: {value!r} ({error})") from error
    return {"kind": kind, "value": value}


@lru_cache(maxsize=256)
def _compile(value: str) -> re.Pattern[str]:
    return re.compile(value)


def match_reply(check: dict[str, str], reply: str) -> bool:
    """reply_regex: the pattern searches the final reply."""
    return _compile(check["value"]).search(reply) is not None


def tool_haystack(leaf_name: str, tool_input: Any) -> str:
    """What tool_pattern searches: the leaf tool name, then its JSON input."""
    try:
        blob = json.dumps(tool_input, ensure_ascii=False, sort_keys=True, default=str)
    except (TypeError, ValueError):
        blob = str(tool_input)
    return f"{leaf_name}\n{blob}"


def match_tool(check: dict[str, str], leaf_name: str, tool_input: Any) -> bool:
    """tool_pattern: the pattern searches the leaf tool name plus its JSON input."""
    return _compile(check["value"]).search(tool_haystack(leaf_name, tool_input)) is not None


def match_path(check: dict[str, str], tool_input: Any) -> bool:
    """path_glob: fnmatch on the input fields path, file_path and file."""
    if not isinstance(tool_input, dict):
        return False
    pattern = check["value"]
    return any(
        isinstance(tool_input.get(field), str) and fnmatchcase(tool_input[field], pattern)
        for field in PATH_FIELDS
    )


def active_checks(cwd: Path) -> list[tuple[dict[str, str], dict[str, Any]]]:
    """The live rule records of a folder that carry a check: (check, record) pairs.

    A stored check this twin cannot parse or compile is skipped (fail open),
    never thrown: one bad stored pattern must not silence the rest.
    """
    out: list[tuple[dict[str, str], dict[str, Any]]] = []
    for scope in ("repo", "global"):
        for record in Store.for_scope(scope, cwd).live():
            if record.get("type") != RULE_TYPE or record.get("check") is None:
                continue
            try:
                check = parse_check(record["check"])
            except CheckError as error:
                print(f"skipped: {record.get('key', '?')}: {error}", file=sys.stderr)
                continue
            out.append((check, record))
    return out


def breaking_reply(cwd: Path, reply: str) -> list[dict[str, Any]]:
    """The checked rules a final reply breaks."""
    return [
        record
        for check, record in active_checks(cwd)
        if check["kind"] == "reply_regex" and match_reply(check, reply)
    ]


def breaking_call(cwd: Path, leaf_name: str, tool_input: Any) -> list[dict[str, Any]]:
    """The checked rules a tool call breaks: tool_pattern and path_glob kinds."""
    out: list[dict[str, Any]] = []
    for check, record in active_checks(cwd):
        if check["kind"] == "tool_pattern" and match_tool(check, leaf_name, tool_input):
            out.append(record)
        elif check["kind"] == "path_glob" and match_path(check, tool_input):
            out.append(record)
    return out


def reason_for(records: list[dict[str, Any]]) -> str:
    """The deny reason: every broken rule named by subject and statement."""
    return "; ".join(f"broke the rule '{r.get('subject')}': {r.get('statement')}" for r in records)
