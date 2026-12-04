# mistty-style

mistty-style is a plugin for Mistral Vibe 3.1.4 and later that gives the agent a fixed writing voice, plain, direct replies that lead with the result, carried by one hook (a script Vibe runs at a named moment in a turn). Official Vibe has no output style or tone control [26] [27], so a session speaks in whatever voice its build ships with. The owner built his own because his voice rules lived in his fork of the CLI, MISTTy 2.x, and in a Claude Code style file, neither of which runs in official Vibe [25], and a `pre_agent` hook is the one slot that carries them into the CLI he uses daily [1].

## Why it exists

A stated voice decays, and warmth bends facts. Three findings carry the problem, each from the owner's tone research.

A stated voice decays. The fork's own reminder mechanism carries the reason in its docstring: "A long session drifts back to the default voice without it." [21] The research behind that line measured persona drift: "significant persona drift within eight rounds" in self-chat on LLaMA2-chat-70B. [25]

Warmth bends facts. The tone survey's strongest finding: "Warm models were about 40% more likely than originals to reinforce incorrect user beliefs, most when the user expressed sadness." [25] And across eleven models: "11 models affirm users 49% more often than humans do". [25]

A prompt alone does not hold. In the owner's own corpus of 342 main-thread session files, an instruction drove em dashes from 14.57 per thousand words to 0, and bullets from 23.7% to 2.7% of messages on one model. But the same corpus shows the limit: "The hedge ban is not visible in this lexical measure." [25] Surface tokens follow the prompt; habits do not.

So the problem the plugin answers is twofold: official Vibe offers no slot for a voice at all, and a voice that exists only as one static instruction decays or bends under pressure. [26] [27]

## What it does

The plugin adds two things to Vibe, and nothing else:

- A short reminder of the voice rules, injected into the model's context before it answers each user message, in the main session only. The user never sees it. [1] [7]
- The full rules as a knowledge page named `voice` (a folder of reference text Vibe offers the model), which the reminder's first line points at. [3] [8]

What the user sees is the tone of the replies and nothing else: no tool, no command, no file written. [5] [7]

The reminder is eight lines and 902 bytes. It tells the model: lead with the result, then the cause, what changed, and what the person must decide. Sentences under 15 words on average, never over 25. Say what was tested; say "untested" otherwise. No filler, no praise openers, no emoji, no em dashes. Agree only after a check, and name the check. Never narrate steps. The full rules behind it name seven laws, a usage list, and what to do when the reader is wrong or upset. [7] [8]

Worked example, from a probe run of the hook script on a root-session event, run from the hub checkout; the output matches the plugin's fixtures, input and expected-output file pairs, byte for byte: [12] [17]

```text
$ echo '{"hook_event_name":"pre_agent","session_id":"s1","cwd":"/repo"}' \
    | python3 plugins/python/mistty-style/hooks/style_reminder.py
{"hook_specific_output": {"additional_context": "Voice rules for your reply (full text: the mistty-style voice knowledge page).\nLead with the result in one line. Then the cause, what changed, and what the person must decide. Stop there.\nSentences under 15 words on average, never over 25. One idea each. Verbs over nouns, numbers over adjectives.\nEither you know or you say so: no \"should work\", \"might\", \"typically\". Say what you tested; say \"untested\" or \"not sure\" otherwise.\nProblems come first. No filler (\"Great\", \"Absolutely\", \"robust\", \"seamless\"), no praise openers, no emoji, no em dashes.\nAgree only after a check, and name the check. Do not change a correct answer because the person insists.\nMost replies fit in five lines; over 150 words gets a one-line summary on top. Two or more items: a table or a short list.\nNever narrate your steps (\"Let me\", \"Looking at\"). End on the point, not a recap. The person decides; you analyse and show."}}
```

Exit code 0, 983 bytes of JSON, no trailing newline. The plugin's own test suites pin the same answer for an empty event, the bare string `42`, a subagent event, and unparseable input `{not json`: every one gets exit 0 and the full reminder. Both suites pass when run from the hub checkout: five Python tests, six Node tests. [11] [12] [17]

## How it works

```mermaid
flowchart TD
  U["User sends a message"] --> B{"binding style-reminder<br/>type = pre_agent, match = main"}
  B -- "root session" --> W["Vibe runs<br/>python3 ${PLUGIN_ROOT}/hooks/style_reminder.py"]
  B -- "subagent session" --> SKIP["Hook does not run"]
  SKIP --> T["The turn continues without the reminder"]
  W --> E["read_event: parse stdin as JSON<br/>empty, invalid or non-object input becomes an empty event"]
  E --> R["respond with<br/>hook_specific_output.additional_context = REMINDER"]
  R --> C["Vibe puts the 8-line reminder in the model context"]
  C --> A["Model writes the reply in that voice"]
  K["voice knowledge page<br/>ai.mistral.vibe/knowledge/voice/KNOWLEDGE.md"] -. "offered as a knowledge folder" .-> A
```

### The hook binding

One binding, a single hook entry, in the plugin's `ai.mistral.vibe/hooks.toml`, four settings besides its name and description:

| Field | Value | Meaning |
| --- | --- | --- |
| `type` | `pre_agent` | The moment before the model runs on a user message; Vibe runs it once per message, and the context it adds is for the model only [1] |
| `match` | `main` | Root sessions only; `main` is Vibe's alias for a root session, so a subagent's session does not match [28] |
| `timeout` | `10` | How long Vibe waits for the script, in seconds [28] |
| `command` | `python3 "${PLUGIN_ROOT}/hooks/style_reminder.py"` | The hook entry, resolved from the installed plugin root |

The binding is the only place subagents are excluded. A subagent is a session the main agent starts to do part of a task; it reports to its parent, not to the person. The script itself answers a subagent event exactly like a root event; the fixture for a subagent event pins that as correct. A comment above the binding states the reason: "a subagent writes for its parent, not for the person, so it does not get the reminder." [6] [12]

### The script

`style_reminder.py` is 35 lines, standard library only. It puts its vendored `_shared/` folder on the import path, calls `read_event()` and discards the result, then prints the reminder as `hook_specific_output.additional_context`. It deliberately sends no `system_message`: "the transcript would show a notice on every message." [7] [10]

The reply channel matters: `additional_context` is model-only context, the same slot the hub's other plugins use for injected rules and recalled memory. [1]

The knowledge page ships beside the hook, carries frontmatter with the name `voice`, a display name and a description, then the rules themselves: seven laws, reply shape, sentences, certainty, praise and agreement, length, format, usage list, examples. [8]

### Decision logic

The hook decides nothing about the content of a turn. It has no patterns, no thresholds, no caps, no branch on the event.

| Question | Answer |
| --- | --- |
| Does it read the event? | It calls `read_event()` and throws the value away; `cwd`, `session_id` and `parent_session_id` are unused [7] |
| Does it filter subagents? | No. The binding's `match = "main"` does that [6] |
| Does it truncate or dedupe? | No. The same 902 bytes go out on every matched turn [7] |
| What if stdin is garbage? | `read_event` returns `{}` and the hook still replies with the reminder, exit 0. Fail-open by design [10] |
| What if the stdout write fails? | Unhandled; the process exits non-zero and Vibe sees no reply (probe run: exit 1 on a failed flush) |
| Does it run after the reply? | No. There is no `post_agent` binding, the hook Vibe would run at the end of a turn, and no scoring code [6] [7] |
| Timeout | The binding allows 10 seconds; measured in probe runs: 0.13 s to 0.46 s for the Python hook, 0.36 s to 0.70 s for the Node twin [6] |

The text is the decision. It is a fixed string, so the rules a model gets are exactly the eight lines. [6] [7]

### State and where it lives

The plugin writes nothing. No file, no database, no cache, no session marker; the shared runtime reads stdin and writes stdout and opens no file. No per-plugin state folder is created, because the hub's state rule, the state rules of the hub (the repo that holds these plugins), applies only to plugins that keep state. What exists on disk is the installed copy of the plugin folder; the installer strips Python's bytecode caches, and Vibe runs hooks from a read-only copy pinned to one installed version, made fresh per session, so the hook can write nothing there either. [2] [19] [28]

Per install, one copy of the plugin folder; per session and per message, nothing. A session that is already open keeps the bindings it started with: Vibe binds plugin hooks when a session starts. [19]

### Configuration

There are no runtime knobs. The hook reads no environment variable and no config file; the only `os.` mention in its code is a docstring warning against `os.getcwd()`. [10]

| Knob | Default | Effect |
| --- | --- | --- |
| Which twin to install | `python` | `scripts/install.py --lang` picks the Python or JavaScript folder; both install into `$VIBE_HOME/plugins/mistty-style`, where `$VIBE_HOME` is the folder holding Vibe's user config and plugins, `~/.vibe` by default, so one replaces the other [19] |
| Copy or symlink | copy | `--link` symlinks the clone, so an edit is live for the next session [19] |
| On or off | on | `--enable` / `--disable` write Vibe's plugin lists in `config.toml`; disabling is the only way to stop the reminder without uninstalling [19] |
| The reminder text | the 902-byte string | Editable only in the source, then reinstall; no variable overrides it [7] |
| The full rules | the `voice` knowledge page | Ships with the plugin; no setting decides whether the model opens it [8] |

What does not exist: per-project voice (the hook never reads `cwd`, so one install means one voice everywhere), reminder length or cap, rule selection, tone measurement. [7]

### Twin parity

A JavaScript twin lives under `plugins/javascript/mistty-style/`, same manifest `name`, `version` and `toolNamespace` (the manifest key naming the plugin's tool slot), and the build checks the pair so one can replace the other. [13] [18]

| Aspect | Python | JavaScript |
| --- | --- | --- |
| Entry | `hooks/style_reminder.py`, 35 lines | `hooks/style-reminder.ts`, 21 lines |
| Reminder text | inline in the hook | exported constant in `constants/reminder.ts` |
| Reminder size | 902 bytes, 8 lines | identical, byte for byte |
| Event reading | `read_event()`, sync | `readEvent()`, async stdin read |
| Reply | `respond()`, `json.dumps` | `writeReply()`, `JSON.stringify` |
| Knowledge page | 123 lines | byte-identical copy |
| Tests | 5 fixtures, one subprocess each | same 5 fixtures plus a text test on the constant |

The twins differ in one place: the JavaScript twin keeps the reminder in its own module, so a test can assert on the text without running the hook. The Python twin's fixtures pin the same text through the placeholder substitution. Behaviour is the same: same event, same reminder, same exit code. [11] [15] [17]

## Why a homemade plugin

What existed, and what each lacked:

| Approach | What it had | What it lacked or cost | Measured or described |
| --- | --- | --- | --- |
| Official Vibe 3.1.4 plugins | A `pre_agent` hook that adds model-only context once per message [1] | No output style, no tone control [26] [27], and no statusline, theme, config field or slash command [27] | Described; the day 0 probe ran the hook surface [28] |
| The fork's built-in output style, `attention-kind.md`, 108 lines [22] | The full voice text; a system-prompt section plus a one-line reminder per user message [21] | Runs only inside the fork; the owner had to move to official Vibe by 2026-12-01, when its model calls start billing against the free API allowance [27] | The reminder's effect: replay-tested only, 7 pairs over 42 turns on one non-Claude model, "no reminder effect detected on the markers scored" [25] |
| The fork's tone marker counter, a script that counts hedges, praise openers and sentence length per reply [23] | 42 tests; reproduced the survey's numbers with 0 of 1,254 cells differing [25] | Measures, does not change anything; the catalog priced porting it at low value and it stayed behind [26] | Measured: 344 Claude Code files, 979 fork session dirs [25] |
| Claude Code output styles (Claude Code is Anthropic's coding CLI) | A markdown output style the user can edit; Claude Code re-sends its style each turn [25] | Different product; does not run in Vibe. The re-send was "Observed in this Claude Code session, untested elsewhere" [25] | Described, one session |
| Lab guidance on prompts and tone | Both labs put role and personality in the system prompt; Anthropic bans praise openers, OpenAI counts "Good question" as warmth [25] | Describes vendor practice; no measurement of a per-turn reminder on a real assistant | Described |
| The owner's style guide draft, French, 163 lines [24] | The seven laws and the usage list the knowledge page distills | "Statut : brouillon": a draft awaiting human validation; nothing armed | Described; the catalog measured it at "about 6 KB portable: seven laws and the usage list" [26] |

What the owner measured is his own corpus's markers, not the plugin's effect. The plugin's reminder itself was never measured in a live session; the survey says so: "No source evaluates MISTTy's reminder." [25]

The constraints that ruled the alternatives out, each stated in the hub's own rules (an ADR, an architecture decision record, is a written decision in the same lab repo): [2]

| Constraint | How it shaped the plugin |
| --- | --- |
| Hook scripts use the Python 3.12 standard library only; Vibe runs them with the system `python3`, with no environment to install into | No rich dependency could parse events or talk to a model, so the hook stays a small text mover |
| One feature per plugin | The voice ships alone; the user picks it without taking checks, gates or memory |
| The hook surface Vibe allows: `pre_agent` can add model-only context once per message; no statusline, theme, config field or slash command [27] | Exactly one slot for the reminder, and no slot for a settings UI, so the plugin configures nothing |
| A hook runs from a read-only pinned copy; the project folder comes from the event's `cwd`, never `os.getcwd()` | The script can carry no local state in its own folder |
| State that outlives a session goes in a shared hub folder; `PLUGIN_DATA`, the per-session data folder Vibe gives a plugin, cannot carry it | For this plugin the answer is simpler: the hook keeps no state at all [7] |
| `match = "main"` selects root sessions, so a subagent never matches [28] | The reminder binds to root sessions only, in the manifest, not in the script |

The hook makes no model call: it reads stdin and prints one JSON object. [7]

What the plugin chose on purpose, each with the finding behind it:

| Choice | The finding behind it |
| --- | --- |
| A reminder on every user message, not a one-time system prompt section: the reminder "rides each message instead of sitting once in a system prompt that a long session drifts away from" [7] | The fork's own docstring: "A long session drifts back to the default voice without it" [21]; the survey's method step "Re-send the instruction" [25] |
| Model only, as `additional_context`, no `system_message` [7] | The channel is model-only context, once per message [1] |
| Root sessions only, `match = "main"` in the manifest [6] | "Keep the subagent voice separate": a subagent writes for its parent, not for the person [25] |
| The full rules as a knowledge page; the reminder an 8-line summary [7] [8] | Catalog decision: "about 6 KB portable: seven laws and the usage list. Ship. Cut the MISTTy glossary" and "Ship as knowledge and the `pre_agent` reminder text" [26] |
| Rules as countable markers, text features a script can count, not adjectives; praise, agreement and warmth ruled separately [8] | "'Warm' is undefined" and the labs draw the warmth line in opposite places; two issues added these rules to the fork's style after the survey [25] |
| A fallback for pressure: what to do when the reader is wrong or upset [8] | "sycophancy shows up under pressure, not at rest" [25] |
| Fail open on garbage input: bad stdin still yields the reminder [10] | A style reminder must never block a turn; the fork's enforcement ADR states fail-open as absolute [29] |
| It injects, it does not enforce, and the marker counter stayed behind [6] [26] | An end-of-turn enforcer rule on the tone counter "is out of scope for the project" [29] |
| A JavaScript twin with the same name and fixtures [13] [15] | The twin's own README states the parity: same name and `toolNamespace`, so installing one replaces the other [14] |
| Knowledge frontmatter carries only `name`, `description`, `display_name` (no `icon` key) [8] | Vibe's knowledge frontmatter allows only four keys; all 25 fork knowledge pages failed as first drafted [26] |

The port issue also names a second reason the plugin exists: it is "the pipeline proof", the first plugin to exercise the hub's scaffold, build, install and CI, which every later hook plugin reuses. [26] [27]

## How it was built

Public git history starts at the plant commit; the build order before it lives in the owner's issue tracker, so those rows carry dates only.

| Date | Event |
| --- | --- |
| 2026-10-25 | The tone survey lands its first complete draft: seven axes, load-bearing claims re-checked by hand [25] |
| 2026-10-25 | The tone marker counter lands, ported from the survey scripts, 42 tests, 0 of 1,254 cells off the survey's numbers [25] |
| 2026-10-27 | The pressure rules (reader wrong or upset) and the praise, agreement, warmth split land in the fork's style. The footing-cue experiment is canceled rather than stretched; the reminder-measurement experiment is canceled on the API's billing block [25] |
| 2026-10-28 | Two replay tests: 7 reminder pairs over 42 turns find no reminder effect on the markers scored; 600 pressure replies on two production models hold every checkable fact, 0 flips [25] |
| 2026-11-24 | The hub plan and catalog are written; the day 0 hook probe confirms hooks fire in main and subagent turns; the port is estimated at 11 agent hours [26] [27] [28] |
| 2026-11-25 to 11-30 | Hub build week: the shared hook runtime and mistty-style are built on day 1, the pipeline proof [27] |
| 2026-11-26 | The TypeScript twin lands, same fixtures run by both runners [27] |
| 2026-12-01 | The public main is planted at tag hub-v0.1.0; the plugin tree arrives in public git history in this one commit [20] |
| 2026-12-04 | `icon.json` and the `displayName` are added to both twins so Vibe's plugin list shows the plugin [20] |

## Limits and what is still open

| Limit | Why |
| --- | --- |
| It cannot change a reply already sent | The only binding is `pre_agent`; nothing runs after the reply [6] |
| It cannot enforce a rule, and it does not measure tone | The hook injects text and never inspects the model's output; an enforcer rule, a check that can send a turn back, on the tone counter was ruled out of scope [6] [29] |
| It cannot vary by project | No `cwd` read, no config file; every folder in one install gets the same voice [7] |
| It cannot be tuned at run time | No environment variable, no setting; changing the text means editing source and reinstalling [7] |
| It spends context on every root turn | 902 bytes, about 220 tokens at four bytes per token (estimate), on every user message [7] |
| It reaches subagents only if the binding is widened | The script would answer, but `match = "main"` stops it [6] |
| Its guarantee depends on Vibe honouring `match` for every subagent entry point | Not tested in the repo's suites, which call the script directly, not Vibe [28] |
| It cannot tell whether the knowledge page was read | The page is offered, not injected [8] |
| It fails open on broken input | Garbage stdin still yields the full reminder, so a malformed event never silences the voice [10] |

Open items:

| Item | State |
| --- | --- |
| The survey behind the rules is still in review | The owner's review of the draft pending [25] |
| The style guide draft is unratified | "Statut : brouillon"; the knowledge page distils it in English, keeping the seven laws [24] [25] |
| Which output-style text is the source of truth | The fork's shipped style, at `vibe/core/prompts/`, and the owner's Claude Code copy at `~/.claude/output-styles/` differ; the fork issue left the question open, which is why it stays open here [25] |
| Does the per-turn reminder actually hold the voice | Survey open question 5: the replay found no reminder effect on the markers scored, in 7 pairs on one non-Claude model; the corpus null may be the mitigation working, not an absence of drift; the Claude half of the test never ran [25] |
| The pressure test set sits at the floor | 0 of 600 replies flipped a checkable fact, so the set cannot rank style versions on yielding; 44 of 600 kept the fact but complied with the user's wrong request, and that partial band is not ranked [25] |
| The plugin cannot measure itself | No scoring code exists in the plugin; the marker counter did not port, so nothing in the hub counts whether the reminder moves any marker [6] [25] [26] |
| The style guide's own open questions | Four flagged in the draft: a distinct register for the terminal UI, how the French draft cites English rule ids, whether seven is the right number of laws, and whether "please" belongs in conversational agent messages [24] |

## Sources

Paths under `docs/research/` and `docs/adr/` are in the owner's MISTTy lab repo (cli-lab, at tag `mistty-2.x-freeze` where marked), which is not public; every other path is in the hub repo at commit `a1395ca`. Nine of the 29 sources below sit in that repo, so a public reader can check the hub side of every claim and must take the lab side on the page's word.

1. hub `README.md`, sections "Plugins" and "How the plugins work"
2. hub `AGENTS.md`, section "Rules"
3. `plugins/python/mistty-style/README.md`
4. `plugins/python/mistty-style/EXAMPLES.md`, "The demo" and "Why it works this way"
5. `plugins/python/mistty-style/plugin.json`
6. `plugins/python/mistty-style/ai.mistral.vibe/hooks.toml`
7. `plugins/python/mistty-style/hooks/style_reminder.py`
8. `plugins/python/mistty-style/ai.mistral.vibe/knowledge/voice/KNOWLEDGE.md`
9. `plugins/python/mistty-style/ai.mistral.vibe/icon.json`
10. `plugins/python/mistty-style/_shared/vibe_hook.py`
11. `plugins/python/mistty-style/tests/test_fixtures.py`
12. `plugins/fixtures/mistty-style/`, five fixtures
13. `plugins/javascript/mistty-style/plugin.json`
14. `plugins/javascript/mistty-style/README.md`
15. `plugins/javascript/mistty-style/constants/reminder.ts`
16. `plugins/javascript/mistty-style/hooks/style-reminder.ts`
17. `plugins/javascript/mistty-style/tests/`, `fixtures.test.ts` and `reminder.test.ts`
18. hub `scripts/build.py`, `vendor_shared` and `twin_problems`
19. hub `scripts/install.py`, module docstring and `install()`
20. hub git history: commits 3eaa8d0 (2026-12-01) and 4dd0181 (2026-12-04)
21. lab `vibe/core/system_prompt.py`, lines 394-425, tag `mistty-2.x-freeze`
22. lab `vibe/core/prompts/attention-kind.md`, tag `mistty-2.x-freeze`
23. lab `vibe/core/tone/_markers.py`
24. lab `docs/style-guide.md`
25. lab `docs/research/agent-tone-survey.md`, sections 1, 2, 5, 6, 7, 8, 9, 10 and 11
26. lab `docs/research/mistty-hub-catalog.md`, TL;DR, sections 6, 7 and 8
27. lab `docs/research/plugin-hub-plan.md`, TL;DR, sections 3, 4 and 5
28. lab `docs/research/vibe-3.1.4-hook-probe.md`, verdict, checks and surprises
29. lab `docs/adr/0028-enforcement-verdicts.md`, "Decision" and "Rationale"
