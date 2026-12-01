---
name: hub
description: The mistty-hub front door: browse every plugin in the hub, install one, check what is installed, or open the back office. Load when the user types /hub or asks what the mistty plugins are or do.
user-invocable: true
---

# The hub front door

1. Find the hub root: the session cwd when it is the hub checkout; else the
   folder holding `plugins/` and `scripts/install.py`; else ask the user once
   and use their answer.
2. Read the first line of every `plugins/*/<name>/README.md` under the hub
   root. That list is the catalog, one row per plugin.
3. Open ONE `ask_user_question` modal with four choices: Browse the plugins;
   Install a plugin; Plugin status; Open the back office. Short labels, clear
   descriptions.
4. Browse: show one table with every plugin, one line each, its README first
   line as the summary. For each plugin also say whether it is installed under
   `~/.vibe/plugins/<name>`, and which twins the hub offers, by checking for
   `plugins/python/<name>` and `plugins/javascript/<name>` under the hub root.
   A missing plugin is normal: show "not installed" plus what it does. /hub
   works alone as the catalog; nothing else needs to be installed.
5. Install: open one sub-modal asking which plugin and which language, python
   or javascript, python the default. Then run
   `python3 scripts/install.py <name> --lang <lang>` from the hub root and
   report the output.
6. Status: for every plugin installed under `~/.vibe/plugins/`, name it, its
   folder, and whether the python or the javascript twin is installed.
7. Back office: load the `mistty_hub:hub-tooling` skill and follow it. When
   it is missing, say the back office skill is not installed and offer the
   browse table.
8. Never edit another plugin's files. Installing is the only write, and it
   goes through `scripts/install.py`.
