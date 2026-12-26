"""No-network-safe Mistral chat client for mistty-memory. Stdlib only.

Stage 2 lays down the chat completions client; Stage 3D adds the Batch API
path with its 50% price factor. The client reads the shared config, posts to
<base url>/chat/completions or the batch files/batch endpoints through an
injectable transport (urllib by default), validates the reply content against
a local JSON Schema subset, caches verified values under the memory root and
logs one secret-free model_call row per call. It never raises to the caller:
every failure returns None (or an error batch result) and logs an error row,
and logging itself is fail-open.

No prompt text, messages, schema, response content, API key or Authorization
header ever reaches a measure row, a cache file name or stderr. Cache files
hold only {"value": <parsed value>} under <memory root>/cache/mistral/, and
the cache is shared with the JavaScript twin.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import tempfile
import time
from typing import Any, Callable, NamedTuple
import urllib.error
import urllib.parse
import urllib.request

from config import load_config, mistral_api_key, model_for
from measures import read_measures, record_model_call
from memory_store import memory_root, today

Transport = Callable[[str, dict[str, str], bytes, float], tuple[int, bytes]]
BatchTransport = Callable[[str, str, dict[str, str], bytes, float], tuple[int, bytes]]
Sleep = Callable[[float], None]

CACHE_SEGMENTS = ("cache", "mistral")
BATCH_POLL_INTERVAL_SECONDS = 5.0
BATCH_MAX_POLLS = 360
BATCH_COST_FACTOR = 0.5
BATCH_BOUNDARY = "----mistty-memory-batch"
BATCH_ENDPOINT = "/v1/chat/completions"
BATCH_CUSTOM_ID = "request_0"
BATCH_TERMINAL = frozenset({"SUCCESS", "FAILED", "CANCELLED", "TIMEOUT_EXCEEDED", "TIMED_OUT", "EXPIRED"})
TYPE_NAMES = frozenset({"object", "array", "string", "number", "integer", "boolean", "null"})
RETRYABLE_STATUSES = frozenset({408, 429})
_MISS = object()


class _Reply(NamedTuple):
    """One parsed success body: the value, or the error code that refused it."""

    value: Any = None
    error: str = ""
    prompt_tokens: int = 0
    completion_tokens: int = 0


def _reject_constant(name: str) -> None:
    """json.loads parse_constant hook: NaN and Infinity are not JSON."""
    raise ValueError(f"invalid JSON constant: {name}")


def _strict_loads(text: str) -> Any:
    """json.loads that refuses the NaN and Infinity literals JS JSON.parse refuses."""
    return json.loads(text, parse_constant=_reject_constant)


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _integral(value: Any) -> int | None:
    """An integer value; bool refused, an integral float folded to int."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        return int(value)
    return None


def request_hash(model: str, prompt_version: str, messages: Any, schema: Any) -> str:
    """Sha256 hex of the canonical request JSON: keys sorted, no spaces."""
    payload = {"model": model, "prompt_version": prompt_version, "messages": messages, "schema": schema}
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _schema_shape_ok(schema: Any) -> bool:
    """Whether `schema` stays inside the supported JSON Schema subset."""
    if not isinstance(schema, dict):
        return False
    if "type" in schema:
        names = schema["type"]
        if isinstance(names, str):
            names = [names]
        if (
            not isinstance(names, list)
            or not names
            or any(not isinstance(name, str) or name not in TYPE_NAMES for name in names)
        ):
            return False
    if "enum" in schema and not isinstance(schema["enum"], list):
        return False
    if "properties" in schema:
        properties = schema["properties"]
        if not isinstance(properties, dict):
            return False
        if any(not isinstance(key, str) or not _schema_shape_ok(sub) for key, sub in properties.items()):
            return False
    if "required" in schema:
        required = schema["required"]
        if not isinstance(required, list) or any(not isinstance(key, str) for key in required):
            return False
    if "additionalProperties" in schema and not isinstance(schema["additionalProperties"], bool):
        return False
    if "items" in schema and not _schema_shape_ok(schema["items"]):
        return False
    for key in ("minItems", "maxItems", "minLength", "maxLength"):
        if key in schema:
            bound = _integral(schema[key])
            if bound is None or bound < 0:
                return False
    return True


def _type_matches(value: Any, name: str) -> bool:
    if name == "object":
        return isinstance(value, dict)
    if name == "array":
        return isinstance(value, list)
    if name == "string":
        return isinstance(value, str)
    if name == "number":
        return _is_number(value)
    if name == "integer":
        return _integral(value) is not None
    if name == "boolean":
        return isinstance(value, bool)
    return value is None


def _json_equal(left: Any, right: Any) -> bool:
    """Exact JSON equality: true is not 1, and the number 1 equals 1.0."""
    if isinstance(left, bool) or isinstance(right, bool):
        return isinstance(left, bool) and isinstance(right, bool) and left == right
    if _is_number(left) and _is_number(right):
        return left == right
    if type(left) is not type(right):
        return False
    if isinstance(left, list):
        return len(left) == len(right) and all(_json_equal(a, b) for a, b in zip(left, right))
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(_json_equal(left[key], right[key]) for key in left)
    return left == right


def _validate_value(value: Any, schema: dict[str, Any]) -> bool:
    if "type" in schema:
        names = schema["type"]
        if isinstance(names, str):
            names = [names]
        if not any(_type_matches(value, name) for name in names):
            return False
    if "enum" in schema and not any(_json_equal(value, option) for option in schema["enum"]):
        return False
    if isinstance(value, dict):
        properties = schema.get("properties") or {}
        for key, subschema in properties.items():
            if key in value and not _validate_value(value[key], subschema):
                return False
        if any(key not in value for key in schema.get("required") or []):
            return False
        if schema.get("additionalProperties") is False and any(key not in properties for key in value):
            return False
    if isinstance(value, list):
        if "items" in schema and any(not _validate_value(item, schema["items"]) for item in value):
            return False
        if "minItems" in schema and len(value) < schema["minItems"]:
            return False
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            return False
    if isinstance(value, str):
        if "minLength" in schema and len(value) < schema["minLength"]:
            return False
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            return False
    return True


def validate_schema(value: Any, schema: Any) -> bool:
    """Whether `value` satisfies `schema` in the supported JSON Schema subset.

    Supports type (one name or a list), object properties, required and
    additionalProperties false, array items, minItems and maxItems, enum,
    and string minLength and maxLength. Unknown keywords are ignored. An
    invalid schema shape validates nothing.
    """
    if not _schema_shape_ok(schema):
        return False
    return _validate_value(value, schema)


def _urllib_transport(url: str, headers: dict[str, str], body: bytes, timeout_seconds: float) -> tuple[int, bytes]:
    """POST `body` with urllib; an HTTP error status comes back as (status, body)."""
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()
    except urllib.error.URLError as error:
        if isinstance(error.reason, TimeoutError):
            raise TimeoutError(f"timed out after {timeout_seconds} seconds") from error
        raise


def _urllib_batch_transport(
    method: str, url: str, headers: dict[str, str], body: bytes, timeout_seconds: float
) -> tuple[int, bytes]:
    """Batch API step through urllib: POST or GET, returning (status, body)."""
    data = None if method == "GET" else body
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()
    except urllib.error.URLError as error:
        if isinstance(error.reason, TimeoutError):
            raise TimeoutError(f"timed out after {timeout_seconds} seconds") from error
        raise


def _cache_dir(root: Path) -> Path:
    return root.joinpath(*CACHE_SEGMENTS)


def _cache_path(root: Path, digest: str) -> Path:
    return _cache_dir(root) / f"{digest}.json"


def _read_cache(root: Path, digest: str, schema: Any) -> Any:
    """The cached value, or _MISS unless the file parses, carries value and validates."""
    try:
        raw = _strict_loads(_cache_path(root, digest).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return _MISS
    if not isinstance(raw, dict) or "value" not in raw:
        return _MISS
    value = raw["value"]
    return value if validate_schema(value, schema) else _MISS


def _write_cache(root: Path, digest: str, value: Any) -> None:
    """Atomic cache write: a 0600 temp file in the 0700 directory, then replace."""
    directory = _cache_dir(root)
    directory.mkdir(parents=True, mode=0o700, exist_ok=True)
    os.chmod(directory, 0o700)
    fd, tmp_name = tempfile.mkstemp(dir=directory, prefix=f".{digest}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            os.fchmod(handle.fileno(), 0o600)
            handle.write(json.dumps({"value": value}, ensure_ascii=False))
        os.replace(tmp_name, _cache_path(root, digest))
        os.chmod(_cache_path(root, digest), 0o600)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _count(value: Any) -> int:
    """A non-negative integer token count, else 0."""
    integer = _integral(value)
    return integer if integer is not None and integer >= 0 else 0


def _message_text(content: Any) -> str | None:
    """The JSON text of a message content string or reasoning content-block list."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "".join(parts)
    return None


def _parse_success(payload: bytes, schema: Any) -> _Reply:
    """Parse one 2xx body into a validated value, or name the error code."""
    try:
        outer = _strict_loads(payload.decode("utf-8"))
    except ValueError:
        return _Reply(error="bad_envelope")
    if not isinstance(outer, dict):
        return _Reply(error="bad_envelope")
    choices = outer.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return _Reply(error="bad_envelope")
    message = choices[0].get("message")
    content = _message_text(message.get("content")) if isinstance(message, dict) else None
    if not isinstance(content, str):
        return _Reply(error="bad_envelope")
    try:
        value = _strict_loads(content)
    except ValueError:
        return _Reply(error="bad_json")
    if not validate_schema(value, schema):
        return _Reply(error="schema")
    usage = outer.get("usage")
    if not isinstance(usage, dict):
        usage = {}
    return _Reply(
        value=value,
        prompt_tokens=_count(usage.get("prompt_tokens")),
        completion_tokens=_count(usage.get("completion_tokens")),
    )


def _cost_eur(
    config: dict[str, Any], model: str, prompt_tokens: int, completion_tokens: int, discount: float = 1.0
) -> float:
    prices = config["mistral_prices_eur"].get(model)
    if not isinstance(prices, dict):
        return 0.0
    return round(
        (prompt_tokens * prices["input"] + completion_tokens * prices["output"]) * discount / 1_000_000, 6
    )


def _spent_on(root: Path, day: str) -> float:
    """The cost_eur sum over that day's model_call rows, all repos."""
    total = 0.0
    for row in read_measures(root):
        if row.get("event") != "model_call" or row.get("date") != day:
            continue
        cost = row.get("cost_eur")
        if _is_number(cost) and math.isfinite(cost):
            total += cost
    return total


def call_mistral(
    cwd: Path,
    session_id: Any,
    task: str,
    prompt_version: str,
    messages: Any,
    schema: Any,
    *,
    model: str | None = None,
    root: Path | None = None,
    at: str | None = None,
    transport: Transport | None = None,
    sleep: Sleep | None = None,
) -> Any:
    """One chat completions call with cache, budget, retries and measure rows.

    Returns the parsed, schema-validated value, or None on every failure.
    Never raises to the caller.
    """
    try:
        return _call(
            cwd,
            session_id,
            task,
            prompt_version,
            messages,
            schema,
            model=model,
            root=root,
            at=at,
            transport=transport,
            sleep=sleep,
        )
    except Exception:
        return None


def _call(
    cwd: Path,
    session_id: Any,
    task: str,
    prompt_version: str,
    messages: Any,
    schema: Any,
    *,
    model: str | None,
    root: Path | None,
    at: str | None,
    transport: Transport | None,
    sleep: Sleep | None,
) -> Any:
    base = root or memory_root()
    config = load_config(base)
    model = model or model_for(task, base)
    day = at or today()
    send = transport if transport is not None else _urllib_transport
    pause = sleep if sleep is not None else time.sleep
    started = time.monotonic()

    def log(status: str, **fields: Any) -> None:
        try:
            record_model_call(
                cwd,
                session_id,
                task=task,
                model=model,
                prompt_version=prompt_version,
                status=status,
                root=base,
                at=at,
                **fields,
            )
        except Exception:
            pass

    def elapsed_ms() -> int:
        return max(0, int((time.monotonic() - started) * 1000))

    digest = request_hash(model, prompt_version, messages, schema)
    cached = _read_cache(base, digest, schema)
    if cached is not _MISS:
        log("ok", latency_ms=0, cost_eur=0, cache_hit=True)
        return cached

    key = mistral_api_key(base)
    if not key:
        log("error", error="missing_key", latency_ms=elapsed_ms())
        return None

    if _spent_on(base, day) >= config["mistral_daily_budget_eur"]:
        log("error", error="budget_exceeded", latency_ms=elapsed_ms())
        return None

    url = config["mistral_base_url"].rstrip("/") + "/chat/completions"
    headers = {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    body = json.dumps(
        {
            "model": model,
            "messages": messages,
            "max_tokens": config["mistral_max_tokens"],
            "response_format": {"type": "json_object"},
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    timeout = float(config["mistral_timeout_seconds"])
    max_attempts = 1 + int(config["mistral_max_retries"])
    backoff = float(config["mistral_retry_backoff_seconds"])

    failure = "network"
    attempts = 0
    for index in range(max_attempts):
        attempts = index + 1
        retry = False
        try:
            status, payload = send(url, headers, body, timeout)
        except TimeoutError:
            failure, retry = "timeout", True
        except Exception:
            failure, retry = "network", True
        else:
            if 200 <= status < 300:
                reply = _parse_success(payload, schema)
                if reply.error:
                    failure = reply.error
                else:
                    try:
                        _write_cache(base, digest, reply.value)
                    except Exception:
                        pass
                    log(
                        "ok",
                        latency_ms=elapsed_ms(),
                        prompt_tokens=reply.prompt_tokens,
                        completion_tokens=reply.completion_tokens,
                        cost_eur=_cost_eur(config, model, reply.prompt_tokens, reply.completion_tokens),
                        attempts=attempts,
                    )
                    return reply.value
            elif status in RETRYABLE_STATUSES or 500 <= status <= 599:
                failure, retry = f"http_{status}", True
            else:
                failure = f"http_{status}"
        if not retry:
            break
        if index + 1 < max_attempts:
            delay = backoff * (2 ** index)
            if delay > 0:
                pause(delay)
    log("error", error=failure, latency_ms=elapsed_ms(), attempts=attempts)
    return None


def call_mistral_batch(
    cwd: Path,
    session_id: Any,
    task: str,
    prompt_version: str,
    messages: Any,
    schema: Any,
    *,
    model: str | None = None,
    root: Path | None = None,
    at: str | None = None,
    batch_transport: BatchTransport | None = None,
    sleep: Sleep | None = None,
) -> dict[str, Any]:
    """One Batch API call with cache, budget, polling, schema validation and measure rows.

    Returns a result dict with value, status, model, prompt_version, cost_eur,
    latency_ms, cache_hit and error. Never raises to the caller. Batch calls
    cost half the chat completions rate (BATCH_COST_FACTOR) and never retry a
    failed step.
    """
    fallback_model = model or ""
    try:
        base = root or memory_root()
        fallback_model = model or model_for(task, base)
        return _call_batch(
            cwd,
            session_id,
            task,
            prompt_version,
            messages,
            schema,
            model=fallback_model,
            root=base,
            at=at,
            batch_transport=batch_transport,
            sleep=sleep,
        )
    except Exception:
        return {
            "value": None,
            "status": "error",
            "model": fallback_model,
            "prompt_version": prompt_version,
            "cost_eur": 0.0,
            "latency_ms": 0,
            "cache_hit": False,
            "error": "internal",
        }


def _decode_batch_json(payload: bytes) -> Any:
    """Strict JSON from a batch step; _MISS on bad UTF-8 or bad JSON."""
    try:
        return _strict_loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return _MISS


def _batch_envelope(chosen: dict[str, Any]) -> bytes | None:
    """The chat completion envelope bytes from one batch output line, or None."""
    response = chosen.get("response")
    if isinstance(response, dict):
        status_code = response.get("status_code")
        if status_code is not None:
            if isinstance(status_code, bool) or not isinstance(status_code, int) or not (200 <= status_code < 300):
                return None
        inner = response.get("body")
        if isinstance(inner, dict):
            return json.dumps(inner, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if isinstance(inner, str):
            return inner.encode("utf-8")
        return None
    if "choices" in chosen:
        return json.dumps(chosen, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return None


def _call_batch(
    cwd: Path,
    session_id: Any,
    task: str,
    prompt_version: str,
    messages: Any,
    schema: Any,
    *,
    model: str,
    root: Path,
    at: str | None,
    batch_transport: BatchTransport | None,
    sleep: Sleep | None,
) -> dict[str, Any]:
    config = load_config(root)
    day = at or today()
    send = batch_transport if batch_transport is not None else _urllib_batch_transport
    pause = sleep if sleep is not None else time.sleep
    started = time.monotonic()

    def log(status: str, **fields: Any) -> None:
        try:
            record_model_call(
                cwd,
                session_id,
                task=task,
                model=model,
                prompt_version=prompt_version,
                status=status,
                root=root,
                at=at,
                **fields,
            )
        except Exception:
            pass

    def elapsed_ms() -> int:
        return max(0, int((time.monotonic() - started) * 1000))

    def result(
        value: Any,
        status: str,
        *,
        error: str | None = None,
        cost: float = 0.0,
        cache_hit: bool = False,
        latency_ms: int | None = None,
    ) -> dict[str, Any]:
        return {
            "value": value,
            "status": status,
            "model": model,
            "prompt_version": prompt_version,
            "cost_eur": cost,
            "latency_ms": elapsed_ms() if latency_ms is None else latency_ms,
            "cache_hit": cache_hit,
            "error": error,
        }

    def fail(code: str, attempts: int) -> dict[str, Any]:
        log("error", error=code, latency_ms=elapsed_ms(), attempts=attempts)
        return result(None, "error", error=code)

    digest = request_hash(model, prompt_version, messages, schema)
    cached = _read_cache(root, digest, schema)
    if cached is not _MISS:
        log("ok", latency_ms=0, cost_eur=0, cache_hit=True)
        return result(cached, "ok", cache_hit=True, latency_ms=0)

    key = mistral_api_key(root)
    if not key:
        return fail("missing_key", 0)

    if _spent_on(root, day) >= config["mistral_daily_budget_eur"]:
        return fail("budget_exceeded", 0)

    batch_base = config["mistral_batch_base_url"].rstrip("/")
    timeout = float(config["mistral_timeout_seconds"])
    def step(method: str, url: str, headers: dict[str, str], body: bytes) -> tuple[bytes | None, str]:
        try:
            status, payload = send(method, url, headers, body, timeout)
        except TimeoutError:
            return None, "timeout"
        except Exception:
            return None, "network"
        if not (200 <= status < 300):
            return None, f"http_{status}"
        return payload, ""

    body_json = {
        "model": model,
        "messages": messages,
        "max_tokens": config["mistral_max_tokens"],
        "response_format": {"type": "json_object"},
    }
    line = json.dumps(
        {"custom_id": BATCH_CUSTOM_ID, "body": body_json},
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    multipart = (
        f"--{BATCH_BOUNDARY}\r\n"
        'Content-Disposition: form-data; name="purpose"\r\n\r\n'
        "batch\r\n"
        f"--{BATCH_BOUNDARY}\r\n"
        'Content-Disposition: form-data; name="file"; filename="batch.jsonl"\r\n'
        "Content-Type: application/jsonl\r\n\r\n"
    ).encode("utf-8") + line + f"\r\n--{BATCH_BOUNDARY}--\r\n".encode("utf-8")
    upload_headers = {
        "Authorization": f"Bearer {key}",
        "Content-Type": f"multipart/form-data; boundary={BATCH_BOUNDARY}",
        "Accept": "application/json",
    }
    payload, error = step("POST", f"{batch_base}/files", upload_headers, multipart)
    if error:
        return fail(error, 1)
    uploaded = _decode_batch_json(payload or b"")
    file_id = uploaded.get("id") if isinstance(uploaded, dict) else None
    if not isinstance(file_id, str) or not file_id:
        return fail("batch_upload", 1)

    create_headers = {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    create_body = json.dumps(
        {"input_files": [file_id], "endpoint": BATCH_ENDPOINT, "model": model},
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    payload, error = step("POST", f"{batch_base}/batch/jobs", create_headers, create_body)
    if error:
        return fail(error, 1)
    job = _decode_batch_json(payload or b"")
    job_id = job.get("id") if isinstance(job, dict) else None
    if not isinstance(job_id, str) or not job_id or not isinstance(job.get("status"), str):
        return fail("batch_create", 1)

    polls = 0
    while True:
        status_name = str(job.get("status", "")).upper()
        if status_name in BATCH_TERMINAL:
            break
        if polls >= BATCH_MAX_POLLS:
            return fail("batch_timeout", 1)
        polls += 1
        get_headers = {"Authorization": f"Bearer {key}", "Accept": "application/json"}
        url = f"{batch_base}/batch/jobs/{urllib.parse.quote(job_id, safe='')}"
        payload, error = step("GET", url, get_headers, b"")
        if error:
            return fail(error, 1)
        job = _decode_batch_json(payload or b"")
        if not isinstance(job, dict) or not isinstance(job.get("status"), str):
            return fail("batch_poll", 1)
        status_name = str(job.get("status")).upper()
        if status_name in BATCH_TERMINAL:
            break
        if polls >= BATCH_MAX_POLLS:
            return fail("batch_timeout", 1)
        pause(BATCH_POLL_INTERVAL_SECONDS)

    if status_name != "SUCCESS":
        return fail("batch_failed", 1)
    output_file = job.get("output_file")
    if not isinstance(output_file, str) or not output_file:
        return fail("batch_output", 1)
    output_headers = {"Authorization": f"Bearer {key}", "Accept": "application/jsonl"}
    url = f"{batch_base}/files/{urllib.parse.quote(output_file, safe='')}/content"
    payload, error = step("GET", url, output_headers, b"")
    if error:
        return fail(error, 1)
    try:
        text = (payload or b"").decode("utf-8")
    except UnicodeDecodeError:
        return fail("batch_output", 1)
    chosen: dict[str, Any] | None = None
    for raw_line in text.split("\n"):
        if not raw_line.strip():
            continue
        try:
            item = _strict_loads(raw_line)
        except ValueError:
            continue
        if not isinstance(item, dict):
            continue
        if item.get("custom_id") == BATCH_CUSTOM_ID:
            chosen = item
            break
        if chosen is None:
            chosen = item
    if chosen is None:
        return fail("batch_output", 1)
    envelope = _batch_envelope(chosen)
    if envelope is None:
        return fail("batch_output", 1)
    reply = _parse_success(envelope, schema)
    if reply.error:
        return fail(reply.error, 1)
    cost = _cost_eur(config, model, reply.prompt_tokens, reply.completion_tokens, BATCH_COST_FACTOR)
    try:
        _write_cache(root, digest, reply.value)
    except Exception:
        pass
    log(
        "ok",
        latency_ms=elapsed_ms(),
        prompt_tokens=reply.prompt_tokens,
        completion_tokens=reply.completion_tokens,
        cost_eur=cost,
        attempts=1,
    )
    return result(reply.value, "ok", cost=cost)
