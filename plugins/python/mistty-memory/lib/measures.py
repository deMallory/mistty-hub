"""Measures, report and eval for the mistty-memory soak. Stdlib only.

`measures.jsonl` lives under the memory root (shared by both twins), one JSON
object per line, append-only, 0600 and written under the memory-root directory
lock. No prompt text or secrets are ever logged: only dates, repo hashes,
session ids, counts and verdict/action tallies.

Events:
  capture      {"event":"capture","date":"YYYY-MM-DD","repo":"<hash>",
                "session_id":"s1","count":2,"auto_write":true,
                "verdicts":{"new":1,"resighting":1},
                "actions":{"stored":1,"resighted":1}}
  recall       {"event":"recall","date":"...","repo":"...","session_id":"...",
                "count":3}
  rule_denial  {"event":"rule_denial","date":"...","repo":"...",
                "session_id":"...","count":1,"rules":["rule/repo/subject"]}
  model_call   {"event":"model_call","date":"...","repo":"...",
                "session_id":"...","task":"triage","model":"mistral-5-nano",
                "prompt_version":"v1","status":"ok","latency_ms":120,
                "prompt_tokens":12,"completion_tokens":7,"cost_eur":3e-06,
                "cache_hit":false,"attempts":1}
                An error row has status "error", zero tokens and cost, and
                carries "error":"<code>"; a cache hit has cache_hit true,
                zero tokens, cost and attempts. Never prompt text, response
                content or API keys.
  curator      {"event":"curator","date":"...","repo":"...",
                "session_id":"curator","mode":"shadow|active",
                "status":"ok|error","model":"ministral-8b-latest",
                "prompt_version":"curator-v1","model_called":true,
                "cost_eur":0.000006,"latency_ms":12,
                "deterministic":{"merge":1,"expire":0},
                "model_proposals":{"merge":1,"supersede":0,"expire":0,"keep":0},
                "applied":{"merge":0,"supersede":0,"expire":0},
                "unresolved_contested":0}
                One row per curator pass; no statement text.

Label JSONL files for `eval` (blank lines and corrupt lines are skipped):
  capture labels    one row per judged candidate:
                    {"id":"<candidate id>","keep":true}
                    or {"statement":"...","keep":false}
                    Aliases for keep: capture, worthy, expected, positive, label.
                    Predicted positive means a candidates.jsonl entry with that
                    id, or with the same redacted normalised statement.
  duplicate labels  one row per judged candidate/record:
                    {"id":"...","duplicate":true}
                    duplicate_rate = duplicate rows / labelled rows. Without
                    this file, duplicate_rate is the share of logged
                    candidates whose verdict is resighting, contested or closed.
  rule labels       one row per observed rule turn:
                    {"rule":"rule/repo/subject","adhered":true}
                    Aliases for adhered: followed, complied, ok, pass, label.
                    rule_adherence = adhered rows / labelled rows.
  prose labels      one row per judged rule turn:
                    {"rule_key":"rule/repo/subject","turn_id":"t1","violated":true,
                     "how_to_apply":"..."}
                    rule_key aliases: rule, key. Matches shadow_prose entries by
                    rule key and turn id; false_blocks count violated=true where
                    confirmed violated=false; retries count predicted violated=true.

Eval JSON has duplicate_rate, capture_precision, capture_recall,
shadow_capture_precision, shadow_capture_recall, dedup_judge_agreement,
prose_judge_agreement and rule_adherence (null when a denominator is zero) plus
the raw counts. Shadow capture scores the Stage 3A shadow log against the same
capture labels; dedup judge agreement scores Stage 3B shadow_dedup entries
against residue labels; prose judge agreement scores Stage 3C shadow_prose
entries against prose labels.
"""

from __future__ import annotations

from pathlib import Path
import json
import os
from typing import Any, Iterable

from capture import read_log, redact
from shadow import read_shadow
from memory_store import (
    CLOSED,
    CONTESTED,
    CURRENT,
    NEW,
    RESIGHTING,
    SUPERSEDED,
    Store,
    directory_lock,
    memory_root,
    normalize,
    repo_hash,
    today,
)

MEASURES_FILE = "measures.jsonl"
STATUS_KEYS = (CURRENT, CONTESTED, SUPERSEDED)
DUPLICATE_VERDICTS = frozenset({RESIGHTING, CONTESTED, CLOSED})
CAPTURE_BOOL_KEYS = ("keep", "capture", "worthy", "expected", "positive", "label")
RESIDUE_EVENT = "shadow_dedup"
RESIDUE_VERDICTS = ("same", "different", "contradicts", "unsure")
PROSE_EVENT = "shadow_prose"
PROSE_BOOL_KEYS = ("violated",)
RULE_BOOL_KEYS = ("adhered", "followed", "complied", "ok", "pass", "label")
TRUE_WORDS = frozenset({"true", "yes", "1", "keep", "positive", "good", "adhered", "followed", "pass"})
FALSE_WORDS = frozenset({"false", "no", "0", "drop", "negative", "bad", "violated", "failed", "fail"})
RATE_SCALE = 10_000


def measures_path(root: Path | None = None) -> Path:
    return (root or memory_root()) / MEASURES_FILE


def append_measure(row: dict[str, Any], root: Path | None = None) -> None:
    """Append one event line under the memory-root lock, keeping the file 0600."""
    path = measures_path(root)
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    with directory_lock(path.parent):
        fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as handle:
            os.fchmod(handle.fileno(), 0o600)
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
        os.chmod(path, 0o600)


def read_measures(root: Path | None = None) -> list[dict[str, Any]]:
    """Every parseable event line; a corrupt line is skipped."""
    try:
        lines = measures_path(root).read_text(encoding="utf-8").split("\n")
    except OSError:
        return []
    out: list[dict[str, Any]] = []
    for line in lines:
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            out.append(row)
    return out


def _session_text(value: Any) -> str:
    return value if isinstance(value, str) else ""


def _tally(entries: Iterable[dict[str, Any]], key: str) -> dict[str, int]:
    counts: dict[str, int] = {}
    for entry in entries:
        value = entry.get(key)
        if isinstance(value, str) and value:
            counts[value] = counts.get(value, 0) + 1
    return {name: counts[name] for name in sorted(counts)}


def record_capture(
    cwd: Path,
    session_id: Any,
    entries: list[dict[str, Any]],
    *,
    auto_write: bool,
    root: Path | None = None,
    at: str | None = None,
) -> None:
    """Log one capture event: counts of candidate verdicts and actions only."""
    row = {
        "event": "capture",
        "date": at or today(),
        "repo": repo_hash(cwd),
        "session_id": _session_text(session_id),
        "count": len(entries),
        "auto_write": bool(auto_write),
        "verdicts": _tally(entries, "verdict"),
        "actions": _tally(entries, "action"),
    }
    append_measure(row, root)


def record_recall(
    cwd: Path,
    session_id: Any,
    count: int,
    *,
    root: Path | None = None,
    at: str | None = None,
) -> None:
    """Log one recall block: how many records it added, never their text."""
    row = {
        "event": "recall",
        "date": at or today(),
        "repo": repo_hash(cwd),
        "session_id": _session_text(session_id),
        "count": max(0, int(count)),
    }
    append_measure(row, root)


def record_rule_denial(
    cwd: Path,
    session_id: Any,
    rules: list[str] | int,
    *,
    root: Path | None = None,
    at: str | None = None,
) -> None:
    """Log one rule denial: count and rule subjects, never the prompt or reply."""
    if isinstance(rules, int):
        subjects: list[str] = []
        count = max(0, rules)
    else:
        subjects = sorted(str(rule) for rule in rules)
        count = len(subjects)
    row = {
        "event": "rule_denial",
        "date": at or today(),
        "repo": repo_hash(cwd),
        "session_id": _session_text(session_id),
        "count": count,
        "rules": subjects,
    }
    append_measure(row, root)


def record_model_call(
    cwd: Path,
    session_id: Any,
    *,
    task: str,
    model: str,
    prompt_version: str,
    status: str,
    latency_ms: int,
    prompt_tokens: int = 0,
    completion_tokens: int = 0,
    cost_eur: float = 0.0,
    cache_hit: bool = False,
    attempts: int = 0,
    error: str | None = None,
    root: Path | None = None,
    at: str | None = None,
) -> None:
    """Log one model call: task, model, status, counts and cost, nothing else."""
    row = {
        "event": "model_call",
        "date": at or today(),
        "repo": repo_hash(cwd),
        "session_id": _session_text(session_id),
        "task": task,
        "model": model,
        "prompt_version": prompt_version,
        "status": status,
        "latency_ms": max(0, int(latency_ms)),
        "prompt_tokens": max(0, int(prompt_tokens)),
        "completion_tokens": max(0, int(completion_tokens)),
        "cost_eur": cost_eur,
        "cache_hit": bool(cache_hit),
        "attempts": max(0, int(attempts)),
    }
    if status == "error" and isinstance(error, str) and error:
        row["error"] = error
    append_measure(row, root)


def _store_for(scope: str, cwd: Path, root: Path | None) -> Store:
    base = root or memory_root()
    name = "global" if scope == "global" else repo_hash(cwd)
    return Store(base / name)


def _store_counts(records: list[dict[str, Any]]) -> dict[str, int]:
    counts = {"total": len(records), "current": 0, "contested": 0, "superseded": 0, "live": 0}
    for record in records:
        status = record.get("status")
        if status in STATUS_KEYS:
            counts[status] += 1
        if status != SUPERSEDED:
            counts["live"] += 1
    return counts


def _add_counts(target: dict[str, int], source: dict[str, int]) -> None:
    for key, value in source.items():
        target[key] = target.get(key, 0) + value


def _merge_tallies(target: dict[str, int], source: Any) -> None:
    if not isinstance(source, dict):
        return
    for key, value in source.items():
        if isinstance(key, str) and isinstance(value, int) and not isinstance(value, bool):
            target[key] = target.get(key, 0) + value


def _sorted_tally(tally: dict[str, int]) -> dict[str, int]:
    return {key: tally[key] for key in sorted(tally)}


def build_report(cwd: Path, root: Path | None = None) -> dict[str, Any]:
    """Store counts plus capture, recall and rule-denial tallies from measures."""
    repo_counts = _store_counts(_store_for("repo", cwd, root).records())
    global_counts = _store_counts(_store_for("global", cwd, root).records())
    total_counts = {"total": 0, "current": 0, "contested": 0, "superseded": 0, "live": 0}
    _add_counts(total_counts, repo_counts)
    _add_counts(total_counts, global_counts)

    capture = {"events": 0, "candidates": 0, "actions": {}, "verdicts": {}}
    recalls = {"events": 0, "records": 0}
    denials = {"events": 0, "count": 0}
    actions: dict[str, int] = {}
    verdicts: dict[str, int] = {}
    for row in read_measures(root):
        event = row.get("event")
        if event == "capture":
            capture["events"] += 1
            count = row.get("count")
            if isinstance(count, int) and not isinstance(count, bool):
                capture["candidates"] += count
            _merge_tallies(actions, row.get("actions"))
            _merge_tallies(verdicts, row.get("verdicts"))
        elif event == "recall":
            recalls["events"] += 1
            count = row.get("count")
            if isinstance(count, int) and not isinstance(count, bool):
                recalls["records"] += count
        elif event == "rule_denial":
            denials["events"] += 1
            count = row.get("count")
            if isinstance(count, int) and not isinstance(count, bool):
                denials["count"] += count
            elif isinstance(row.get("rules"), list):
                denials["count"] += len(row["rules"])
    capture["actions"] = _sorted_tally(actions)
    capture["verdicts"] = _sorted_tally(verdicts)
    return {
        "store": {"repo": repo_counts, "global": global_counts, "total": total_counts},
        "capture": capture,
        "recalls": recalls,
        "rule_denials": denials,
    }


def _tally_text(tally: dict[str, int]) -> str:
    if not tally:
        return "none"
    return ", ".join(f"{key} {tally[key]}" for key in sorted(tally))


def format_report(report: dict[str, Any]) -> str:
    store = report["store"]
    capture = report["capture"]
    recalls = report["recalls"]
    denials = report["rule_denials"]
    lines = ["store counts:"]
    for name in ("repo", "global", "total"):
        counts = store[name]
        label = "all" if name == "total" else name
        lines.append(
            f"  {label}: total {counts['total']}, live {counts['live']}, current {counts['current']}, "
            f"contested {counts['contested']}, superseded {counts['superseded']}"
        )
    lines += [
        "capture:",
        f"  events {capture['events']}, candidates {capture['candidates']}",
        f"  actions: {_tally_text(capture['actions'])}",
        f"  verdicts: {_tally_text(capture['verdicts'])}",
        "recalls:",
        f"  events {recalls['events']}, records {recalls['records']}",
        "rule denials:",
        f"  events {denials['events']}, count {denials['count']}",
    ]
    return "\n".join(lines) + "\n"


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    try:
        lines = path.read_text(encoding="utf-8").split("\n")
    except OSError as error:
        raise ValueError(f"cannot read {path}: {error.strerror or error}") from error
    rows: list[dict[str, Any]] = []
    for line in lines:
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            rows.append(row)
    return rows


def _label_bool(row: dict[str, Any], keys: tuple[str, ...]) -> bool | None:
    for key in keys:
        if key not in row:
            continue
        value = row[key]
        if isinstance(value, bool):
            return value
        if isinstance(value, str):
            low = value.strip().lower()
            if low in TRUE_WORDS:
                return True
            if low in FALSE_WORDS:
                return False
    return None


def _ratio(numerator: int, denominator: int) -> float | None:
    if denominator <= 0:
        return None
    scaled = int((numerator * RATE_SCALE / denominator) + 0.5)
    if scaled % RATE_SCALE == 0:
        return scaled // RATE_SCALE
    return scaled / RATE_SCALE


def _candidate_rows(cwd: Path, root: Path | None) -> list[dict[str, Any]]:
    return [entry for entry in read_log(cwd, root) if entry.get("event") != "accepted" and "verdict" in entry]


def _eval_capture(cwd: Path, root: Path | None, labels: Path | None) -> dict[str, Any]:
    tp = fp = fn = tn = 0
    if labels is not None:
        candidates = _candidate_rows(cwd, root)
        ids = {entry.get("id") for entry in candidates if isinstance(entry.get("id"), str)}
        statements = set()
        for entry in candidates:
            statement = entry.get("statement")
            if isinstance(statement, str):
                statements.add(normalize(statement))
        for row in _read_jsonl(labels):
            actual = _label_bool(row, CAPTURE_BOOL_KEYS)
            if actual is None:
                continue
            ref = row.get("id")
            statement = row.get("statement")
            predicted = (isinstance(ref, str) and ref in ids) or (
                isinstance(statement, str) and normalize(redact(statement)) in statements
            )
            if actual and predicted:
                tp += 1
            elif actual and not predicted:
                fn += 1
            elif predicted:
                fp += 1
            else:
                tn += 1
    precision = _ratio(tp, tp + fp)
    recall = _ratio(tp, tp + fn)
    return {
        "true_positive": tp,
        "false_positive": fp,
        "false_negative": fn,
        "true_negative": tn,
        "precision": precision,
        "recall": recall,
    }


def _eval_capture_shadow(cwd: Path, root: Path | None, labels: Path | None) -> dict[str, Any]:
    tp = fp = fn = tn = 0
    if labels is not None:
        ids: set[str] = set()
        statements: set[str] = set()
        for entry in read_shadow(cwd, root):
            if entry.get("status") != "ok" or not isinstance(entry.get("candidates"), list):
                continue
            for candidate in entry["candidates"]:
                if not isinstance(candidate, dict):
                    continue
                ref = candidate.get("id")
                if isinstance(ref, str):
                    ids.add(ref)
                statement = candidate.get("statement")
                if isinstance(statement, str):
                    statements.add(normalize(statement))
        for row in _read_jsonl(labels):
            actual = _label_bool(row, CAPTURE_BOOL_KEYS)
            if actual is None:
                continue
            ref = row.get("id")
            statement = row.get("statement")
            predicted = (isinstance(ref, str) and ref in ids) or (
                isinstance(statement, str) and normalize(redact(statement)) in statements
            )
            if actual and predicted:
                tp += 1
            elif actual and not predicted:
                fn += 1
            elif predicted:
                fp += 1
            else:
                tn += 1
    precision = _ratio(tp, tp + fp)
    recall = _ratio(tp, tp + fn)
    return {
        "true_positive": tp,
        "false_positive": fp,
        "false_negative": fn,
        "true_negative": tn,
        "precision": precision,
        "recall": recall,
    }


def _residue_statement_key(left: str, right: str) -> str:
    left_norm = normalize(redact(left))
    right_norm = normalize(redact(right))
    return "\n".join(sorted((left_norm, right_norm)))


def _eval_dedup_shadow(cwd: Path, root: Path | None, labels: Path | None) -> dict[str, Any]:
    total = agreed = false_supersedes = 0
    if labels is not None:
        by_pair: dict[str, str] = {}
        by_statement: dict[str, str] = {}
        for entry in read_shadow(cwd, root):
            if entry.get("event") != RESIDUE_EVENT or entry.get("status") != "ok":
                continue
            verdict = entry.get("verdict")
            if not isinstance(verdict, str) or verdict not in RESIDUE_VERDICTS:
                continue
            pid = entry.get("pair_id")
            if isinstance(pid, str):
                by_pair[pid] = verdict
            left = entry.get("candidate_statement")
            right = entry.get("record_statement")
            if isinstance(left, str) and isinstance(right, str):
                by_statement[_residue_statement_key(left, right)] = verdict
        for row in _read_jsonl(labels):
            actual = row.get("verdict")
            if not isinstance(actual, str):
                continue
            actual = actual.strip().lower()
            if actual not in RESIDUE_VERDICTS:
                continue
            prediction = None
            ref = row.get("pair_id")
            if isinstance(ref, str):
                prediction = by_pair.get(ref)
            if prediction is None:
                left = row.get("left", row.get("left_statement", row.get("candidate_statement")))
                right = row.get("right", row.get("right_statement", row.get("record_statement")))
                if isinstance(left, str) and isinstance(right, str):
                    prediction = by_statement.get(_residue_statement_key(left, right))
            total += 1
            if prediction == actual:
                agreed += 1
            if prediction == "contradicts" and actual != "contradicts":
                false_supersedes += 1
    return {
        "total": total,
        "agreed": agreed,
        "false_supersedes": false_supersedes,
        "agreement": _ratio(agreed, total),
    }


def _eval_prose_shadow(cwd: Path, root: Path | None, labels: Path | None) -> dict[str, Any]:
    total = agreed = false_blocks = retries = 0
    if labels is not None:
        by_pair: dict[str, bool] = {}
        for entry in read_shadow(cwd, root):
            if entry.get("event") != PROSE_EVENT or entry.get("status") != "ok":
                continue
            violated = entry.get("violated")
            rule_key = entry.get("rule_key")
            turn_id = entry.get("turn_id")
            if (
                not isinstance(violated, bool)
                or not isinstance(rule_key, str)
                or not isinstance(turn_id, str)
            ):
                continue
            by_pair[f"{rule_key}\n{turn_id}"] = violated
        for row in _read_jsonl(labels):
            rule_key = row.get("rule_key", row.get("rule", row.get("key")))
            turn_id = row.get("turn_id")
            actual = _label_bool(row, PROSE_BOOL_KEYS)
            if not isinstance(rule_key, str) or not isinstance(turn_id, str) or actual is None:
                continue
            total += 1
            predicted = by_pair.get(f"{rule_key}\n{turn_id}")
            if predicted is None:
                continue
            if predicted == actual:
                agreed += 1
            if predicted and not actual:
                false_blocks += 1
            if predicted:
                retries += 1
    return {
        "total": total,
        "agreed": agreed,
        "false_blocks": false_blocks,
        "retries": retries,
        "agreement": _ratio(agreed, total),
    }


def _eval_duplicates(cwd: Path, root: Path | None, labels: Path | None) -> dict[str, Any]:
    total = 0
    duplicates = 0
    if labels is not None:
        source = "labels"
        for row in _read_jsonl(labels):
            flag = _label_bool(row, ("duplicate",))
            if flag is None:
                continue
            total += 1
            duplicates += int(flag)
    else:
        source = "candidates"
        for entry in _candidate_rows(cwd, root):
            total += 1
            verdict = entry.get("verdict")
            action = entry.get("action")
            if (isinstance(verdict, str) and verdict in DUPLICATE_VERDICTS) or action in ("resighted", "contested", "closed"):
                duplicates += 1
    return {"source": source, "total": total, "duplicates": duplicates, "rate": _ratio(duplicates, total)}


def _eval_rules(labels: Path | None) -> dict[str, Any]:
    total = adhered = 0
    if labels is not None:
        for row in _read_jsonl(labels):
            flag = _label_bool(row, RULE_BOOL_KEYS)
            if flag is None:
                continue
            total += 1
            adhered += int(flag)
    violated = total - adhered
    return {"total": total, "adhered": adhered, "violated": violated, "rate": _ratio(adhered, total)}


def evaluate(
    cwd: Path,
    root: Path | None = None,
    *,
    capture_labels: Path | None = None,
    duplicate_labels: Path | None = None,
    rule_labels: Path | None = None,
    dedup_labels: Path | None = None,
    prose_labels: Path | None = None,
) -> dict[str, Any]:
    """Compute duplicate rate, capture precision/recall, judge agreement and rule adherence."""
    duplicates = _eval_duplicates(cwd, root, duplicate_labels)
    capture = _eval_capture(cwd, root, capture_labels)
    shadow_capture = _eval_capture_shadow(cwd, root, capture_labels)
    dedup = _eval_dedup_shadow(cwd, root, dedup_labels)
    prose = _eval_prose_shadow(cwd, root, prose_labels)
    rules = _eval_rules(rule_labels)
    return {
        "duplicate_rate": duplicates["rate"],
        "capture_precision": capture["precision"],
        "capture_recall": capture["recall"],
        "shadow_capture_precision": shadow_capture["precision"],
        "shadow_capture_recall": shadow_capture["recall"],
        "dedup_judge_agreement": dedup["agreement"],
        "prose_judge_agreement": prose["agreement"],
        "rule_adherence": rules["rate"],
        "duplicates": {
            "source": duplicates["source"],
            "total": duplicates["total"],
            "duplicates": duplicates["duplicates"],
        },
        "capture": {
            "true_positive": capture["true_positive"],
            "false_positive": capture["false_positive"],
            "false_negative": capture["false_negative"],
            "true_negative": capture["true_negative"],
        },
        "capture_shadow": {
            "true_positive": shadow_capture["true_positive"],
            "false_positive": shadow_capture["false_positive"],
            "false_negative": shadow_capture["false_negative"],
            "true_negative": shadow_capture["true_negative"],
        },
        "dedup_judge": {
            "total": dedup["total"],
            "agreed": dedup["agreed"],
            "false_supersedes": dedup["false_supersedes"],
        },
        "prose_judge": {
            "total": prose["total"],
            "agreed": prose["agreed"],
            "false_blocks": prose["false_blocks"],
            "retries": prose["retries"],
        },
        "rules": {"total": rules["total"], "adhered": rules["adhered"], "violated": rules["violated"]},
    }


def _rate_text(value: Any) -> str:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return "n/a"
    return f"{float(value):.4f}"


def format_eval(result: dict[str, Any]) -> str:
    duplicates = result["duplicates"]
    capture = result["capture"]
    capture_shadow = result["capture_shadow"]
    dedup = result["dedup_judge"]
    prose = result["prose_judge"]
    rules = result["rules"]
    lines = [
        f"duplicate rate: {_rate_text(result['duplicate_rate'])} "
        f"({duplicates['duplicates']}/{duplicates['total']}, {duplicates['source']})",
        f"capture precision: {_rate_text(result['capture_precision'])} "
        f"(tp {capture['true_positive']}, fp {capture['false_positive']})",
        f"capture recall: {_rate_text(result['capture_recall'])} "
        f"(tp {capture['true_positive']}, fn {capture['false_negative']})",
        f"shadow capture precision: {_rate_text(result['shadow_capture_precision'])} "
        f"(tp {capture_shadow['true_positive']}, fp {capture_shadow['false_positive']})",
        f"shadow capture recall: {_rate_text(result['shadow_capture_recall'])} "
        f"(tp {capture_shadow['true_positive']}, fn {capture_shadow['false_negative']})",
        f"dedup judge agreement: {_rate_text(result['dedup_judge_agreement'])} "
        f"(agreed {dedup['agreed']}/{dedup['total']})",
        f"dedup judge false supersedes: {dedup['false_supersedes']}",
        f"prose judge agreement: {_rate_text(result['prose_judge_agreement'])} "
        f"(agreed {prose['agreed']}/{prose['total']})",
        f"prose judge false blocks: {prose['false_blocks']}",
        f"prose judge retries: {prose['retries']}",
        f"rule adherence: {_rate_text(result['rule_adherence'])} "
        f"({rules['adhered']}/{rules['total']})",
    ]
    return "\n".join(lines) + "\n"
