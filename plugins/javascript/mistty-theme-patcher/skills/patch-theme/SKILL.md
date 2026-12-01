---
name: patch-theme
description: Interactively install one or more of the bundled themes (al-paper, al-pit, amber, amber-dark) into the official Vibe binary by overwriting built-in theme rows. Use when the user wants custom themes in Vibe 3.1.4, picked from a modal.
user-invocable: true
---

# Patch themes into vibe-rs

1. Call `mcp_theme_patcher.list_themes` to read the compiled theme table.
2. Ask which bundled themes to install with `ask_user_question`, one question
   with multiSelect on (options: al-paper, al-pit, amber, amber-dark).
3. For each selected theme, ask which installed theme to overwrite, using the
   names from `list_themes` (offer solarized-light, textual-light, flexoki,
   monokai plus Other). If the theme name is shorter than the victim, set the
   question's footerNote to warn: the name is padded with invisible U+0001
   bytes up to the victim's exact length, so no pointer changes.
4. Call `mcp_theme_patcher.patch_theme` once per selected theme with its victim.
   The result echoes the padding warning when it applies.
5. Report the results. Remind: restart Vibe so the colors repaint; the new
   names resolve even before the restart because they are byte-length padded.
   `mcp_theme_patcher.restore_themes` undoes everything.
