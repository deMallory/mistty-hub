# mistty-theme-patcher

`/patch-theme` opens a modal to install al-paper, al-pit, amber or amber-dark
into the official Vibe binary. It overwrites one built-in theme row in
`vibe-rs`, pads the name to the same byte length, re-signs, and launch-checks.

Tools: `mcp_theme_patcher.list_themes`, `patch_theme`, `restore_themes`
(stdio server in `mcp/`, logic in `lib/patcher.py`, specs in `lib/themes.json`).

Install from the hub root: `python3 scripts/install.py mistty-theme-patcher`,
then start a new session and run `/patch-theme`. Restart Vibe afterwards so
colors repaint. `restore_themes` returns the stock binary.

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.
