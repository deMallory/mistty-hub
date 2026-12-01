"""Install hub plugins into Vibe's user plugin folder.

Usage: python3 scripts/install.py [--lang python|javascript] [--link] \
[--uninstall] [--list] [names...]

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
Stdlib only.
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build  # noqa: E402

COPY_IGNORE = shutil.ignore_patterns("__pycache__", "*.pyc", "tmp", ".DS_Store")
JS_HOOK_SUFFIXES = {".js", ".mjs", ".ts", ".tsx"}


def plugins_home() -> Path:
    # Vibe reads VIBE_HOME the same way: an override, else ~/.vibe.
    home = os.environ.get("VIBE_HOME")
    base = Path(home).expanduser() if home else Path.home() / ".vibe"
    return base / "plugins"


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
    unknown = [name for name in args.names if name not in known]
    if unknown:
        for name in unknown:
            print(f"{name}: no such plugin under plugins/{args.lang}/")
        return 1
    names = args.names or known
    home = plugins_home()
    if args.list:
        return list_installs(names, home)
    if args.uninstall:
        return uninstall(names, home)
    return install(names, home, language=args.lang, link=args.link)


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
    parser.add_argument("names", nargs="*")
    return parser.parse_args(argv)


def list_installs(names: list[str], home: Path) -> int:
    for name in names:
        target = home / name
        shape = state(target)
        language = install_language(target) if shape != "not installed" else "-"
        print(f"{name}: {language}, {shape}")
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
