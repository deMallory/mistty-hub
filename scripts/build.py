"""Vendor shared/ into every plugin with hooks and check every plugin manifest.

Usage: python3 scripts/build.py [names...]

Plugins live one folder per language, plugins/python/<name> and
plugins/javascript/<name>, and the shared library sits at shared/<language>/.
Vibe has no shared library slot between plugins, so each plugin gets its own
copy of its language's shared tree under _shared/. Then every plugin is checked
against the parts of the Agent Plugins 1.0 contract Vibe 3.1.4 enforces at
load time, so a broken plugin fails here instead of showing up as a diagnostic
in a live session. A javascript plugin ships its .ts only: Node 24.1.0 and
later strip the types at run time, so there is no emit step and no .js.
A plugin under plugins/javascript/ must have a twin folder of
the same name under plugins/python/, with the same manifest name and
toolNamespace, so one language twin can always replace the other. A name given
on the command line is looked up under python first, then javascript, so a name
that exists in both trees resolves to its python twin, and the twin is checked
too, so the named path and the full run execute the same checks. Prints one line per
problem and exits 1 if there is any. Stdlib only.
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import shlex
import shutil
import sys
import tomllib
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
PLUGIN_TREES = {"python": ROOT / "plugins" / "python", "javascript": ROOT / "plugins" / "javascript"}
SHARED_TREES = {"python": ROOT / "shared" / "python", "javascript": ROOT / "shared" / "javascript"}

SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
VIBE_EXTENSION = "ai.mistral.vibe"
# Vibe's own name rule, plus its refusal of repeated separators.
NAME = re.compile(r"^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$")
SEMVER = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$"
)
HOOK_KEYS = {"name", "type", "command", "match", "timeout", "strict", "description"}
HOOK_TYPES = {
    "post_agent",
    "pre_tool",
    "post_tool",
    "pre_agent",
    "notification",
    "session_start",
    "session_end",
    "pre_llm",
    "post_llm",
}
# A hook command reaches its own files through the plugin root variable.
ROOT_REFERENCE = re.compile(r"^\$\{?PLUGIN_ROOT\}?/(.+)$")
# A javascript twin's modules layer one way, and every import points down it:
# types, then constants, then utils, then lib, then the entries. Tests sit
# above everything and _shared below everything; neither is checked here.
LAYER_ORDER = {"types": 0, "constants": 1, "utils": 2, "lib": 3, "hooks": 4, "bin": 4, "mcp": 4}
TS_IMPORT = re.compile(r"from\s+'(\.[^']*)'")


def label(plugin: Path, language: str) -> str:
    """The plugin's name in problem lines; the twin rule keeps names unique."""
    if language == "python":
        return plugin.name
    return f"{plugin.name} ({language})"


def plugin_dirs(
    names: list[str], preferred_language: str | None = None
) -> tuple[list[tuple[str, Path]], list[str]]:
    """The selected plugins as (language, folder) pairs, python tree first.

    preferred_language, when given, wins the lookup for a name that exists in
    both trees; without it python wins.
    """
    problems: list[str] = []
    if not names:
        found: list[tuple[str, Path]] = []
        for language, tree in PLUGIN_TREES.items():
            if tree.is_dir():
                found.extend(
                    (language, path) for path in sorted(tree.iterdir()) if path.is_dir()
                )
        return found, problems
    dirs: list[tuple[str, Path]] = []
    for name in names:
        for language, tree in _search_order(preferred_language):
            path = tree / name
            if path.is_dir():
                dirs.append((language, path))
                break
        else:
            problems.append(f"{name}: no such plugin under plugins/")
    return dirs, problems


def _search_order(preferred_language: str | None) -> list[tuple[str, Path]]:
    """The trees to search for a name, the preferred one first."""
    languages = list(PLUGIN_TREES)
    if preferred_language in languages:
        languages.remove(preferred_language)
        languages.insert(0, preferred_language)
    return [(language, PLUGIN_TREES[language]) for language in languages]


def with_twins(plugins: list[tuple[str, Path]]) -> list[tuple[str, Path]]:
    """A named plugin also pulls in its twin folder from the other language tree.

    Both paths then run the same checks: a name that exists in both trees
    checks the python twin and the javascript twin.
    """
    out = list(plugins)
    for language, plugin in plugins:
        other = "javascript" if language == "python" else "python"
        twin = PLUGIN_TREES[other] / plugin.name
        if twin.is_dir() and (other, twin) not in out:
            out.append((other, twin))
    return out


def vendor_shared(plugin: Path, language: str) -> None:
    shared = SHARED_TREES[language]
    files = [p for p in shared.rglob("*") if p.is_file() and p.name != ".gitkeep"]
    target = plugin / "_shared"
    if target.exists():
        shutil.rmtree(target)
    # Only hook scripts import the shared tree; a plugin without hooks ships no copy.
    if not files or not (plugin / "hooks").is_dir():
        return
    shutil.copytree(
        shared, target, ignore=shutil.ignore_patterns(".gitkeep", "__pycache__")
    )


def read_manifest(plugin: Path) -> dict[str, Any] | None:
    """The plugin manifest, or None when it is missing or does not parse."""
    path = plugin / "plugin.json"
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return raw if isinstance(raw, dict) else None


def check_manifest(plugin: Path, language: str) -> list[str]:
    where = label(plugin, language)
    path = plugin / "plugin.json"
    if not path.is_file():
        return [f"{where}: plugin.json is missing"]
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        return [f"{where}: plugin.json does not parse: {error}"]
    if not isinstance(raw, dict):
        return [f"{where}: plugin.json is not an object"]
    return manifest_problems(raw, where)


def manifest_problems(manifest: dict[str, Any], where: str) -> list[str]:
    """plugin.json's problems; the manifest may be anything JSON can decode to."""
    folder = where.split(" ")[0]
    problems: list[str] = []
    if manifest.get("$schema") != SCHEMA:
        problems.append(f"{where}: $schema must be {SCHEMA}")
    name = manifest.get("name")
    if not isinstance(name, str) or name != folder:
        problems.append(f"{where}: name {name!r} must equal the folder name")
    elif not NAME.match(name) or "--" in name or ".." in name or len(name) > 64:
        problems.append(f"{where}: name {name!r} breaks Vibe's plugin name rule")
    version = manifest.get("version")
    if not isinstance(version, str) or not SEMVER.match(version):
        problems.append(f"{where}: version {version!r} is not semver")
    return [*problems, *_extension_problems(manifest, where)]


def tool_namespace(manifest: dict[str, Any]) -> object:
    """The declared tool namespace, whatever shape the extension block has."""
    extension = manifest.get("extensions")
    if not isinstance(extension, dict):
        return None
    vibe_block = extension.get(VIBE_EXTENSION)
    if not isinstance(vibe_block, dict):
        return None
    return vibe_block.get("toolNamespace")


def _extension_problems(manifest: dict[str, Any], where: str) -> list[str]:
    """The ai.mistral.vibe extension block's problems."""
    extensions: dict[str, Any] | None = manifest.get("extensions")
    if not isinstance(extensions, dict):
        return [f"{where}: extensions.{VIBE_EXTENSION} is missing"]
    extension: dict[str, Any] | None = extensions.get(VIBE_EXTENSION)
    if not isinstance(extension, dict):
        return [f"{where}: extensions.{VIBE_EXTENSION} is missing"]
    problems: list[str] = []
    if extension.get("schemaVersion") != 1:
        problems.append(f"{where}: {VIBE_EXTENSION}.schemaVersion must be 1")
    name = where.split(" ")[0]
    namespace = name.replace("-", "_")
    if extension.get("toolNamespace") != namespace:
        problems.append(f"{where}: {VIBE_EXTENSION}.toolNamespace must be {namespace!r}")
    return [*problems, *_opens_problems(extension.get("opens", []), where)]


def _opens_problems(opens: object, where: str) -> list[str]:
    """Shape problems in `opens`. One bad opener makes Vibe drop the whole
    extension block, toolNamespace included, and only warn about it."""
    if not isinstance(opens, list):
        return [f"{where}: {VIBE_EXTENSION}.opens must be a list"]
    problems: list[str] = []
    for index, opener in enumerate(opens):
        at = f"{where}: {VIBE_EXTENSION}.opens[{index}]"
        if not isinstance(opener, dict):
            problems.append(f"{at} must be an object with match and a view or an entrypoint")
            continue
        match = opener.get("match")
        if not isinstance(match, list) or not match or not all(isinstance(glob, str) for glob in match):
            problems.append(f"{at}.match must be a non-empty list of globs")
        if ("view" in opener) == ("entrypoint" in opener):
            problems.append(f"{at} needs exactly one of view and entrypoint")
    return problems


def twin_problems(plugin: Path) -> list[str]:
    """A plugin under plugins/javascript/ is the twin of the python folder."""
    where = label(plugin, "javascript")
    twin = PLUGIN_TREES["python"] / plugin.name
    if not twin.is_dir():
        return [
            f"{where}: a plugin under plugins/javascript/ needs a folder of the same "
            "name under plugins/python/"
        ]
    python_manifest = read_manifest(twin)
    javascript_manifest = read_manifest(plugin)
    if javascript_manifest is None or python_manifest is None:
        # The manifest check has already named the unreadable side.
        return []
    problems: list[str] = []
    if python_manifest.get("name") != javascript_manifest.get("name"):
        problems.append(
            f"{where}: manifest name {javascript_manifest.get('name')!r} must equal "
            f"its python twin's {python_manifest.get('name')!r}"
        )
    if tool_namespace(javascript_manifest) != tool_namespace(python_manifest):
        problems.append(
            f"{where}: toolNamespace {tool_namespace(javascript_manifest)!r} must "
            f"equal its python twin's {tool_namespace(python_manifest)!r}"
        )
    return problems


def check_hooks(plugin: Path, language: str) -> list[str]:
    where = label(plugin, language)
    path = plugin / VIBE_EXTENSION / "hooks.toml"
    if not path.is_file():
        return []
    try:
        parsed: dict[str, Any] = tomllib.loads(path.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError) as error:
        return [f"{where}: hooks.toml does not parse: {error}"]

    problems: list[str] = []
    extra = set(parsed) - {"hooks"}
    if extra:
        problems.append(f"{where}: hooks.toml has unknown top-level keys {sorted(extra)}")
    hooks: list[dict[str, object]] | None = parsed.get("hooks", [])
    if not isinstance(hooks, list):
        return [*problems, f"{where}: hooks.toml 'hooks' must be an array of tables"]
    seen: set[str] = set()
    for index, raw_hook in enumerate(hooks):
        if not is_table(raw_hook):
            problems.append(f"{where}: hooks[{index}] is not a table")
            continue
        problems.extend(_hook_problems(plugin, raw_hook, where, index, seen))
    return problems


def is_table(value: object) -> bool:
    """Whether a raw hooks.toml entry is a table, not a scalar or array."""
    return isinstance(value, dict)


def _hook_problems(
    plugin: Path, hook: dict[str, object], where: str, index: int, seen: set[str]
) -> list[str]:
    """One hook table's problems, every field checked before use."""
    place = f"{where}: hook {hook.get('name', index)!r}"
    problems: list[str] = []
    unknown = set(hook) - HOOK_KEYS
    if unknown:
        problems.append(f"{place} has unknown keys {sorted(unknown)}")
    problems.extend(f"{place} needs a string {key}" for key in _missing_hook_keys(hook))
    hook_name = hook.get("name")
    if isinstance(hook_name, str):
        if hook_name in seen:
            problems.append(f"{place} repeats a hook name")
        seen.add(hook_name)
    if isinstance(hook.get("type"), str) and hook["type"] not in HOOK_TYPES:
        problems.append(f"{place} has unknown type {hook['type']!r}")
    command = hook.get("command")
    if isinstance(command, str):
        problems.extend(check_command_files(plugin, place, command))
    return problems


def _missing_hook_keys(hook: dict[str, object]) -> list[str]:
    """The required keys that are not a non-empty string."""
    keys = ("name", "type", "command")
    return [key for key in keys if not isinstance(hook.get(key), str) or not hook[key]]


def check_command_files(plugin: Path, where: str, command: str) -> list[str]:
    try:
        words = shlex.split(command)
    except ValueError as error:
        return [f"{where}: command does not parse as shell words: {error}"]
    problems: list[str] = []
    for word in words:
        reference = ROOT_REFERENCE.match(word)
        if reference is None:
            continue
        relative = reference.group(1)
        if not (plugin / relative).is_file():
            problems.append(f"{where}: command file {relative} does not exist")
    return problems


def check_layering(plugin: Path) -> list[str]:
    """A javascript twin's imports must point down the module layers.

    types feeds constants feeds utils feeds lib feeds the entries, and an
    entry is imported by nothing but tests, so a hook stays replaceable from
    the outside in. Cross-plugin imports break one-feature-per-plugin and
    fail the same way.
    """
    where = label(plugin, "javascript")
    problems: list[str] = []
    for path in sorted(plugin.rglob("*.ts")):
        parts = path.relative_to(plugin).parts
        if "_shared" in parts or "tests" in parts:
            continue
        source = parts[0] if len(parts) > 1 else ""
        if source not in LAYER_ORDER:
            continue
        for target in TS_IMPORT.findall(path.read_text(encoding="utf-8")):
            resolved = (path.parent / target).resolve()
            try:
                target_parts = resolved.relative_to(plugin).parts
            except ValueError:
                problems.append(
                    f"{where}: {path.relative_to(plugin)} imports outside the plugin: {target}"
                )
                continue
            if "_shared" in target_parts or not target_parts:
                continue
            target_folder = target_parts[0]
            if target_folder not in LAYER_ORDER:
                continue
            if LAYER_ORDER[source] < LAYER_ORDER[target_folder]:
                problems.append(
                    f"{where}: {path.relative_to(plugin)} reaches up the layers: "
                    f"{source}/ imports {target_folder}/ ({target})"
                )
    return problems


def main(argv: list[str], preferred_language: str | None = None) -> int:
    plugins, problems = plugin_dirs(argv, preferred_language)
    plugins = with_twins(plugins)
    for language, plugin in plugins:
        vendor_shared(plugin, language)
        problems.extend(check_manifest(plugin, language))
        problems.extend(check_hooks(plugin, language))
        if language == "javascript":
            problems.extend(check_layering(plugin))
    for language, plugin in plugins:
        if language == "javascript":
            problems.extend(twin_problems(plugin))
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"build: {len(plugins)} plugin(s) checked, no problems")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
