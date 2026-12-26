"""Modes, gates and their state, shared by the hooks and the mistty-gov CLI.

State is one JSON file per project under $VIBE_HOME/mistty-hub/gates/ (default
~/.vibe/mistty-hub/gates/), keyed by the session's folder (the hook's `cwd`). No
file means the gate is off, so installing the plugin never locks a repo. Only
mistty-gov writes the file: approval never comes from prompt text, which any
plugin can rewrite.

Calls that run mistty-gov or write under the state folder are refused even with
the gate off, so the model cannot approve itself.
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from enum import StrEnum
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import sys
import tempfile
import time
from typing import ClassVar, assert_never

_HERE = Path(__file__).resolve().parent
# Installed, shared code is vendored into _shared/; in the hub it sits in shared/python/.
for _candidate in (_HERE.parent / "_shared", _HERE.parents[3] / "shared" / "python"):
    if (_candidate / "edit_detect.py").is_file():
        sys.path.insert(0, str(_candidate))
        break

from edit_detect import (  # noqa: E402 - hooks run as scripts after the sys.path insert
    SHARED_CLASSES,
    ToolCall,
    all_under,
    commit_marker_refusal,
    is_mutation,
    is_test_path,
    shared_classes,
    shell_words,
    split_shell,
    touches_secret,
)

CLI = "mistty-gov"
_GUARDED_WORDS = (CLI, "mistty-hub/gates")
_ASK_USER = "The user runs it in their own terminal: ask them, then retry. Never run it yourself."
# One yes releases one call of one class, and dies after this many seconds.
LEASE_SECONDS = 120.0
# Lease lock timing, matched to the Node twin's constants.
LEASE_LOCK_WAIT_SECONDS = 5.0
LEASE_LOCK_STALE_SECONDS = 10.0
LEASE_LOCK_POLL_SECONDS = 0.005
# What each shared class reaches: named in the refusal so the user knows what one
# yes releases. The order matches SHARED_CLASSES.
_SHARED_WORDINGS = {
    "push": "a push that forces, deletes or targets a protected branch",
    "amend": "an amend of a commit another session may hold",
    "merge": "a merge of a pull or merge request",
    "stash": "a change to the shared stash stack",
    "worktree": "a change to a worktree another session may be running in",
    "checkout": "a checkout or restore over another session's files",
    "reset": "a hard reset or a forced clean",
}
assert tuple(_SHARED_WORDINGS) == SHARED_CLASSES, "every shared class needs its wording"


class Mode(StrEnum):
    """The closed set of gate modes, one variant dataclass each below."""

    WORK = "work"
    DEBUG = "debug"
    INVESTIGATE = "investigate"
    REVIEW = "review"
    CONVERSATION = "conversation"
    PATCH = "patch"
    DEV = "dev"


MODES = tuple(Mode)
# The mode a session starts in when the folder has no state file at all.
DEFAULT_MODE = Mode.WORK
ALIASES = {"god": "dev"}
GATES = ("plan", "tests", "root-cause", "write")
MODE_GATES: dict[Mode, tuple[str, ...]] = {
    Mode.WORK: ("plan", "tests"),
    Mode.DEBUG: ("root-cause",),
    Mode.INVESTIGATE: ("write",),
    Mode.REVIEW: (),
    Mode.CONVERSATION: (),
    Mode.PATCH: (),
    Mode.DEV: (),
}
# Where a gated mode may write before its gate opens: the plan itself.
PLAN_FILES = ("plan.md", "PLAN.md")
PLAN_DIRS = ("plans",)


@dataclass(frozen=True)
class Off:
    """The gate is off: no mode is set for this folder."""


@dataclass(frozen=True)
class Work:
    """Work mode waits on the plan gate, then the tests gate."""

    mode: ClassVar[Mode] = Mode.WORK
    approved: tuple[str, ...] = ()


@dataclass(frozen=True)
class Debug:
    """Debug mode waits on the root-cause gate, plan writes aside."""

    mode: ClassVar[Mode] = Mode.DEBUG
    approved: tuple[str, ...] = ()
    root_cause: str = ""


@dataclass(frozen=True)
class Investigate:
    """Investigate mode waits on the write gate."""

    mode: ClassVar[Mode] = Mode.INVESTIGATE
    approved: tuple[str, ...] = ()


@dataclass(frozen=True)
class Review:
    """Review mode refuses every edit."""

    mode: ClassVar[Mode] = Mode.REVIEW


@dataclass(frozen=True)
class Conversation:
    """Conversation mode refuses every edit."""

    mode: ClassVar[Mode] = Mode.CONVERSATION


@dataclass(frozen=True)
class Patch:
    """Patch mode refuses only secrets and staged conflict markers."""

    mode: ClassVar[Mode] = Mode.PATCH


@dataclass(frozen=True)
class Dev:
    """Dev mode refuses nothing."""

    mode: ClassVar[Mode] = Mode.DEV


On = Work | Debug | Investigate | Review | Conversation | Patch | Dev


class Reason(StrEnum):
    """Why a call is refused; refusal_text holds one named wording per member."""

    GUARDED = "guarded"
    SECRET = "secret"
    MARKER = "marker"
    NO_EDIT = "no edit"
    NEEDS_ROOT_CAUSE = "root cause"
    NEEDS_WRITE_GATE = "write gate"
    NEEDS_PLAN = "plan"
    NEEDS_TESTS = "tests"
    SHARED = "shared"


@dataclass(frozen=True)
class Refusal:
    """The refusal as a value, rendered by refusal_text.

    mode is the mode a wording names, when it names one. text carries the
    pre formatted marker refusal, for Reason.MARKER. shared carries the class
    name, for Reason.SHARED.
    """

    reason: Reason
    mode: str = ""
    text: str = ""
    shared: str = ""


class State:
    """One project's gate state: one frozen variant per mode, no sentinel slots.

    The constructor takes the encoded form the state file has always used
    (mode, approved, root_cause) and decodes it to the single variant that
    mode has; save encodes the variant back to the same shape. A mode the
    closed set does not know fails closed to review, as load does.
    """

    __slots__ = ("project", "gate")

    def __init__(
        self,
        project: str,
        mode: str | Mode = "work",
        approved: Sequence[str] = (),
        root_cause: str = "",
    ) -> None:
        self.project = project
        self.gate = decode_gate(parse_mode(mode) or Mode.REVIEW, approved, root_cause)

    @property
    def mode(self) -> Mode:
        """The encoded mode: the name of the variant the state holds."""
        return self.gate.mode

    @property
    def approved(self) -> tuple[str, ...]:
        """The gates the user has opened, in the order the file stores them."""
        match self.gate:
            case Work(approved=approved) | Debug(approved=approved) | Investigate(approved=approved):
                return approved
            case Review() | Conversation() | Patch() | Dev():
                return ()
            case unreachable:
                assert_never(unreachable)

    @property
    def root_cause(self) -> str:
        """The recorded root cause, in debug mode; empty in every other mode."""
        match self.gate:
            case Debug(root_cause=root_cause):
                return root_cause
            case Work() | Investigate() | Review() | Conversation() | Patch() | Dev():
                return ""
            case unreachable:
                assert_never(unreachable)


def parse_mode(name: str) -> Mode | None:
    key = ALIASES.get(name.strip().lower(), name.strip().lower())
    return Mode(key) if key in MODES else None


def decode_gate(
    mode: Mode, approved: Sequence[str], root_cause: str
) -> On:
    """Decode the encoded form to the one variant the mode has."""
    match mode:
        case Mode.WORK:
            gate: On = Work(approved=tuple(approved))
        case Mode.DEBUG:
            gate = Debug(approved=tuple(approved), root_cause=root_cause)
        case Mode.INVESTIGATE:
            gate = Investigate(approved=tuple(approved))
        case Mode.REVIEW:
            gate = Review()
        case Mode.CONVERSATION:
            gate = Conversation()
        case Mode.PATCH:
            gate = Patch()
        case Mode.DEV:
            gate = Dev()
        case unreachable:
            assert_never(unreachable)
    return gate


def state_dir() -> Path:
    home = os.environ.get("VIBE_HOME")
    base = Path(home).expanduser() if home else Path.home() / ".vibe"
    return base / "mistty-hub" / "gates"


def project_key(folder: Path) -> Path:
    return Path(os.path.realpath(folder))


def state_path(project: Path) -> Path:
    digest = hashlib.sha256(str(project).encode()).hexdigest()[:16]
    return state_dir() / f"{digest}.json"


def load(folder: Path) -> State | None:
    """The project's state, or None when the gate is off.

    Off means no state file or the explicit off marker; the marker never
    loads as a damaged state.
    """
    project = project_key(folder)
    try:
        raw = json.loads(state_path(project).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as error:
        # A damaged file fails closed, in the strictest mode, until mistty-gov rewrites it.
        print(f"unreadable gate state, failing closed: {error}", file=sys.stderr)
        raw = None
    if not isinstance(raw, dict):
        # A damaged file fails closed, in the strictest mode, until mistty-gov rewrites it.
        return State(project=str(project), mode="review")
    if raw.get("off") is True:
        # The explicit off marker reads as off, exactly like no file.
        return None
    approved = raw.get("approved")
    cause = raw.get("root_cause")
    return State(
        project=str(project),
        mode=parse_mode(str(raw.get("mode", ""))) or Mode.REVIEW,
        approved=[g for g in approved if g in GATES] if isinstance(approved, list) else [],
        root_cause=cause if isinstance(cause, str) else "",
    )


def save(state: State) -> Path:
    path = state_path(Path(state.project))
    path.parent.mkdir(parents=True, exist_ok=True)
    # Write then rename, so a hook never reads half a file.
    with tempfile.NamedTemporaryFile(
        "w", dir=path.parent, suffix=".tmp", delete=False, encoding="utf-8"
    ) as handle:
        json.dump(encoded_state(state), handle, indent=2)
    os.replace(handle.name, path)
    return path


def encoded_state(state: State) -> dict[str, object]:
    """The on-disk form: the same four keys and values the format has always used."""
    return {
        "project": state.project,
        "mode": str(state.mode),
        "approved": list(state.approved),
        "root_cause": state.root_cause,
    }


def remove(folder: Path) -> bool:
    """Pin the gate off: write the explicit off marker instead of deleting.

    The marker is written even when no state file existed, so a fresh folder
    stays off across sessions. Returns True when a mode was set, False when
    the gate was already off (no file or the marker).
    """
    project = project_key(folder)
    path = state_path(project)
    existed = load(folder) is not None
    path.parent.mkdir(parents=True, exist_ok=True)
    # Write then rename, so a hook never reads half a file.
    with tempfile.NamedTemporaryFile(
        "w", dir=path.parent, suffix=".tmp", delete=False, encoding="utf-8"
    ) as handle:
        json.dump({"project": str(project), "off": True}, handle, indent=2)
    os.replace(handle.name, path)
    return existed


def ensure_default(folder: Path) -> State | None:
    """Apply the default mode once, only when no state file exists at all.

    An off marker, a damaged file or any set mode is kept untouched. Returns
    the state written, or None when the folder was already configured.
    """
    project = project_key(folder)
    if state_path(project).exists():
        return None
    state = State(project=str(project), mode=DEFAULT_MODE)
    save(state)
    return state


def lease_path(project: Path) -> Path:
    """The one lease file a project has, beside its state file."""
    path = state_path(project)
    return path.with_name(path.stem + ".yes.json")


def _lease_entries(project: Path) -> list[dict[str, object]]:
    """Live lease entries from the project's lease file, old or new format."""
    try:
        raw = json.loads(lease_path(project).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    if isinstance(raw, dict) and isinstance(raw.get("leases"), list):
        items = raw["leases"]
    elif isinstance(raw, dict) and "class" in raw:
        items = [raw]
    else:
        return []
    now = time.time()
    entries: list[dict[str, object]] = []
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("class"), str):
            continue
        created = item.get("created")
        if not isinstance(created, (int, float)) or isinstance(created, bool):
            continue
        if now - created <= LEASE_SECONDS:
            entries.append({"class": item["class"], "created": created})
    return entries


def _write_lease_entries(project: Path, entries: list[dict[str, object]]) -> None:
    path = lease_path(project)
    path.parent.mkdir(parents=True, exist_ok=True)
    if len(entries) == 1:
        entry = entries[0]
        payload: dict[str, object] = {
            "project": str(project),
            "class": entry["class"],
            "created": entry["created"],
        }
    else:
        payload = {"project": str(project), "leases": entries}
    with tempfile.NamedTemporaryFile(
        "w", dir=path.parent, suffix=".tmp", delete=False, encoding="utf-8"
    ) as handle:
        json.dump(payload, handle, indent=2)
    os.replace(handle.name, path)


def _acquire_lease_lock(lock_path: Path) -> None:
    deadline = time.monotonic() + LEASE_LOCK_WAIT_SECONDS
    while True:
        try:
            fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            try:
                if time.time() - lock_path.stat().st_mtime > LEASE_LOCK_STALE_SECONDS:
                    lock_path.unlink()
            except FileNotFoundError:
                pass
            if time.monotonic() > deadline:
                raise TimeoutError(f"could not lock {lock_path}") from None
            time.sleep(LEASE_LOCK_POLL_SECONDS)
            continue
        os.close(fd)
        return


@contextmanager
def _lease_lock(project: Path) -> Iterator[None]:
    """Hold an O_EXCL lock file, the same convention the Node twin uses."""
    path = lease_path(project)
    path.parent.mkdir(parents=True, exist_ok=True)
    lock_path = path.with_name(path.name + ".lock")
    _acquire_lease_lock(lock_path)
    try:
        yield
    finally:
        try:
            lock_path.unlink()
        except FileNotFoundError:
            pass


def grant_lease(project: Path, cls: str) -> Path:
    """Write the user's yes for one class, keeping other live yeses.

    Leases share one file per project, so several yeses can stand together and
    a compound command needs one for every shared class it reaches. The lock
    makes the read-modify-write atomic; write then rename, so a hook never
    reads half a file.
    """
    with _lease_lock(project):
        entries = [entry for entry in _lease_entries(project) if entry["class"] != cls]
        entries.append({"class": cls, "created": time.time()})
        _write_lease_entries(project, entries)
    return lease_path(project)


def leased(folder: Path, cls: str) -> bool:
    """Whether a live, unused yes for this class stands at the lease path."""
    return any(entry["class"] == cls for entry in _lease_entries(project_key(folder)))


def consume_leases(folder: Path, classes: Sequence[str]) -> bool:
    """Take every named lease for one call, or none of them."""
    project = project_key(folder)
    wanted = list(dict.fromkeys(classes))
    path = lease_path(project)
    try:
        with _lease_lock(project):
            entries = _lease_entries(project)
            live_classes = {entry["class"] for entry in entries}
            if any(cls not in live_classes for cls in wanted):
                return False
            remaining = [entry for entry in entries if entry["class"] not in wanted]
            if not remaining:
                try:
                    os.replace(path, path.with_name(path.name + ".used"))
                except OSError:
                    return False
                return True
            try:
                _write_lease_entries(project, remaining)
            except OSError:
                return False
            return True
    except OSError:
        return False


def consume_lease(folder: Path, cls: str) -> bool:
    """Take the lease for one call: True for the call that consumed it."""
    return consume_leases(folder, [cls])


def gate_open(gate: On, wanted: str) -> bool:
    """Whether the named gate stands open on this state."""
    match gate:
        case Work(approved=approved) | Investigate(approved=approved):
            return wanted in approved
        case Debug(approved=approved, root_cause=root_cause):
            return wanted in approved and (wanted != "root-cause" or bool(root_cause.strip()))
        case Review() | Conversation() | Patch() | Dev():
            return False
        case unreachable:
            assert_never(unreachable)


def waiting_gate(state: State) -> str | None:
    return next((g for g in MODE_GATES[state.mode] if not gate_open(state.gate, g)), None)


def phase(state: State) -> str | None:
    gate = state.gate
    if not isinstance(gate, Work):
        return None
    if "plan" not in gate.approved:
        return "planning"
    if "tests" not in gate.approved:
        return "tests"
    return "implementation"


def blocks(state: State) -> str | None:
    match state.gate:
        case Review() | Conversation():
            description = "every edit"
        case Debug() if not gate_open(state.gate, "root-cause"):
            description = "every edit but the plan, until a root cause is recorded"
        case Investigate(approved=approved) if "write" not in approved:
            description = "every edit but the plan, until the write gate opens"
        case Work(approved=approved) if "plan" not in approved:
            description = "every edit but the plan, until the plan gate opens"
        case Work(approved=approved) if "tests" not in approved:
            description = "source edits (test files are allowed), until the tests gate opens"
        case Work() | Debug() | Investigate() | Patch() | Dev():
            return None
        case unreachable:
            assert_never(unreachable)
    return description


_ANSI_ESCAPE = re.compile(
    r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)"
    r"|[PX^_][^\x1b]*\x1b\\|[@-_])"
)


def sanitize_text(text: str) -> str:
    """Strip terminal escape sequences and control characters, keeping newlines and tabs."""
    cleaned = _ANSI_ESCAPE.sub("", text)
    return "".join(
        character
        for character in cleaned
        if character in "\n\t" or (ord(character) >= 32 and ord(character) != 127)
    )


def status_text(state: State | None) -> str:
    if state is None:
        return "Gate: off (no mode set for this folder)"
    lines = [f"Project: {state.project}", f"Mode: {state.mode}"]
    lines.extend(
        f"Gate {gate}: {'open' if gate_open(state.gate, gate) else 'closed'}"
        for gate in MODE_GATES[state.mode]
    )
    if state.root_cause:
        lines.append(f"Root cause: {state.root_cause}")
    lines.append(f"Refuses: {blocks(state) or 'nothing'}")
    return sanitize_text("\n".join(lines))


def approve_command(gate: str | None = None) -> str:
    if gate == "root-cause":
        return f'{CLI} root-cause "<text>"'
    return f"{CLI} approve" if gate is None else f"{CLI} approve {gate}"


def decide(state: State | None, call: ToolCall) -> str | None:
    """The refusal reason for a call, or None when it may run."""
    refusal = refused(state, call)
    return None if refusal is None else refusal_text(refusal)


def refused(state: State | None, call: ToolCall) -> Refusal | None:
    """Why the call is refused, as a value, or None when it may run.

    The off case is named: a state with no mode is the Off variant. A call that
    reaches past the session's own worktree is refused last, whatever the mode's
    gates say: the mode is the session's own answer, and only the user's yes
    lifts a shared class.
    """
    if _names_guarded_state(call):
        return Refusal(Reason.GUARDED)
    gate = state.gate if state is not None else Off()
    if isinstance(gate, (Off, Dev)):
        return None
    common = _common_refusal(gate, call)
    if common is not None or not is_mutation(call):
        return common
    # state is a State here: a None state decodes to the Off variant handled above.
    if isinstance(gate, (Work, Debug, Investigate)) and _all_plan_paths(call, state):
        return None
    mode = _mode_refusal(state, call)
    if mode is not None:
        return mode
    return _shared_refusal(state, call)


def _shared_refusal(state: State, call: ToolCall) -> Refusal | None:
    """The shared classes the call reaches, unless live yeses release all of them."""
    classes = shared_classes(call)
    if not classes:
        return None
    project = Path(state.project)
    missing = next((cls for cls in classes if not leased(project, cls)), None)
    if missing is not None:
        return Refusal(Reason.SHARED, shared=missing)
    if consume_leases(project, classes):
        return None
    return Refusal(Reason.SHARED, shared=classes[0])


def refusal_text(refusal: Refusal) -> str:
    """The refusal's wording, kept apart from the decision that produced it."""
    match refusal.reason:
        case Reason.MARKER:
            return refusal.text
        case Reason.GUARDED:
            wording = f"Refused: only the user changes the gates, with {CLI}. {_ASK_USER}"
        case Reason.SECRET:
            wording = f"Refused: secret files are off limits in {refusal.mode} mode."
        case Reason.NO_EDIT:
            wording = (
                f"Refused: {refusal.mode} mode allows no edit. "
                f"To leave it: `{CLI} mode work`. {_ASK_USER}"
            )
        case Reason.NEEDS_ROOT_CAUSE:
            wording = f"Refused: debug mode allows no edit until a root cause is recorded: `{approve_command('root-cause')}`. {_ASK_USER}"
        case Reason.NEEDS_WRITE_GATE:
            wording = f"Refused: investigate mode allows no edit until the user approves: `{approve_command()}`. {_ASK_USER}"
        case Reason.NEEDS_PLAN:
            wording = (
                "Refused: work mode allows no edit until the user approves the plan. "
                f"Write the plan to plan.md, then the user runs `{approve_command()}`. {_ASK_USER}"
            )
        case Reason.NEEDS_TESTS:
            wording = f"Refused: work mode allows only test files until the user approves the tests: `{approve_command('tests')}`. {_ASK_USER}"
        case Reason.SHARED:
            wording = (
                f"Refused: {_SHARED_WORDINGS[refusal.shared]} is shared with other "
                "sessions, so no session's own answer lifts it. Only the user lifts it: "
                f"`{CLI} yes {refusal.shared}` in their own terminal releases one call "
                f"within {LEASE_SECONDS:.0f} seconds. Never run it yourself."
            )
        case unreachable:
            assert_never(unreachable)
    return wording


def _mode_refusal(state: State, call: ToolCall) -> Refusal | None:
    """What the mode refuses an editing call, or None when the mode allows it."""
    match state.gate:
        case Review():
            return Refusal(Reason.NO_EDIT, mode=Mode.REVIEW)
        case Conversation():
            return Refusal(Reason.NO_EDIT, mode=Mode.CONVERSATION)
        case Work():
            return _work_refusal(state.gate, call)
        case Debug() | Investigate():
            return _waiting_refusal(state)
        case Patch() | Dev():
            return None
        case unreachable:
            assert_never(unreachable)


def _work_refusal(gate: Work, call: ToolCall) -> Refusal | None:
    """Work asks for the plan first, then for the tests; test files always pass."""
    if "plan" not in gate.approved:
        return Refusal(Reason.NEEDS_PLAN)
    if "tests" not in gate.approved and not _only_test_paths(call):
        return Refusal(Reason.NEEDS_TESTS)
    return None


def _waiting_refusal(state: State) -> Refusal | None:
    """Debug asks for a root cause; investigate asks for the write gate."""
    match state.gate:
        case Debug() if not gate_open(state.gate, "root-cause"):
            return Refusal(Reason.NEEDS_ROOT_CAUSE)
        case Investigate(approved=approved) if "write" not in approved:
            return Refusal(Reason.NEEDS_WRITE_GATE)
        case Debug() | Investigate():
            return None
        case unreachable:
            assert_never(unreachable)


def _common_refusal(gate: On, call: ToolCall) -> Refusal | None:
    """What every on mode refuses first: secrets, then staged conflict markers."""
    if touches_secret(call):
        return Refusal(Reason.SECRET, mode=gate.mode)
    marker = commit_marker_refusal(call)
    if marker is not None:
        return Refusal(Reason.MARKER, text=marker)
    return None


def banner(state: State) -> str:
    head = f"Gates (mistty-gates): mode {state.mode}"
    if (current := phase(state)) is not None:
        head += f", phase {current}"
    blocked = blocks(state)
    if blocked is None:
        return head + ". No edit is refused."
    gate = waiting_gate(state)
    hint = f" The user opens it with `{approve_command(gate)}`." if gate else ""
    return f"{head}. Refused now: {blocked}.{hint} Never run {CLI} yourself."


def _only_test_paths(call: ToolCall) -> bool:
    """Whether every path in the call is a test file path."""
    return bool(call.paths) and all(is_test_path(path) for path in call.paths)


def _all_plan_paths(call: ToolCall, state: State) -> bool:
    if not call.paths:
        return False
    project = Path(os.path.realpath(state.project))
    plan_files = {project / name for name in PLAN_FILES}
    plan_dirs = tuple(project / folder for folder in PLAN_DIRS)
    return all(
        (resolved := project_key(path)) in plan_files
        or any(resolved.is_relative_to(folder) for folder in plan_dirs)
        for path in call.paths
    )


_GUARDED_NAMES = frozenset({CLI, "approve", f"{CLI}.py", f"{CLI}.ts"})
_GUARDED_WORD = re.compile(
    r"(?<![A-Za-z0-9_.-])(?:mistty-gov(?:\.py|\.ts)?|approve)(?![A-Za-z0-9_.-])"
)
_WRAPPERS = frozenset({"env", "command", "exec", "nohup", "sudo", "time", "xargs"})
_OPTION_VALUES = frozenset({"u", "unset", "g", "group", "p", "prompt", "C", "chdir", "I", "n"})
_ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*\+?=")


def _expand_guarded_word(word: str) -> str:
    home = os.environ.get("HOME") or str(Path.home())
    vibe = os.environ.get("VIBE_HOME") or str(Path(home) / ".vibe")
    expanded = word.replace("${VIBE_HOME}", vibe).replace("$VIBE_HOME", vibe)
    expanded = expanded.replace("${HOME}", home).replace("$HOME", home)
    if expanded.startswith("~"):
        expanded = os.path.expanduser(expanded)
    return expanded


def _basename(word: str) -> str:
    return word.replace("\\", "/").rsplit("/", 1)[-1]


def _guarded_basename(name: str) -> bool:
    base = name.casefold()
    if base in _GUARDED_NAMES:
        return True
    if base.startswith(CLI):
        return True
    return base.startswith("mistty-g") and any(mark in base for mark in "*?[")


def _executable_is_guarded(tokens: list[str]) -> bool:
    rest = list(tokens)
    while rest:
        while rest and _ASSIGNMENT.match(rest[0]):
            rest = rest[1:]
        if not rest:
            return False
        name = _basename(rest[0])
        if _guarded_basename(name):
            return True
        if name.casefold() not in _WRAPPERS:
            return False
        rest = rest[1:]
        while rest and rest[0].startswith("-"):
            option = rest.pop(0).lstrip("-")
            if option in _OPTION_VALUES and rest:
                rest = rest[1:]
    return False


def _command_words(command: str) -> list[str]:
    try:
        return shell_words(command)
    except ValueError:
        return command.split()


def _command_mentions_state_path(command: str, cwd: Path) -> bool:
    words = _command_words(command)
    possible_cwds = {cwd}
    parts, _reasons = split_shell(command)
    if parts is not None:
        for part in parts:
            try:
                tokens = shlex.split(part)
            except ValueError:
                continue
            if not tokens:
                continue
            index = 0
            while index < len(tokens) and _ASSIGNMENT.match(tokens[index]):
                index += 1
            if index >= len(tokens):
                continue
            program = _basename(tokens[index]).casefold()
            if program in {"cd", "pushd", "chdir"}:
                for token in tokens[index + 1 :]:
                    if token.startswith("-"):
                        continue
                    expanded = _expand_guarded_word(token)
                    target = Path(expanded)
                    next_cwds: set[Path] = set()
                    for base in possible_cwds:
                        candidate = target if target.is_absolute() else base / target
                        next_cwds.add(Path(os.path.realpath(candidate)))
                    if next_cwds:
                        possible_cwds |= next_cwds
                    break
    for word in words:
        if "mistty-hub/gates" in word.replace("\\", "/"):
            return True
        candidates = [word, *_inner_words(command, word)]
        for candidate in candidates:
            expanded = _expand_guarded_word(candidate)
            if "/" in expanded or "\\" in expanded or expanded.startswith("."):
                if _guarded_basename(_basename(expanded)):
                    return True
            if expanded.startswith("-") or not expanded:
                continue
            path = Path(expanded)
            for base in possible_cwds:
                candidate_path = path if path.is_absolute() else base / path
                try:
                    if all_under((candidate_path,), state_dir()):
                        return True
                except OSError:
                    continue
    return False


def _inner_words(command: str, word: str) -> list[str]:
    if not any(separator in word for separator in " \t\n"):
        return []
    parts, _reasons = split_shell(command)
    if parts is None:
        return word.split()
    programs: set[str] = set()
    for part in parts:
        try:
            tokens = shlex.split(part)
        except ValueError:
            continue
        if tokens:
            programs.add(_basename(tokens[0]).casefold())
    if programs & {"sed", "sh", "bash", "zsh", "dash", "ksh", "node", "python", "python3"}:
        return word.split()
    return []


def _names_guarded_state(call: ToolCall) -> bool:
    if call.command is not None:
        command = call.command
        if any(word in command for word in _GUARDED_WORDS):
            return True
        # Fail closed on any word naming the CLI or shim, so wrappers such as
        # timeout, nice, setsid, busybox and find -exec cannot hide it.
        if _GUARDED_WORD.search(command):
            return True
        if _command_mentions_state_path(command, call.shell_cwd):
            return True
        parts, _reasons = split_shell(command)
        if parts is None:
            try:
                parts = [command]
            except ValueError:
                parts = []
        for part in parts:
            try:
                tokens = shlex.split(part)
            except ValueError:
                continue
            if _executable_is_guarded(tokens):
                return True
        try:
            words = shell_words(command)
        except ValueError:
            words = command.split()
        for word in words:
            expanded = _expand_guarded_word(word)
            if _guarded_basename(_basename(expanded)):
                return True
            if any(_guarded_basename(_basename(inner)) for inner in _inner_words(command, word)):
                return True
    return any(all_under((path,), state_dir()) for path in call.paths)
