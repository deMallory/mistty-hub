---
type: "Reference"
title: "mistty-hub"
openwiki_generated: true
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T11:40:03.843Z
sources:
  - id: openwiki-source-f52105e5d1aa2a81d4a8c947
    resource: repo://plugins/python/mistty-hub/plugin.json
  - id: openwiki-source-e48c870f8c10311a4d263b4e
    resource: repo://plugins/python/mistty-hub/skills/hub-tooling/SKILL.md
  - id: openwiki-source-b68c0249068a9d2b9afe5c87
    resource: repo://plugins/python/mistty-hub/skills/hub/SKILL.md
generated: { by: "vibe", at: "2026-11-27T11:40:03.843Z" }
---


# mistty-hub

The hub's front door. Two user-invocable skills put the whole plugin family
behind slash commands: `/hub` for the menu, `/hub-tooling` for the back
office. Nothing else ships: no hooks, no MCP server, no bin.

The plugin is a deliberate exception to the hub's one-feature rule. It fronts
the other plugins instead of doing one thing, because the slash menu is the
only UI surface Vibe gives a plugin, and a single entry point beats a list of
commands to remember. The exception is bounded: the skills read sibling state
and never modify a sibling's files.

## The /hub front door

`skills/hub/SKILL.md` is the whole command. The model resolves the hub root
three ways: the session cwd when it is the hub checkout, else the folder
holding `plugins/` and `scripts/install.py`, else one ask_user_question modal
and it never asks again. It then opens one modal with four choices: browse the
plugins, install a plugin, plugin status, open the back office.

Browse renders a catalog table from the hub checkout: every plugin, its
README summary, its install state under the Vibe home, and the twins the hub
offers. A plugin missing from the checkout or the Vibe home is normal: the
row reads "not installed" plus what the plugin does, so `/hub` works alone as
a catalog when no sibling is installed. Install runs
`python3 scripts/install.py <name> --lang <lang>` from the hub root and
nothing else; the skill writes through no other path. Status lists what sits
under the Vibe plugins folder. The back-office choice hands over to the
hub-tooling skill when it exists.

## The /hub-tooling back office

`skills/hub-tooling/SKILL.md` probes each plugin's own store, one probe per
plugin, read-only. Memory reads its CLI; decisions reads open and settled
lines; sandbox reads its config.toml; theme-patcher lists theme rows through
`mcp_theme_patcher.list_themes`; openwiki reads its last-update and page
manifest; herdr reads its per-pane state files; tmux reads the pane option
inside tmux. The report is one table: state, what the plugin buys you, and
where to tweak, with the buys-you line drawn from each plugin's README and
EXAMPLES.md in the hub checkout.

Two probes are special. mistty-gates is never probed from bash: the gates
guard refuses any bash command naming its CLI or its state dir, so the row
reads the mode from the session banner when one shows, else says "mode
unknown" and names the status command for the user's own terminal. And the
skill ends by refusing every write: no installing, patching or ratifying from
the back office.

## Why skills only

Vibe exposes four surfaces to a plugin: the slash menu through
user-invocable skills, modals through ask_user_question, transcript lines
through hooks, and the read-only /plugins and /skills browsers. The hub uses
the first two and adds no hooks, because a menu the model drives needs no
lifecycle code, and because skills load on demand: the catalog costs nothing
until someone types /hub.
