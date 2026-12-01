# mistty-theme-patcher (TypeScript twin)

`/patch-theme` opens a modal to install al-paper, al-pit, amber or amber-dark into the official Vibe binary by overwriting one built-in theme row in `vibe-rs` (name padded to the same byte length, then re-signed and launch-checked). Same name and toolNamespace as the Python twin, so one install replaces the other.
Tools: `mcp_theme_patcher.list_themes`, `patch_theme`, `restore_themes` (stdio server in `mcp/`, logic in `lib/`, CLI `node bin/patcher.ts`). Node builtins only.
Install from the hub root: `python3 scripts/install.py --lang javascript mistty-theme-patcher`, then run `/patch-theme` in a new session; restart Vibe so the colors repaint. `restore_themes` returns the stock binary. Tests from the hub root: `node --test plugins/javascript/mistty-theme-patcher/tests`.
Theme notes and fixtures live in the Python twin: [docs/theme](../python/mistty-theme-patcher/docs/theme).

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.
