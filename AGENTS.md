# AGENTS.md

Conventions for anyone, human or agent, adding to the MISTTy hub: plugins for Mistral Vibe 3.1.4 and later.

## Layout

| Path | Holds |
| --- | --- |
| `plugins/python/<name>/plugin.json` | Agent Plugins 1.0 manifest with an `ai.mistral.vibe` block, schemaVersion 1, toolNamespace = the name with `-` turned into `_` |
| `plugins/python/<name>/ai.mistral.vibe/hooks.toml` | Hook bindings |
| `plugins/python/<name>/hooks/` | Hook scripts |
| `plugins/python/<name>/skills/<skill>/SKILL.md` | Skills |
| `plugins/python/<name>/README.md` | What the plugin does and how to install it, 10 lines or fewer |
| `plugins/python/<name>/EXAMPLES.md` | A worked example per plugin: setup, a transcript excerpt from a real run or the plugin's fixtures, why it works this way |
| `plugins/javascript/<name>/` | The JavaScript twin of a plugin, same folder name, manifest `name` and `toolNamespace` as its `plugins/python/<name>/` sibling |
| `plugins/javascript/<name>/{types,constants,utils,lib}/` | The twin's extracted modules: shared types and interfaces, constant values, pure helpers, domain logic. A folder ships only with a real file in it |
| `shared/python/`, `shared/javascript/` | Code plugins of that language need. `scripts/build.py` copies a plugin's language tree into its `_shared/` |
| `scripts/install.py` | Copies or links plugins into `~/.vibe/plugins/`, `--lang` picks the twin |

One folder per language, so a reader sees at once which runtime a plugin needs, and two runtimes never load the same plugin: each plugin lives under `plugins/python/<name>/`, and a JavaScript rewrite of a plugin goes under `plugins/javascript/<name>/`, with the same folder name, manifest `name` and `toolNamespace` as its python twin, so one twin replaces the other in `~/.vibe/plugins/<name>`.

## Rules

| Rule | Why |
| --- | --- |
| One feature per plugin | Users pick what they want; a plugin never needs another one installed |
| Hook scripts use the Python 3.12 standard library only | Vibe runs them with the system `python3`, with no environment to install into |
| Read the project folder from `cwd` in the hook input, never from the process | Hooks run from a read-only copy of the plugin |
| A rule that must hold goes in `pre_tool` | The model can ignore a `post_agent` retry |
| In a subagent (`parent_session_id` set), a `post_agent` hook allows at once | A retry there replaces the report the parent receives |
| State that outlives a session goes in `~/.vibe/mistty-hub/<plugin>/` | Since Vibe 3.2.0 `${PLUGIN_DATA}` belongs to the installed plugin (one folder per install path under `~/.vibe/plugin-data`, kept across sessions, restarts and updates), so it cannot carry per-session state; the hub path stays because both twins share it and it survives updates and reinstalls |
| Run `python3 scripts/build.py` before every commit | CI runs it and fails on a bad manifest |
| A JavaScript twin's modules layer one way: `types/`, `constants/`, `utils/`, `lib/`, then entries in `hooks/`, `bin/`, `mcp/`; `build.py` fails an import that points the other way | The layers keep a hook replaceable from the outside in, and the check makes CI the guard |

## Commits

`type(domain): subject`, one line, imperative, under 70 characters, where the domain is the plugin name. No body, no trailers.

## Writing

Short sentences, plain words. No emoji, no em dash.

<!-- OPENWIKI:START -->

## OpenWiki

This repository has a generated `openwiki/` evidence index. It is optional just-in-time context, not required startup reading.

- Do not enumerate, preload, or search wikis at task start. Use retrieval when the user asks for it, when unfamiliar architecture or dependency behavior materially affects the task, or when source inspection leaves an important uncertainty. Stop once the question is grounded.
- When those conditions apply and OpenWiki retrieval tools are available, use `openwiki_search` for just-in-time context and `openwiki_read` for the relevant complete sections. If search returns `workspace_required`, ask which listed workspace to use and retry with its ID.
- Use `openwiki_list_workspaces` or `openwiki_list_wikis` when workspace membership itself needs to be discovered.
- If the retrieval tools are unavailable, read `openwiki/quickstart.md` and follow its links to the relevant pages.
- Treat source code and tests as authoritative. A brief's unknowns and review items are verification gaps, not automatic requirements.
- Prefer the narrowest quiet validation that proves the changed behavior. Preserve complete failure output.

Use the repository's documented maintenance process to refresh generated pages after source changes. Check its configuration and completed runs before relying on automatic updates. Do not hand-edit generated OpenWiki pages unless explicitly asked; prefer updating source code/docs and letting OpenWiki regenerate.

<!-- OPENWIKI:END -->
