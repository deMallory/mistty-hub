# MISTTy hub

Small plugins for [Mistral Vibe](https://github.com/mistralai/mistral-vibe) 3.1.4 and later. Each one ports a single feature from MISTTy, a fork of Vibe, so it runs in the official CLI.

Pick the plugins you want. Each works alone.

This hub is an unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI (https://mistral.ai/brand/).

## Plugins

| Plugin | What it does | Status |
| --- | --- | --- |
| `mistty-checks` | Sends a turn back with the reason when a check fails | Ready |
| `mistty-decisions` | Keeps a decision log you can ratify or reverse | Ready |
| `mistty-gates` | Blocks source edits until you approve the plan | Ready |
| `mistty-herdr` | Reports session state to a herdr pane | Ready |
| `mistty-ledger` | Carries context across long sessions through a model you pick; off until config.json has a `url` | Ready |
| `mistty-hub` | `/hub` menu over the plugins plus the `/hub-tooling` back office | Ready |
| `mistty-memory` | Recalls the rules that match each message; saves new ones | Ready |
| `mistty-sandbox` | Runs approved shell commands in an OS sandbox; off until config.toml has `enabled = true` | Ready |
| `mistty-skills` | Repo skills that work in any project | Ready |
| `mistty-style` | Adds voice and writing rules to every prompt | Ready |
| `mistty-theme-patcher` | `/patch-theme` installs the hub themes into Vibe | Ready |
| `mistty-tmux` | Shows the session state in the tmux pane border | Ready |
| `openwiki` | OpenWiki MCP tools plus its agent skill | Ready |

`mistty-gates` needs you to run `bin/mistty-gov.py` from your own terminal to approve a plan; the model cannot approve itself.

## Install

Clone the hub, then run the bootstrap:

```sh
git clone https://github.com/deMallory/mistty-hub.git
cd mistty-hub
./install.sh mistty-style
```

`./install.sh` with no arguments opens a numbered menu of the plugins and the language twins, and `./install.sh all --lang python` installs every plugin. Both forms run `scripts/install.py`, which copies the named plugin folders into `~/.vibe/plugins/`. The script also takes more than one name, `--link` to symlink instead of copying, `--list` to show what is installed and which language each came from, and `--uninstall` to remove the named plugins.

A Node installer with an animated picker lives in `installer/`: `node installer/dist/cli.js` opens it, `node installer/dist/cli.js add <plugin>` installs one directly. Once published, `npx mistty-hub` runs the same picker without a clone.

Start a new Vibe session after an install or an update. Vibe binds plugin hooks when a session starts.

## Leak guard hooks

Run `git config core.hooksPath .githooks` (or `scripts/setup-hooks.sh`) once to enable them. The denylist is never in this repo: the guard reads `$MISTTY_DENYLIST_FILE`, then `~/.config/mistty-hub/denylist.txt`, and warns loudly when neither exists.

## How the plugins work

Each folder under `plugins/python/` is a complete Agent Plugins 1.0 package; a plugin rewritten in JavaScript sits under `plugins/javascript/` with the same name. Hooks are stdlib Python and read the project folder from the hook input, because Vibe runs them from a read-only copy of the plugin.

| Vibe 3.2.0 gives a plugin | So the hub |
| --- | --- |
| A `pre_tool` hook that allows, denies or rewrites, with no ask | Denies until you approve out of band |
| A `pre_agent` hook that adds context once per message | Injects rules, style and recalled memory there |
| A `post_agent` hook that retries a turn, 3 times at most | Runs end-of-turn checks there; the model can still ignore a retry |
| `${PLUGIN_DATA}` bound to the installed plugin since Vibe 3.2.0, not to a session | Keeps state that must outlive a session in `~/.vibe/mistty-hub/`, shared by both twins |
| No statusline, theme or slash command | Leaves the terminal UI to MISTTy itself |

Code shared between plugins lives in `shared/python/` and `shared/javascript/`. `scripts/build.py` copies each plugin's language tree into the plugin and checks every manifest.

## License

Apache 2.0. See `LICENSE` and `NOTICE`.
