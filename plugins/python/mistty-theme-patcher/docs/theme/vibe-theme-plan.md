# Bringing al-pit, al-paper and amber into official Vibe 3.1.4

Plan only, no code. Every upstream line was read on `upstream/main` at `e76235b20` (version 3.1.4, `pyproject.toml:3`) on 2026-11-24, with `git show` and `git grep`, never a checkout.

Paths prefixed `U:` are upstream, [mistralai/mistral-vibe](https://github.com/mistralai/mistral-vibe) at `e76235b20`. Bare paths are files in this folder, copied unchanged from MISTTy on 2026-11-24, so their line numbers hold. Paths prefixed `M:` stay in the MISTTy repo; building the themes does not need them.

| File here | What it gives an implementer |
| --- | --- |
| `tokens.json` | Every hex: the al rows, their 256 and 16-color picks, the amber collection and its ramp |
| `al_rows.rs` | MISTTy's al row rule (token to slot), plus the mist and brand colors and the hover and panel steps at each color depth. A reference copy: it does not compile outside MISTTy |
| `paper-and-pit.html` | The design language, with the three material laws |
| `mocks/amber-collection-draft.html` | The amber draft page, which reads `tokens.css` |
| `tokens.css` | A generated snapshot of `tokens.json` for the draft page (`M:scripts/generate_doc_tokens.py`). Edit both if amber's values change |

## TL;DR

Official Vibe 3.1.4 has no user route for a theme. vibe-rs compiles its themes into one `const` table and maps any other name to `auto`. No file in `~/.vibe` is read, and a plugin cannot ship a theme. The hub README is right.

al-pit and al-paper map onto all 19 upstream slots, because MISTTy's al rows already fill the same slots. Two tokens have no slot: `mist` and `brand`. The worse gap is the user mark. Upstream paints the user's message marker in a fixed orange that no theme can change, so "pink marks the user" fails on official Vibe.

Amber has no TUI row anywhere yet. The owner ruled its open slots on 2026-11-24 (Q1 to Q6, Q10): it is a collection exempt from the exact material hexes, and every slot now has a value that passes AA on both ground and surface, except you-colored text on surface (Q6).

Today's routes: wear `mistty-al-paper` or `mistty-al-pit` in MISTTy, or patch and build vibe-rs locally. A real user route needs upstream work: an Idea, drafted as I7 below.

## 1. Where the colors come from

| Theme | Source | Values |
| --- | --- | --- |
| al-paper | `tokens.json:10` | ground `#EFE3C6`, ink `#110C14`, you `#AE2C68`, secondary `#5D535F`, selection `#CE8797`, mist `#E8559A`, brand `#FFFFFF` |
| al-pit | `tokens.json:11` | ground `#110C14`, ink `#EFE3C6`, you `#E8559A`, secondary `#948A9C`, selection `#7C3056`, mist `#E8559A`, brand `#FFFFFF` |
| al, 256 and 16 colors | `tokens.json:12-15` | Hand-picked indexes (paper `223, 233, 125, 240, 174`; pit `233, 223, 168, 246, 95`) and a 16-color row on `Reset` and `Magenta` |
| amber (paper roles) | `tokens.json:20` | ground `#FFFFC1`, ink `#1B120E`, you `#A35F21`, secondary `#6D4F2D`, surface `#F3B44B`, selection `#CEA253` |
| amber-dark (pit roles) | `tokens.json:21` | ground `#1B120E`, ink `#FFFFC1`, you `#FEAE36`, secondary `#CEA253`, surface `#451E0D`, selection `#7A2809` |
| amber ramp | `tokens.json:22` | 11 steps, `#FFFFC1` to `#1B120E` |

tokens.json is the single source (`M:.agents/skills/design-theme-tokens/SKILL.md`, "Theme tokens"). The al rows reach the TUI through `al_rows.rs:71-91`. Amber reaches only the docs pages: `M:scripts/generate_doc_tokens.py:6-9` emits it as `[data-collection="amber"]` and `[data-collection="amber-dark"]` (`tokens.css:37-66`). The draft page `mocks/amber-collection-draft.html` reads those variables (lines 6, 106 and 143-145) and holds no hex of its own.

## 2. How official Vibe themes work

| Question | Answer | Source |
| --- | --- | --- |
| Where vibe-rs defines a theme | One `Theme` struct of 19 colors plus `name` and `dark`, and one `const ALL` table of 23 rows | `U:vibe/cli-rust/src/ui/theme/registry.rs:9-37`, `:55-79` |
| How a name resolves | Only against `ALL`. An unknown name logs "unknown theme; falling back to auto" and activates `auto` | `U:.../theme/registry.rs:138-148`, `U:.../theme/mod.rs:34-44` |
| What config holds | A free string, `theme`, default `auto`. No palette fields | `U:vibe/core/config/vibe_schema.py:1326`, `U:vibe/config_values.py:7-8` |
| Textual | Gone in 3.1.4. `textual` is not in `U:pyproject.toml` and nothing under `U:vibe/` imports it; `U:vibe/cli/` holds 31 files, none about themes | `git grep -l "^from textual" upstream/main -- vibe` (no hits) |
| A user theme in `~/.vibe` | None. No code reads a theme file | `git grep -i "custom.theme\|themes_dir\|theme_file" upstream/main -- vibe` (no hits) |
| A plugin theme | None. The only theme mention in `U:vibe/core/plugins/` refuses a Claude plugin's `themes` as "no portable Runtime equivalent" | `U:vibe/core/plugins/_claude.py:370-388` |
| Hub README claim | Confirmed: "No statusline, theme or slash command" | `README.md:48` at this repo's root |
| 256-color terminals | Rich's automatic downgrade of each RGB value. No per-theme indexed row | `U:.../theme/color_system.rs:21-28` |

Three upstream behaviors bypass the theme and matter for the laws:

| Behavior | What paints it | Source |
| --- | --- | --- |
| The user's message marker | Fixed `theme::ORANGE`, unless the prompt is a loop (then `primary`) | `U:vibe/cli-rust/src/ui/transcript/entry/user.rs:35`, `:103-106` |
| Loading and welcome gradients | Fixed orange constants | `U:.../theme/fixed.rs:6-22` |
| Syntax colors | `text_success`, `text_error`, `text_warning`, `text_accent` tints | `U:.../theme/syntax.rs:197-219` |
| Diff bands and the `+` and `-` glyphs | `success` and `error`, blended on the background | `U:vibe/cli-rust/src/ui/transcript/diff.rs:206-226` |

## 3. Slot mapping

The al columns copy MISTTy's al row builder, `al_rows.rs:19-48`, which fills every upstream slot. For amber, "draft" means the draft names the role. "ruled Qn" means the owner's ruling of 2026-11-24 on that question. Amber values are ramp steps (`tokens.json:22`), except paper's surface (Q6).

| Upstream slot | al rule (`al_rows.rs`) | al-paper | al-pit | amber | amber-dark | amber status |
| --- | --- | --- | --- | --- | --- | --- |
| `background` | ground (:26) | `#EFE3C6` | `#110C14` | `#FFFFC1` | `#1B120E` | draft |
| `foreground` | ink (:27) | `#110C14` | `#EFE3C6` | `#1B120E` | `#FFFFC1` | draft |
| `primary` | ink (:28) | `#110C14` | `#EFE3C6` | `#451E0D` | `#F3B44B` | ruled Q2: ramp steps 9 and 1 |
| `accent` | ink (:29) | `#110C14` | `#EFE3C6` | `#451E0D` | `#F3B44B` | ruled Q2 |
| `secondary` | secondary (:30) | `#5D535F` | `#948A9C` | `#6D4F2D` | `#CEA253` | draft |
| `warning` | ink (:31) | `#110C14` | `#EFE3C6` | `#7A2809` | `#D7831C` | ruled Q3: ramp steps 8 and 4 |
| `error` | ink (:32) | `#110C14` | `#EFE3C6` | `#7A2809` | `#D7831C` | ruled Q3 and Q10: ramp steps 8 and 4, shared with warning |
| `success` | ink (:33) | `#110C14` | `#EFE3C6` | `#6D4F2D` | `#CEA253` | ruled Q3: secondary |
| `text_success` | ink (:34) | `#110C14` | `#EFE3C6` | `#6D4F2D` | `#CEA253` | ruled Q3: as success |
| `text_error` | ink (:35) | `#110C14` | `#EFE3C6` | `#7A2809` | `#D7831C` | ruled Q3 and Q10: as error |
| `surface` | ground (:36) | `#EFE3C6` | `#110C14` | `#F5C15F` | `#451E0D` | ruled Q6: paper's draft `#F3B44B` moved 17% toward ground |
| `popup_border` | ink (:37) | `#110C14` | `#EFE3C6` | `#1B120E` | `#FFFFC1` | ruled Q1: al rule |
| `selection_bg` | selection (:38) | `#CE8797` | `#7C3056` | `#CEA253` | `#7A2809` | draft |
| `input_selection_bg` | selection (:39) | `#CE8797` | `#7C3056` | `#CEA253` | `#7A2809` | ruled Q1: al rule |
| `block_cursor_bg` | ink (:40) | `#110C14` | `#EFE3C6` | `#1B120E` | `#FFFFC1` | ruled Q1: al rule |
| `block_cursor_fg` | ground (:41) | `#EFE3C6` | `#110C14` | `#FFFFC1` | `#1B120E` | ruled Q1: al rule |
| `input_cursor_bg` | you (:42) | `#AE2C68` | `#E8559A` | `#A35F21` | `#FEAE36` | ruled Q1: al rule |
| `scrollbar` | ink (:43) | `#110C14` | `#EFE3C6` | `#1B120E` | `#FFFFC1` | ruled Q1: al rule |
| `panel_lighten_1` | ground (:46) | `#EFE3C6` | `#110C14` | `#F5C15F` | `#451E0D` | ruled Q4: surface |
| `dark` | row flag (:19) | false | true | false | true | draft, by the role names |

### Tokens with no slot

| Token | Where MISTTy uses it | Why upstream has no slot |
| --- | --- | --- |
| `you` on the message marker | The user's mark, beyond the caret | The marker is fixed orange (`user.rs:35`, `:105`). Only `input_cursor_bg` takes `you` |
| `mist` `#E8559A` | The mist texture and loading marks (`M:README.md:169-172`) | Loading gradients are fixed orange (`fixed.rs:15`, `:22`) |
| `brand` `#FFFFFF` | The Mistral M emblem | No emblem slot |
| The 256 and 16-color rows | Hand-picked indexes (`tokens.json:12-15`) | Upstream downgrades each RGB value itself (`color_system.rs:21-28`); the picks would be lost |
| amber `ramp` | The Bayer plate on the draft page | No ramp or texture slot |
| MISTTy's `scrollbar_bg`, `panel`, `mistty`, `gothic`, `grok` | Extra fields of MISTTy's `Theme` (`al_rows.rs:23-25`, `:44-45`) | Not in upstream's struct (`registry.rs:9-37`); dropping them loses the al plate and composer frame, not color |

### Slots with no al token

None. The al rows fill every slot by collapsing `primary`, `accent`, `warning`, `error` and `success` onto ink. The cost on upstream:

| Effect | Why |
| --- | --- |
| Code blocks lose their colors and keep only bold and italic | Syntax tints come from those slots (`syntax.rs:197-219`) |
| Added and removed diff lines get the same grey band; the `+` and `-` glyph tells them apart | Bands blend `success` and `error` on the background (`diff.rs:206-226`) |
| Loop markers and shortcut keys turn ink | They use `primary` (`user.rs:42-44`, `:104`) |

These follow the "no traffic light" law, so they are the point, not a bug.

## 4. Which laws survive

The laws: bone and pit trade grounds (`paper-and-pit.html:215`), pink marks the user (`:219`, `:292`), error and success carry no hue (`:202`, `:227`). `M:AGENTS.md` binds exactly these three in the TUIs ("Design pages", TUI paragraph).

| Law | al-paper and al-pit on official Vibe | amber on official Vibe |
| --- | --- | --- |
| Bone `#EFE3C6` and pit `#110C14` trade grounds | Holds: `background` and `foreground` swap | Exempt (Q5). Amber trades its own pair, `#FFFFC1` and `#1B120E`; the structure holds |
| Pink `#E8559A` in the pit, rust on paper, marks only the user | Half holds. The caret takes `you`, but the user's message marker stays orange and orange still paints the loading marks (`user.rs:105`, `fixed.rs:15`) | Exempt hex (Q5). Amber's `you` (`#A35F21`, `#FEAE36`) still marks only the user: no other slot takes it. The fixed orange marker hits amber too |
| Error and success carry no hue | Holds: five slots set to ink | Bent by ruling (Q3): verdicts take amber ramp steps, warm tones with no red or green. Code blocks keep amber tints |

## 5. The route you can use today

| Route | Works for | Cost |
| --- | --- | --- |
| A. Wear the themes in MISTTy: `/theme mistty-al-paper` or `mistty-al-pit` | al-paper, al-pit | None; they ship now (`M:README.md:169-172`). Amber has no TUI row there either |
| B. Patch upstream vibe-rs locally: add rows to `ALL` and build | All three; every value is ruled | A private fork of vibe-rs, redone on every upstream release. Untested: whether the official launcher picks up a locally built vibe-rs |
| C. Set `theme = "mistty-al-pit"` in `~/.vibe/config.toml` on official Vibe | Nothing | vibe-rs logs a warning and shows `auto` (`mod.rs:34-41`) |

**Gotcha for route B.** `ALL` is ordered light A to Z, then dark A to Z (`registry.rs:49`), and two startup seeds are raw indexes: `ACTIVE` 12 and `AUTO_RESOLVED` 7 (`registry.rs:82`, `:84`). A light row named `al-paper` sorts first, so it moves every index by one. Both seeds then point at the wrong theme until config overrides them, and the theme picker's goldens shift.

## 6. What upstream would need: Idea I7 sketch

For `M:docs/research/upstream-drafts.md`, in its Ideas format: Problem, Proposal, What exists upstream, Prior art (`M:docs/research/upstream-drafts.md:9`). I7 would follow I6 (`M:docs/research/upstream-drafts.md:199`).

| Field | Draft |
| --- | --- |
| Problem | A user cannot add a theme. `theme` is a free string, but vibe-rs knows only its 23 compiled rows and silently falls back to `auto`. Plugins cannot ship one either |
| Proposal, step 1 | Load `~/.vibe/themes/<name>.toml` at startup: the 19 slot names of `Theme` plus `dark`, hex or ANSI names. Merge them into a runtime registry after the built-ins, so built-in indexes never move |
| Proposal, step 2 | Show user themes in `/theme` and in `/config`'s theme choice; reject a file with a missing slot, naming it |
| Proposal, step 3 | Two new slots, `user_mark` (default `ORANGE`) and `loading` (default the orange gradient), so a theme can recolor the user's marker and the loading marks |
| Proposal, step 4, later | A native plugin component `themes/`, shipping the same TOML files |
| What exists upstream | `registry.rs:55-79` (a `const` slice with `&'static str` names: the registry must become runtime-built), `mod.rs:34-44` (the fallback), `user.rs:105` and `fixed.rs:15-22` (fixed orange), `_claude.py:370-388` (Claude plugin themes already refused, so a component name is free) |
| Prior art | MISTTy's al rows and tokens.json: one source of hexes, drift-tested into the TUI (`M:.agents/skills/design-theme-tokens/SKILL.md`) |

Step 3 is the one the laws need. Without it, no theme file can make pink mark the user.

## Questions

Q1 to Q6, Q8 and Q10 were ruled by the owner on 2026-11-24. Contrast ratios use the WCAG formula, computed from the hexes above.

| # | Question | Status |
| --- | --- | --- |
| Q1 | Does amber follow the al row rule for the slots its draft does not name? | Ruled: yes, the al rule |
| Q2 | Amber `primary` and `accent`: ink, or a ramp step? | Ruled: ramp steps, `#451E0D` paper (14.07:1 on ground), `#F3B44B` pit (10.04:1) |
| Q3 | Amber `warning`, `error`, `success` and the two `text_*` slots: no traffic light? | Ruled: ramp steps. Warning `#7A2809` and `#D7831C`, error the same (Q10), success = secondary. Paper has only two spare steps that pass 4.5:1, so warning and error share one there |
| Q4 | Amber `panel_lighten_1`: ground or surface? | Ruled: surface |
| Q5 | Is amber exempt from the material laws? | Ruled: exempt collection. It keeps the structure (two grounds trade places, `you` marks only the user), not the bone, pit and pink hexes |
| Q6 | Amber paper fails AA on its surface: secondary 4.08:1, you 2.71:1 on `#F3B44B` | Ruled: lighten paper surface to `#F5C15F`, the smallest move toward ground that passes secondary (4.52:1). You-colored text stays off surface: it reaches only 3.01:1. `tokens.json` and `tokens.css` here still hold the draft `#F3B44B` |
| Q7 | The draft's contrast table shows nothing usable: its script asks for the property `ink`, not `--ink`, so every ratio is NaN | Open bug, `mocks/amber-collection-draft.html:144-145` |
| Q8 | Do the 256 and 16-color picks matter on official Vibe? | Ruled: drop them there; ship true-color rows only. The picks stay in MISTTy. Upstream downgrades each RGB value itself (`color_system.rs:21-28`) |
| Q9 | Post I7 upstream, or keep the themes MISTTy-only? | Open, deferred by the owner on 2026-11-24 |
| Q10 | amber-dark's error `#CB610D` on its surface `#451E0D` is 3.64:1, under 4.5:1 | Ruled: error takes warning's `#D7831C`, 4.95:1 on surface and 6.28:1 on ground |
