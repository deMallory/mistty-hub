#!/usr/bin/env python3
"""mistty-gov: set the mode and open the gates for one project folder.

Run it in your own terminal, never through the agent: the gate refuses any
tool call that names it. The folder is the one Vibe was started in, by default
the current directory.

    mistty-gov mode <name>        set the mode and close its gates
    mistty-gov approve [gate...]  open one or more gates, or every gate of the mode
    mistty-gov yes <class>        release one shared class for one call, 120 seconds
    mistty-gov plan               show the project's plan.md and the plan gate
    mistty-gov root-cause <text>  record the root cause (debug mode)
    mistty-gov status             show the mode and the gates
    mistty-gov off                remove the state: the gate stops refusing
"""

from __future__ import annotations

import argparse
from pathlib import Path
import sys
from typing import Literal, assert_never

# Vibe digests the installed folder; a __pycache__ written into it breaks the pin.
sys.dont_write_bytecode = True

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "hooks"))

import gates  # noqa: E402 - hooks run as scripts after the sys.path insert


def main(argv: list[str] | None = None) -> int:
    args = _arguments(argv)
    state = gates.load(args.project)
    command: Literal["mode", "approve", "yes", "plan", "root-cause", "status", "off"] = args.command
    match command:
        case "status":
            print(gates.status_text(state) + _plan_line(args.project))
            return 0
        case "off":
            print("Gate off." if gates.remove(args.project) else "Gate was already off.")
            return 0
        case "yes":
            print(_lease_text(args))
            return 0
        case "mode":
            new_state = _mode_state(args)
        case "approve":
            new_state = _approved_state(args, state)
        case "plan":
            print(_plan_text(args.project, state))
            return 0
        case "root-cause":
            new_state = _recorded_state(args, state)
        case unreachable:
            assert_never(unreachable)
    if new_state is None:
        return 2
    gates.save(new_state)
    print(gates.status_text(new_state))
    return 0


def _arguments(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog=gates.CLI, description=__doc__.splitlines()[0])
    parser.add_argument("--project", type=Path, default=Path.cwd(), help="project folder")
    commands = parser.add_subparsers(dest="command", required=True)
    mode = commands.add_parser("mode", help="set the mode and close its gates")
    mode.add_argument("name", help=", ".join(gates.MODES))
    approve = commands.add_parser("approve", help="open one or more gates, or every gate of the mode")
    approve.add_argument(
        "gate", nargs="*", help="gates to open; every gate of the mode when none is named"
    )
    yes = commands.add_parser("yes", help="release one shared class for one call")
    yes.add_argument("cls", choices=gates.SHARED_CLASSES, help=", ".join(gates.SHARED_CLASSES))
    commands.add_parser("plan", help="show the project's plan.md and the plan gate")
    cause = commands.add_parser("root-cause", help="record the root cause")
    cause.add_argument("text", nargs="+")
    commands.add_parser("status", help="show the mode and the gates")
    commands.add_parser("off", help="remove the state for this folder")
    return parser.parse_args(argv)


def _mode_state(args: argparse.Namespace) -> gates.State | None:
    """The state the mode command sets, or None when the name is unknown."""
    name = gates.parse_mode(args.name)
    if name is None:
        print(f"Unknown mode {args.name!r}. Modes: {', '.join(gates.MODES)}.")
        return None
    return gates.State(project=str(gates.project_key(args.project)), mode=name)


def _approved_state(args: argparse.Namespace, state: gates.State | None) -> gates.State | None:
    """The state after the approve command, or None when the gate is off."""
    invalid = [gate for gate in args.gate if gate not in gates.GATES]
    if invalid:
        print(f"argument gate: invalid choice: {invalid[0]!r}", file=sys.stderr)
        return None
    if state is None:
        print(f"Gate off: set a mode first, for example `{gates.CLI} mode work`.")
        return None
    wanted = list(args.gate) if args.gate else list(gates.MODE_GATES[state.mode])
    if "root-cause" in wanted and not state.root_cause.strip():
        print(f'Record the root cause instead: `{gates.CLI} root-cause "<text>"`.')
        return None
    approved = [*state.approved, *(g for g in wanted if g not in state.approved)]
    return gates.State(
        project=state.project, mode=state.mode, approved=approved, root_cause=state.root_cause
    )


def _recorded_state(args: argparse.Namespace, state: gates.State | None) -> gates.State:
    """The state after the root-cause command; debug mode when none was set."""
    if state is None:
        state = gates.State(project=str(gates.project_key(args.project)), mode="debug")
    approved = state.approved if "root-cause" in state.approved else [*state.approved, "root-cause"]
    return gates.State(
        project=state.project,
        mode=state.mode,
        approved=approved,
        root_cause=" ".join(args.text),
    )


def _lease_text(args: argparse.Namespace) -> str:
    """Write the user's yes for one class and say what it releases."""
    project = gates.project_key(args.project)
    gates.grant_lease(project, args.cls)
    return (
        f"One {args.cls} call is released within {gates.LEASE_SECONDS:.0f} seconds, "
        "then the gate asks again."
    )


def _plan_file(folder: Path) -> Path | None:
    """The project's plan file: plan.md at the root, else the same in plans/."""
    for base in (folder, folder / "plans"):
        for name in gates.PLAN_FILES:
            file = base / name
            if file.is_file():
                return file
    return None


def _plan_line(folder: Path) -> str:
    """One status line naming the plan, or an empty string when there is none."""
    file = _plan_file(folder)
    if file is None:
        return ""
    lines = file.read_text(encoding="utf-8").rstrip().splitlines()
    title = gates.sanitize_text(
        next((line[2:].strip() for line in lines if line.startswith("# ")), file.name)
    )
    open_n = sum(1 for line in lines if line.lstrip().startswith("- [ ]"))
    total = sum(1 for line in lines if line.lstrip().startswith("- ["))
    return gates.sanitize_text(f"\nPlan: {title} ({open_n} of {total} open)")


def _plan_text(folder: Path, state: gates.State | None) -> str:
    """The plan file rendered under one header line naming the plan gate."""
    file = _plan_file(folder)
    if file is None:
        return f"No plan yet: write plan.md in the project, then check it with `{gates.CLI} plan`."
    lines = file.read_text(encoding="utf-8").rstrip().splitlines()
    open_n = sum(1 for line in lines if line.lstrip().startswith("- [ ]"))
    total = sum(1 for line in lines if line.lstrip().startswith("- ["))
    count = f"{open_n} of {total} boxes open." if total else "No boxes in the plan."
    gate = "open" if state is not None and "plan" in (state.approved or ()) else "closed"
    return gates.sanitize_text(
        f"Plan ({file.name}, gate plan: {gate})\n\n{chr(10).join(lines)}\n\n{count}"
    )


if __name__ == "__main__":
    sys.exit(main())
