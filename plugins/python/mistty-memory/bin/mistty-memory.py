"""Add, list and forget Mistty memory records. Stdlib only.

    python3 bin/mistty-memory.py add --type rule --subject no-full-suite \
        --statement "Run only the targeted tests." [--why ...] [--how ...] [--scope repo|global] \
        [--check-reply REGEX | --check-tool REGEX | --check-path GLOB]
    python3 bin/mistty-memory.py list [--all] [--json]
    python3 bin/mistty-memory.py forget <key-or-hash>
    python3 bin/mistty-memory.py import <index.md> [--type rule] [--scope repo|global] [--apply]
    python3 bin/mistty-memory.py candidates
    python3 bin/mistty-memory.py accept <id> [--type rule]
    python3 bin/mistty-memory.py report [--json]
    python3 bin/mistty-memory.py eval [--capture-labels FILE] [--duplicate-labels FILE] \
        [--rule-labels FILE] [--dedup-labels FILE] [--prose-labels FILE] [--json]
    python3 bin/mistty-memory.py curate [--json]

The repo is the one holding the working directory, or --cwd. A forgotten
record is closed with no successor, and the same key or statement is refused
on a later add. Import reads one record per top-level `- ` line of a markdown
index and only prints what it would do until --apply is given. Candidates
lists what the capture hook logged and accept never wrote; accept sends one
legacy candidate through the add path, so the dedup ladder still decides.
Report shows store counts plus capture, recall and rule-denial measures.
Eval computes duplicate rate, capture precision/recall, dedup judge agreement
and rule adherence from label JSONL files (formats in lib/measures.py). A rule that carries a check is
enforced, not just recalled: the rule-check hooks deny a matching tool call or
send the matching reply back.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))

import curator as curator_lib  # noqa: E402
import measures  # noqa: E402
from capture import find_candidate, mark_accepted, proposed  # noqa: E402
from memory_store import (  # noqa: E402
    CLOSED,
    CONTESTED,
    RESIGHTING,
    SCOPES,
    TYPES,
    RecordError,
    Store,
    index_lines,
    make_record,
    preview,
    subject_for,
)


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="mistty-memory")
    root.add_argument("--cwd", type=Path, default=Path.cwd(), help="a folder inside the repo")
    commands = root.add_subparsers(dest="command", required=True)
    add = commands.add_parser("add", help="store one record")
    add.add_argument("--type", required=True, choices=TYPES)
    add.add_argument("--subject", required=True, help="kebab-case slug")
    add.add_argument("--statement", required=True)
    add.add_argument("--why", default="")
    add.add_argument("--how", default="", help="how to apply it")
    add.add_argument("--scope", default="repo", choices=SCOPES)
    checks = add.add_mutually_exclusive_group()
    checks.add_argument("--check-reply", metavar="REGEX", help="rule only: send the reply back when it matches")
    checks.add_argument("--check-tool", metavar="REGEX", help="rule only: deny a tool call whose name plus input matches")
    checks.add_argument("--check-path", metavar="GLOB", help="rule only: deny a call on a path matching the glob")
    listing = commands.add_parser("list", help="show live records")
    listing.add_argument("--all", action="store_true", help="include forgotten and superseded records")
    listing.add_argument("--json", action="store_true")
    forget = commands.add_parser("forget", help="close a record by key or hash")
    forget.add_argument("ref")
    importing = commands.add_parser("import", help="one record per `- ` line of a markdown index")
    importing.add_argument("file", type=Path)
    importing.add_argument("--type", default="rule", choices=TYPES)
    importing.add_argument("--scope", default="repo", choices=SCOPES)
    importing.add_argument("--apply", action="store_true", help="write the records; without it, a dry run")
    commands.add_parser("candidates", help="list proposed candidates the capture hook logged")
    accept = commands.add_parser("accept", help="send one proposed candidate through the add path")
    accept.add_argument("id", help="the short id from candidates")
    accept.add_argument("--type", default="rule", choices=TYPES)
    report = commands.add_parser("report", help="store counts and capture, recall and rule-denial measures")
    report.add_argument("--json", action="store_true")
    evaluation = commands.add_parser("eval", help="duplicate rate, capture precision/recall, judge agreement and rule adherence")
    evaluation.add_argument("--capture-labels", "--captures", "--capture", dest="capture_labels", type=Path)
    evaluation.add_argument("--duplicate-labels", "--duplicates", "--duplicate", dest="duplicate_labels", type=Path)
    evaluation.add_argument("--rule-labels", "--rules", "--rule", dest="rule_labels", type=Path)
    evaluation.add_argument("--dedup-labels", "--dedup", "--residue-labels", dest="dedup_labels", type=Path)
    evaluation.add_argument("--prose-labels", "--prose", dest="prose_labels", type=Path)
    evaluation.add_argument("--json", action="store_true")
    curate = commands.add_parser("curate", help="run the curator pass: deterministic merge/expire and contested digest")
    curate.add_argument("--json", action="store_true")
    return root


def admit_record(scope: str, cwd: Path, record: dict) -> tuple[int, str]:
    """Admit through the ladder, print the one-line answer, return the code and verdict."""
    verdict, match = Store.for_scope(scope, cwd).admit(record)
    if verdict == CLOSED:
        print(f"refused: {match['key'] if match else record['key']} was forgotten")
        return 1, verdict
    if verdict == RESIGHTING and match:
        print(f"seen again: {match['key']} ({match.get('seen_count', 1)} times)")
    elif verdict == CONTESTED and match:
        print(f"contested: {record['key']} reads close to {match['key']}; both kept, neither recalled as one")
    else:
        print(f"stored: {record['key']} {record['content_hash']}")
    return 0, verdict


CHECK_FLAGS = (("check_reply", "reply_regex"), ("check_tool", "tool_pattern"), ("check_path", "path_glob"))


def check_from_args(args: argparse.Namespace) -> dict[str, str] | None:
    """The one check flag given, as a check dict, or None."""
    for flag, kind in CHECK_FLAGS:
        value = getattr(args, flag, None)
        if value:
            return {"kind": kind, "value": value}
    return None


def run_add(args: argparse.Namespace) -> int:
    check = check_from_args(args)
    if check is not None and args.type != "rule":
        print("refused: a check only rides on --type rule", file=sys.stderr)
        return 2
    try:
        record = make_record(
            type_=args.type,
            scope=args.scope,
            subject=args.subject,
            statement=args.statement,
            why=args.why,
            how_to_apply=args.how,
            check=check,
        )
    except RecordError as error:
        print(f"refused: {error}", file=sys.stderr)
        return 2
    code, _ = admit_record(args.scope, args.cwd, record)
    return code


def run_candidates(args: argparse.Namespace) -> int:
    entries = proposed(args.cwd)
    for entry in entries:
        print(f"{entry['id']}  score {entry.get('score', 0)}  {entry.get('subject', '')}")
        print(f"    {entry.get('statement', '')}")
    if not entries:
        print("no proposed candidates")
    return 0


def run_accept(args: argparse.Namespace) -> int:
    entry = find_candidate(args.cwd, args.id)
    if entry is None:
        print(f"no proposed candidate {args.id}")
        return 1
    try:
        record = make_record(
            type_=args.type,
            scope="repo",
            subject=str(entry["subject"]),
            statement=str(entry["statement"]),
            origin="capture",
        )
    except RecordError as error:
        print(f"refused: {error}", file=sys.stderr)
        return 2
    code, verdict = admit_record("repo", args.cwd, record)
    if code == 0:
        mark_accepted(args.cwd, str(entry["id"]), verdict)
    return code


def run_list(args: argparse.Namespace) -> int:
    records = []
    for scope in SCOPES:
        store = Store.for_scope(scope, args.cwd)
        records += store.records() if args.all else store.live()
    if args.json:
        for record in records:
            print(json.dumps(record, ensure_ascii=False))
        return 0
    for record in records:
        print(f"{record['content_hash']}  {record['status']:<10} x{record.get('seen_count', 1):<3} {record['key']}")
        print(f"    {record['statement']}")
        if isinstance(record.get("check"), dict):
            print(f"    check: {record['check'].get('kind')} {record['check'].get('value')}")
    if not records:
        print("no records")
    return 0


def run_forget(args: argparse.Namespace) -> int:
    closed = []
    for scope in SCOPES:
        closed += Store.for_scope(scope, args.cwd).forget(args.ref)
    if not closed:
        print(f"no live record has key or hash {args.ref}")
        return 1
    for record in closed:
        print(f"forgotten: {record['key']} {record['content_hash']}")
    return 0


def run_import(args: argparse.Namespace) -> int:
    try:
        text = args.file.read_text(encoding="utf-8", errors="replace")
    except OSError as error:
        print(f"cannot read {args.file}: {error}", file=sys.stderr)
        return 2
    candidates = [
        make_record(type_=args.type, scope=args.scope, subject=subject_for(s), statement=s, origin="import")
        for s in index_lines(text)
    ]
    store = Store.for_scope(args.scope, args.cwd)
    if args.apply:
        decisions = [(*store.admit(c), c) for c in candidates]
        rows = [(verdict, c, match) for verdict, match, c in decisions]
    else:
        rows = preview(candidates, store.records())
    counts: dict[str, int] = {}
    for verdict, candidate, match in rows:
        counts[verdict] = counts.get(verdict, 0) + 1
        against = f" (matches {match['key']})" if match and verdict != "new" else ""
        print(f"{verdict:<10} {candidate['key']}{against}")
    summary = ", ".join(f"{n} {v}" for v, n in sorted(counts.items())) or "no `- ` lines"
    print(f"{'imported' if args.apply else 'dry run, nothing written'}: {summary}")
    return 0


def run_report(args: argparse.Namespace) -> int:
    report = measures.build_report(args.cwd)
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        sys.stdout.write(measures.format_report(report))
    return 0


def run_eval(args: argparse.Namespace) -> int:
    try:
        result = measures.evaluate(
            args.cwd,
            capture_labels=args.capture_labels,
            duplicate_labels=args.duplicate_labels,
            rule_labels=args.rule_labels,
            dedup_labels=args.dedup_labels,
            prose_labels=args.prose_labels,
        )
    except ValueError as error:
        print(f"refused: {error}", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        sys.stdout.write(measures.format_eval(result))
    return 0


def run_curate(args: argparse.Namespace) -> int:
    result = curator_lib.curator_run(args.cwd)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        sys.stdout.write(curator_lib.format_curator(result))
    return 0


def main(argv: list[str]) -> int:
    args = parser().parse_args(argv)
    match args.command:
        case "add":
            return run_add(args)
        case "list":
            return run_list(args)
        case "import":
            return run_import(args)
        case "candidates":
            return run_candidates(args)
        case "accept":
            return run_accept(args)
        case "report":
            return run_report(args)
        case "eval":
            return run_eval(args)
        case "curate":
            return run_curate(args)
        case _:
            return run_forget(args)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
