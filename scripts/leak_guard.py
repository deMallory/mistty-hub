#!/usr/bin/env python3
"""Leak guard for this repo: scan diffs and commit identities against a denylist.

The denylist is never committed here. Resolution order:
  1. $MISTTY_DENYLIST_FILE
  2. denylist.txt under .config/mistty-hub/ in the user home

No list found: print a loud warning and exit 0, unless
MISTTY_DENYLIST_STRICT=1, which exits 1. CI sets strict on same-repo events.

A hit prints the file, the line number and the matched text from the diff
only. The pattern itself is never printed. gitleaks also runs when it is
installed; CI runs it as its own job.

Usage: leak_guard.py staged|push|range <rev-range>
"""
from __future__ import annotations

from pathlib import Path
import os
import re
import shutil
import subprocess
import sys

ZERO = "0" * 40
HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")


def git(*args: str) -> str:
    return subprocess.run(
        ["git", *args], check=True, capture_output=True, text=True
    ).stdout


def list_path() -> Path:
    env = os.environ.get("MISTTY_DENYLIST_FILE")
    if env:
        return Path(env)
    return Path.home() / ".config" / "mistty-hub" / "denylist.txt"


def load_patterns() -> list[re.Pattern[str]]:
    path = list_path()
    if not path.is_file():
        if os.environ.get("MISTTY_DENYLIST_STRICT") == "1":
            print(f"leak guard: no denylist at {path}, strict mode, refusing", file=sys.stderr)
            sys.exit(1)
        print(
            f"leak guard: WARNING: no denylist at {path}, skipping denylist scan",
            file=sys.stderr,
        )
        return []
    return [
        re.compile(line, re.IGNORECASE)
        for line in path.read_text().splitlines()
        if line.strip() and not line.startswith("#")
    ]


def added(diff: str):
    """Yield (file, line number, text) for each added line of a unified diff."""
    current = ""
    lineno = 0
    for line in diff.splitlines():
        if line.startswith("+++ b/"):
            current = line[6:]
        elif line.startswith("+++"):
            current = line[4:]
        else:
            hunk = HUNK.match(line)
            if hunk:
                lineno = int(hunk.group(1))
            elif line.startswith("+"):
                yield current, lineno, line[1:]
                lineno += 1


def diff_items(diff: str) -> list[tuple[str, str]]:
    return [(f"{where}:{lineno}", text) for where, lineno, text in added(diff)]


def local_identity() -> list[tuple[str, str]]:
    out = []
    for var in ("GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"):
        out.append((var, git("var", var).rsplit(">", 1)[0]))
    return out


def commit_identities(rng: str) -> list[tuple[str, str]]:
    fmt = "--format=%an <%ae>%n%cn <%ce>%n%B"
    return [(f"{rng} identity or message", line) for line in git("log", fmt, rng).splitlines()]


def scan(label: str, found: list[tuple[str, str]], patterns: list[re.Pattern[str]]) -> int:
    hits = 0
    for pattern in patterns:
        for spot, text in found:
            if pattern.search(text):
                print(f"leak guard: {label}: {spot}: {text[:160]}", file=sys.stderr)
                hits += 1
    return hits


def gitleaks(args: list[str]) -> int:
    if shutil.which("gitleaks") is None:
        print("leak guard: gitleaks not installed, skipping; CI runs it as its own job", file=sys.stderr)
        return 0
    result = subprocess.run(["gitleaks", *args, "--no-banner", "--redact"])
    return 1 if result.returncode else 0


def staged(patterns: list[re.Pattern[str]]) -> int:
    hits = scan("staged diff", diff_items(git("diff", "--cached", "-U0", "--no-color")), patterns)
    hits += scan("staged identity", local_identity(), patterns)
    return hits + gitleaks(["protect", "--staged"])


def push(patterns: list[re.Pattern[str]]) -> int:
    hits = 0
    for line in sys.stdin.read().splitlines():
        _, local_sha, _, remote_sha = line.split()
        if local_sha == ZERO:
            continue  # a branch delete sends nothing
        if remote_sha == ZERO:
            revs = git("rev-list", local_sha, "--not", "--remotes").split()
            if not revs:
                continue
            rng = (
                f"{revs[-1]}^..{local_sha}"
                if git("rev-list", "--parents", "-n1", revs[-1]).split()[1:]
                else local_sha
            )
        else:
            rng = f"{remote_sha}..{local_sha}"
        found = commit_identities(rng) + diff_items(git("log", "-p", "--no-color", "--format=", rng))
        hits += scan(f"push {rng}", found, patterns)
        hits += gitleaks(["detect", f"--log-opts={rng}"])
    return hits


def range_mode(rng: str, patterns: list[re.Pattern[str]]) -> int:
    found = commit_identities(rng) + diff_items(git("log", "-p", "--no-color", "--format=", rng))
    hits = scan(f"range {rng}", found, patterns)
    return hits + gitleaks(["detect", f"--log-opts={rng}"])


def main() -> int:
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode not in {"staged", "push"} and not (mode == "range" and len(sys.argv) > 2):
        print("usage: leak_guard.py staged|push|range <rev-range>", file=sys.stderr)
        return 2
    patterns = load_patterns()
    if mode == "staged":
        hits = staged(patterns)
    elif mode == "push":
        hits = push(patterns)
    else:
        hits = range_mode(sys.argv[2], patterns)
    if hits:
        print(f"leak guard: refused, {hits} hit(s)", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
