"""Install hub plugins into Vibe's user plugin folder.

Usage: python3 scripts/install.py [--lang python|javascript] [--link] \
[--uninstall] [--list] [--enable names...] [--disable names...] [names...]

Each plugin has one folder per language under plugins/<lang>/<name>; --lang
picks the twin to work on, python by default. The install target does not carry
a language: A plugin lands in $VIBE_HOME/plugins/<name>
(default ~/.vibe/plugins/<name>), as a copy, or as a symlink to this clone with
--link, so one twin replaces the other. Installing runs the build first, which
vendors the language's shared tree into each plugin's _shared/ (a bare copy of a
plugin folder lacks it, so its hooks fail on import), and stops if the check
fails. --list shows which language an installed plugin came from, read from the
install itself when it can: a symlink's target names the source tree, and a
copy's hook files name their runtime by extension. Vibe binds plugin hooks when
a session starts, so a session that is already open keeps the old ones. If a
landed plugin ships an executable bin/post-install.sh, install runs it once
with the same VIBE_HOME; a failure warns and does not fail the install.
--enable and --disable write the given plugin names into enabled_plugins /
disabled_plugins in $VIBE_HOME/config.toml (default ~/.vibe/config.toml):
Vibe 3.2.0 resolves a plugin on or off at the highest config layer that lists
it, so the user layer turns one plugin on or off at will. Within one layer
disabled_plugins wins, so each flag also clears its names from the opposite
list; all other keys and comments in the file are kept. --list also shows, per
installed plugin, whether it is on or off at the user layer and which list
names it. Stdlib only.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tomllib

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build  # noqa: E402

COPY_IGNORE = shutil.ignore_patterns("__pycache__", "*.pyc", "tmp", ".DS_Store")
JS_HOOK_SUFFIXES = {".js", ".mjs", ".ts", ".tsx"}


def vibe_home() -> Path:
    # Vibe reads VIBE_HOME the same way: an override, else ~/.vibe.
    home = os.environ.get("VIBE_HOME")
    return Path(home).expanduser() if home else Path.home() / ".vibe"


def plugins_home() -> Path:
    return vibe_home() / "plugins"


def config_file() -> Path:
    return vibe_home() / "config.toml"


def hub_names(language: str) -> list[str]:
    tree = build.PLUGIN_TREES.get(language, Path(""))
    if not tree.is_dir():
        return []
    return sorted(path.name for path in tree.iterdir() if path.is_dir())


def install_language(target: Path) -> str:
    """Which language tree an installed plugin came from, if it says."""
    if target.is_symlink():
        # install.py symlinks to plugins/<lang>/<name> in this clone.
        source = Path(os.readlink(target)).as_posix()
        for language in build.PLUGIN_TREES:
            if f"/plugins/{language}/" in source:
                return language
        return "unknown"
    hooks = target / "hooks"
    if hooks.is_dir():
        # A copied install names its runtime by its hook files' extension.
        suffixes = {path.suffix for path in hooks.iterdir() if path.is_file()}
        if ".py" in suffixes:
            return "python"
        if suffixes & JS_HOOK_SUFFIXES:
            return "javascript"
    return "unknown"


def remove(target: Path) -> None:
    # A symlink goes on its own: never follow it back into the clone.
    if target.is_symlink() or target.is_file():
        target.unlink()
    elif target.is_dir():
        shutil.rmtree(target)


def state(target: Path) -> str:
    if target.is_symlink():
        return f"linked -> {os.readlink(target)}"
    if target.is_dir():
        return "copied"
    return "not installed"


def plugin_lists(config: Path) -> tuple[list[str], list[str]]:
    """The user config's enabled_plugins and disabled_plugins, empty when unset."""
    if not config.is_file():
        return [], []
    try:
        parsed = tomllib.loads(config.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError):
        return [], []
    return _as_strings(parsed.get("enabled_plugins")), _as_strings(parsed.get("disabled_plugins"))


def _as_strings(value: object) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        return []
    return list(value)


def update_plugin_lists(config: Path, enable: list[str], disable: list[str]) -> int:
    """Write the flags' names into the user config's plugin lists.

    Reads the file with tomllib, then rewrites only the two top-level array
    assignments in the text, so every other key and comment survives. Within
    one layer disabled_plugins wins, so each flag clears its names from the
    opposite list. Refuses to touch a config that does not parse.
    """
    try:
        text = config.read_text(encoding="utf-8") if config.is_file() else ""
    except OSError as error:
        print(f"{config}: cannot read: {error.strerror or error}", file=sys.stderr)
        return 1
    try:
        parsed = tomllib.loads(text) if text else {}
    except tomllib.TOMLDecodeError as error:
        print(f"{config}: does not parse, not touched: {error}")
        return 1
    for key in ("enabled_plugins", "disabled_plugins"):
        value = parsed.get(key)
        if value is not None and not (
            isinstance(value, list) and all(isinstance(item, str) for item in value)
        ):
            print(f"{config}: {key} must be an array of strings, not touched")
            return 1
    enabled, disabled = plugin_lists(config)
    enabled = [n for n in enabled if n not in disable]
    enabled += [n for n in enable if n not in enabled]
    disabled = [n for n in disabled if n not in enable]
    disabled += [n for n in disable if n not in disabled]
    new_text = _replace_key(text, "enabled_plugins", enabled)
    new_text = _replace_key(new_text, "disabled_plugins", disabled)
    try:
        config.parent.mkdir(parents=True, exist_ok=True)
        config.write_text(new_text, encoding="utf-8")
    except OSError as error:
        # A read-only or unwritable config stays untouched; say so and fail.
        print(f"{config}: cannot write: {error.strerror or error}", file=sys.stderr)
        return 1
    for name in enable:
        print(f"{name}: on at the user layer (enabled_plugins in {config})")
    for name in disable:
        print(f"{name}: off at the user layer (disabled_plugins in {config})")
    return 0


def _replace_key(text: str, key: str, names: list[str]) -> str:
    """Swap one top-level array assignment for the new list, keeping the rest.

    Top-level keys sit before the first table header, so the scan stops there;
    a key the scan does not find is inserted at that point, or appended.
    """
    assignment = _format_list(key, names)
    lines = text.splitlines(keepends=True)
    out: list[str] = []
    replaced = False
    index = 0
    while index < len(lines):
        line = lines[index]
        if line.startswith("["):
            break
        if not replaced and re.match(rf"^\s*{re.escape(key)}\s*=", line):
            index = _skip_array(lines, index)
            out.append(assignment)
            replaced = True
            continue
        out.append(line)
        index += 1
    if not replaced:
        out.append(assignment)
    out.extend(lines[index:])
    return "".join(out)


def _skip_array(lines: list[str], start: int) -> int:
    """The line after the array assignment that begins on lines[start]."""
    depth = 0
    seen_open = False
    in_string = ""
    escaped = False
    index = start
    while index < len(lines):
        line = lines[index]
        index += 1
        for char in line:
            if in_string:
                if escaped:
                    escaped = False
                elif char == "\\" and in_string == '"':
                    escaped = True
                elif char == in_string:
                    in_string = ""
            elif char in "\"'":
                in_string = char
            elif char == "[":
                depth += 1
                seen_open = True
            elif char == "]":
                depth -= 1
        if seen_open and depth <= 0:
            break
    return index


def _format_list(key: str, names: list[str]) -> str:
    if not names:
        return f"{key} = []\n"
    items = "".join(f"    {json.dumps(name)},\n" for name in names)
    return f"{key} = [\n{items}]\n"


def run_post_install(name: str, target: Path) -> None:
    """Run the plugin's bin/post-install.sh once, if it ships an executable one.

    The script runs with the same VIBE_HOME this install used. A failure warns
    and does not fail the install: the plugin still lands, it just starts cold.
    """
    script = target / "bin" / "post-install.sh"
    if not (script.is_file() and os.access(script, os.X_OK)):
        return
    result = subprocess.run(
        [str(script)], cwd=target, env=dict(os.environ), capture_output=True, text=True
    )
    if result.returncode == 0:
        print(f"{name}: post-install ran ok")
        return
    detail = (result.stderr or result.stdout).strip().splitlines()
    reason = detail[-1] if detail else f"exit {result.returncode}"
    print(f"{name}: post-install failed, install continues: {reason}")


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    known = hub_names(args.lang)
    requested = [*args.names, *args.enable, *args.disable]
    unknown = [name for name in requested if name not in known]
    if unknown:
        for name in unknown:
            print(f"{name}: no such plugin under plugins/{args.lang}/")
        return 1
    home = plugins_home()
    config = config_file()
    acted = False
    if args.enable or args.disable:
        if update_plugin_lists(config, args.enable, args.disable) != 0:
            return 1
        acted = True
    if args.list:
        list_installs(args.names or known, home, config)
        acted = True
    if args.uninstall:
        uninstall(args.names or known, home)
        acted = True
    wants_install = bool(args.names) and not args.list and not args.uninstall
    if wants_install or not acted:
        return install(args.names or known, home, language=args.lang, link=args.link)
    return 0


def parse_args(argv: list[str]) -> argparse.Namespace:
    summary = __doc__.splitlines()[0] if __doc__ else "install plugins"
    parser = argparse.ArgumentParser(description=summary)
    parser.add_argument(
        "--lang",
        choices=tuple(build.PLUGIN_TREES),
        default="python",
        help="which language's twin under plugins/<lang>/ to work on",
    )
    parser.add_argument("--link", action="store_true", help="symlink instead of copy")
    parser.add_argument("--uninstall", action="store_true", help="remove the plugins")
    parser.add_argument("--list", action="store_true", help="show what is installed")
    parser.add_argument(
        "--enable",
        action="extend",
        nargs="+",
        default=[],
        metavar="name",
        help="turn plugins on in the user config's enabled_plugins",
    )
    parser.add_argument(
        "--disable",
        action="extend",
        nargs="+",
        default=[],
        metavar="name",
        help="turn plugins off in the user config's disabled_plugins",
    )
    parser.add_argument("names", nargs="*")
    return parser.parse_args(argv)


def list_installs(names: list[str], home: Path, config: Path) -> int:
    enabled, disabled = plugin_lists(config)
    for name in names:
        target = home / name
        shape = state(target)
        language = install_language(target) if shape != "not installed" else "-"
        if name in disabled:
            power = "off (disabled_plugins)"
        elif name in enabled:
            power = "on (enabled_plugins)"
        else:
            power = "on (not listed)"
        print(f"{name}: {language}, {shape}, {power}")
    return 0


def uninstall(names: list[str], home: Path) -> int:
    for name in names:
        target = home / name
        if target.exists() or target.is_symlink():
            remove(target)
            print(f"{name}: removed from {target}")
        else:
            print(f"{name}: not installed")
    print("Start a new vibe session: an open one keeps its hooks.")
    return 0


def install(names: list[str], home: Path, *, language: str, link: bool) -> int:
    if build.main(names, preferred_language=language) != 0:
        print("install: the build check failed, nothing installed")
        return 1
    home.mkdir(parents=True, exist_ok=True)
    for name in names:
        source: Path = build.PLUGIN_TREES[language] / name
        target = home / name
        if target.exists() or target.is_symlink():
            remove(target)
        if link:
            target.symlink_to(source, target_is_directory=True)
        else:
            shutil.copytree(source, target, ignore=COPY_IGNORE)
        print(f"{name}: {install_language(target)}, {state(target)} at {target}")
        run_post_install(name, target)
    print("Start a new vibe session: hooks bind when a session starts.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
