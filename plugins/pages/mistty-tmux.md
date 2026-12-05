# mistty-tmux

mistty-tmux is a plugin for Vibe, the Mistral coding agent CLI. It shows what the session inside a tmux pane is doing on that pane's border: `working` while a turn runs, `blocked` while an approval or a question waits, `idle` when the turn ends, cleared when the session exits. tmux is a terminal multiplexer: one terminal rectangle, a pane, per program, each with a border strip tmux can label. Official Vibe reports nothing to a supervising pane. The plugin is homemade because the author works in tmux, the sibling herdr plugin speaks a different pane runner's contract, and the same three states were one small hook away [1].

## Why it exists

The plugin issue states the gap: "mistty-herdr tells a herdr pane whether the session is working, blocked or idle; tmux users get nothing." (section Why) [1] The ask that started the plugin, quoted in the issue's notes: "I switched to herdr back then but went back to tmux, it's just simpler for me" (section Notes) [1]. herdr exists, but the author's daily driver is tmux, so the same three states had to reach the pane border. Both quotes come from the private build tracker, so they cannot be opened from here; the hook's own code is the checkable evidence for the rest of this page.

A second rule shapes everything: a pane update must never fail a turn. The hook's own docstring: "Any failure exits 0 with empty stdout, so a pane update can never disturb a turn." (module docstring) [9]

## What it does

Four hook bindings run one 169-line script. The script sets two pane options (a pane option is a value stored on one pane, readable in the border's format string; tmux marks user-set options with a leading `@`): `@mistty_state` holds `working`, `blocked` or `idle`; `@mistty_resume` holds `vibe --resume <session id>`, the command that reopens the session. The user sees the change only where their own `pane-border-format` prints the option; the plugin ships a two-line snippet for `~/.tmux.conf`. Outside tmux (no `TMUX` or `TMUX_PANE` in the environment) every hook exits before any tmux call, and a subagent never writes the pane. [6] [8] [9]

Worked example. First, the plugin's own live demo, verbatim from EXAMPLES.md (a real session on a real server; `%22` is tmux's name for that pane): [7]

```text
$ tmux show-options -p -v -t %22 '@mistty_state'
idle
> Count the words in style.md if it exists, else say none.
$ tmux show-options -p -v -t %22 '@mistty_state'   # mid-turn
working
  style.md has 23 words. Counted with wc -w in the project directory.
$ tmux show-options -p -v -t %22 '@mistty_state'   # after the answer
idle
```

Second, the same five events re-run while researching this page against the real Python hook (worker's own probe, `VIBE_HOME` pointed at a temp folder, a stub `tmux` on the PATH recording its arguments, `TMUX_PANE=%7`; the real tmux server never contacted):

```text
--- 1. pre_agent ---            tmux calls: set-option -p -t %7 @mistty_state working; set-option -p -t %7 @mistty_resume vibe --resume <id>
--- 2. notification approval_requested ---  set-option -p -t %7 @mistty_state blocked
--- 3. post_tool while blocked ---          set-option -p -t %7 @mistty_state working
--- 4. notification turn_completed ---      set-option -p -t %7 @mistty_state idle
--- 5. session_end reason exit ---          set-option -p -u -t %7 @mistty_state; set-option -p -u -t %7 @mistty_resume
```

What it costs: one `tmux` subprocess per hook event, capped at 3 seconds and silenced on failure; no config file, no model call, no daemon. The hub's own row promises exactly this much: "Shows the session state in the tmux pane border". [9] [17]

## How it works

```mermaid
flowchart TD
  E["A Vibe session inside tmux"] --> G{"TMUX and TMUX_PANE set?"}
  G -- "no" --> X["exit, no tmux call"]
  G -- "yes" --> R{"event parses, and<br/>parent_session_id is empty?"}
  R -- "no" --> X
  R -- "yes" --> H{"hook_event_name"}
  H -- "pre_agent" --> W["set @mistty_state working<br/>set @mistty_resume vibe --resume id"]
  H -- "notification approval_requested<br/>or question_asked" --> B["set @mistty_state blocked"]
  H -- "notification turn_completed<br/>or turn_failed" --> I["set @mistty_state idle"]
  H -- "post_tool" --> P{"state was blocked?"}
  P -- "yes" --> W2["set @mistty_state working"]
  P -- "no" --> X2["nothing"]
  H -- "session_end reason exit" --> C["unset both options"]
  H -- "any other event or type" --> X2
  W --> T["tmux set-option -p -t PANE name value"]
  B --> T
  I --> T
  W2 --> T
  C --> T2["tmux set-option -p -u -t PANE name"]
  T --> S["save the pane's state file"]
  T2 --> S
```

### The four bindings

One script, `hooks/tmux_state.py`, on four events: `tmux-working` on `pre_agent`, `tmux-resumed` on `post_tool`, `tmux-notification` on `notification`, `tmux-clear` on `session_end`, each with an 8 second timeout and no `match` key, so every event of that type reaches the script and the script decides. There is no `mcp.json`, no `bin/`, no `skills/` and no knowledge folder in either twin: nothing here is model-facing, because there are no model-facing tools. [8] [10]

### The guard stage

The hook returns before reading stdin when either `TMUX` or `TMUX_PANE` is missing, so a session outside tmux costs one process start and no `tmux` call. It then returns on unparseable stdin, on a non-object event, and on any event that carries a `parent_session_id` (a root session is the session the user started; a subagent is a session Vibe starts inside it, and its event carries the parent's session id). That last test is what keeps a subagent out of the pane: the child's turns end inside the parent's turn, so a child writing `idle` would clear the border while the parent still works. [9] [7]

### The dispatch and call stages

The event name indexes a four-entry handler table; an unknown name returns with no call. Each handler returns whether anything changed, and the state file is written only when it did. Every tmux call is the `tmux` binary with an argument list, no shell, stdin from `/dev/null`, output discarded, and a 3 second timeout; every error is swallowed. Setting writes `@mistty_state <value>` on the pane, and clearing writes `-u` on both options. [9]

### Decision logic

| Event | Condition | Effect |
| --- | --- | --- |
| `pre_agent` | always, in a root session | `@mistty_state working`; `@mistty_resume vibe --resume <id>` when the session id is safe |
| `notification` | type is `approval_requested` or `question_asked` | `@mistty_state blocked` |
| `notification` | type is `turn_completed` or `turn_failed` | `@mistty_state idle` |
| `post_tool` | the stored status is `blocked` | `@mistty_state working` |
| `session_end` | reason is exactly `exit` | unset both options, drop the stored status |
| anything else | n/a | no call, no write |

[9]

Why blocked needs a second sign. `post_tool` is the only proof that an approval or a question was answered: the tool ran. So the handler reads the stored status first and returns without a call unless it is `blocked`, which keeps every ordinary tool call from writing the pane twice. [9]

The resume value. `@mistty_resume` is written only when the session id matches `^[A-Za-z0-9._-]+$`, so a crafted id cannot smuggle shell text into the border or into a later `vibe --resume` line. Nothing in the plugin reads it back: the hook names the option twice, once to set it and once to unset it, and no other line touches it; the border snippet prints `@mistty_state` alone, so the resume option is there for the user: read it with `tmux show-options -p -v -t <pane> '@mistty_resume'` and run the command by hand, the way the demo reads the state option. [9] [6] [7]

The numbers. A tmux call may run 3 seconds. The hook itself may run 8 seconds before Vibe stops waiting. There are four handlers, three state words, two notification types that block, two that go idle, and one session-end reason that clears. [9] [8]

Fail-open, without exception. Every error path ends with exit 0 and empty stdout: a missing `tmux` binary, a tmux that exits non-zero, a tmux that hangs past 3 seconds, a state file that will not parse, or an exception anywhere in the script, which is caught in the outermost try block and printed to stderr. A pane update can never fail a turn. [9]

What a subagent sees: nothing from this plugin. The rule is about the report, not about the child: a child's `idle` would otherwise overwrite the parent's `working`. Note the difference from the sibling: herdr reports a subagent's approval or question as blocked in any session; tmux's guard sits before the handlers, so a child's approval never blocks the pane. [9] [15]

The sibling. mistty-herdr binds the same four events with the same three states and the same pane-keyed state file, and reports through `herdr pane report-agent` instead of a pane option. Where herdr needs a herdr pane, tmux needs only a pane option. The two budgets differ, 8 seconds here and 5 in the sibling, and no file in the hub says why, checked in the hub rules, both plugins' docs and both `hooks.toml` files. [15] [8] [9]

### State

tmux names each pane with a `%` and a number, `%22` in the live demo and `%7` in the probe. The plugin uses that id twice: as the target of every option call, and, with unsafe characters replaced, as the state file name. So one JSON file per tmux pane (the fixtures live in `plugins/fixtures/mistty-tmux/` [13]): two sessions in different panes keep separate records, and two sessions in one pane share one. [9]

```text
$VIBE_HOME/mistty-hub/mistty-tmux/
└── <pane id, unsafe characters as _>.json     so %7 becomes _7.json
      { "status": "working" }
      or {} after a session end
```

The file exists only to answer one question on the next `post_tool`: was the pane blocked. A missing or damaged file reads as `{}`, which means not blocked. Writes go to a `.tmp` file and are renamed into place, so a reader never sees half a file. Nothing prunes the folder, so one file per pane accumulates. [9]

### Configuration

No config file. The knobs are the environment tmux itself provides, one path variable, and the user's own format string. [9] [6]

| Knob | Default | Effect |
| --- | --- | --- |
| `TMUX` | set by tmux inside a session | Absent means the hook returns at once |
| `TMUX_PANE` | set by tmux inside a pane | Names the pane every option call targets |
| `VIBE_HOME` | `~/.vibe` | Moves the state folder |
| `@mistty_state` | unset | The value the border shows |
| `@mistty_resume` | unset | `vibe --resume <id>` for a reopen |
| The border format | nothing shown | The user's `pane-border-format`, not the plugin's |
| The tmux call timeout | 3 s | Fixed in code |
| The hook timeout | 8 s | Editable only in the installed `hooks.toml` |
| `python3` on the PATH | required | Runs all four bindings |
| `tmux` on the PATH | required | Every option call |

Settings that do not exist: a fourth state word, a per-session option name, a switch to stop reporting in one pane, a list of notification types, a knob for the state folder inside `VIBE_HOME`, or a way to make the plugin draw the border itself. [9] [6]

### The twins

A JavaScript twin (a second implementation of the same plugin, written in another language) lives under `plugins/javascript/mistty-tmux/`, with the same manifest name and `toolNamespace` (the manifest field that prefixes the plugin's tools) and the same four bindings with `node` in place of `python3`. [14] [10]

| Aspect | Python | JavaScript |
| --- | --- | --- |
| Entry | `hooks/tmux_state.py`, 169 lines, handlers and guards in one file | `hooks/tmux-state.ts`, 68 lines, which calls into `lib/tmux.ts` [14] |
| Handlers | Four functions and a dict | Four closures and a record [14] |
| Timeout | `TMUX_TIMEOUT_S` 3 | `TMUX_TIMEOUT_MS` 3000 [14] |
| Session-id test | The same regex, compiled | The same regex as a constant [14] |
| State file | `.tmp` then rename | `writeFileSync` in place, not atomic [14] |
| Load | Any JSON object, other keys kept | Only a string `status` is kept, everything else dropped [14] |
| tmux call | `subprocess.run` with a 3 s timeout, all errors suppressed | `spawnSync` with the same timeout and stdio ignored [14] |
| Envelope | Traceback to stderr, exit 0 | Swallowed catch, exit 0 [14] |
| Node floor | not applicable | The README requires Node 26.13.1, and the entry ships no check for it [14] |
| Tests | 17 fixture cases | 17, the same files [14] [11] [12] |

The two differences that matter are both invisible from outside. The Node twin writes the state file in place, so a crash mid-write can leave a truncated file that the next read treats as `{}`. And the Node twin's loader normalises to one key, which is harmless today because `status` is the only key either twin writes. [14]

## Why a homemade plugin

What existed, and what each lacked:

| What | Where | What it had | What it lacked | Measured or described |
| --- | --- | --- | --- | --- |
| The 2.x herdr service (2.x is the author's earlier product; its code and docs live in a private lab repo, quoted here because they are not public) | the lab's `vibe/app_server/_herdr.py`, 259 lines | working, blocked and idle reported to a herdr pane; a coalescing queue (one that merges pending reports into the latest state) with best-effort ordering (a sequence number on each report, but no promise to apply them in order) | A herdr pane, not a tmux border; the catalog's own cost line: "needs `herdr` on PATH" | Described [2] [4] |
| mistty-herdr, the hub sibling | hub `plugins/python/mistty-herdr/` | The same three states, reported to a herdr pane through `herdr pane report-agent` | Nothing for a tmux border; the plugin the author does not run daily | Described [1] |
| The themes shipped in the author's fork | the lab's theme plan, §5, route A | The fork carries the theme rows | The fork, not the official binary the author now runs | Described [18] |
| A theme set through config on official Vibe | the lab's theme plan, §5, route C | One config line | Theme only; no built-in reports session state anywhere | Described [18] |
| The day 0 hook probe (a measurement run before any code, driving official Vibe and logging what happens) | the lab's probe log | Measured `pre_tool` (the hook type that runs during a tool call) and `post_agent` (the hook type that runs after a model turn) in main and subagent turns | Says nothing about `notification` or `session_end` (hook types for user-facing messages and session exit); the tmux plugin binds those two unverified by any probe | Measured for two hook types, described for the other two [3] |

The constraints that ruled out the alternatives: [5]

| Constraint | Stated where | How it shaped the plugin |
| --- | --- | --- |
| tmux users get nothing from official Vibe or from mistty-herdr | the plugin issue's Why | A new plugin, the second consumer of the pane-state idea |
| Hook scripts use the Python 3.12 standard library only | hub `AGENTS.md` rules | tmux_state.py imports only the standard library, and reads stdin itself |
| One feature per plugin | hub `AGENTS.md` rules | The plugin writes two pane options and nothing else; no theme, no gate, no second feature |
| State that outlives a session goes in `~/.vibe/mistty-hub/<plugin>/` | hub `AGENTS.md` rules | One small state file per pane under `~/.vibe/mistty-hub/mistty-tmux/`; `VIBE_HOME` moves the base, and `~/.vibe` is its default |
| A pane update must never fail a turn | the hook's docstring | Every failure exits 0 with empty stdout; the tmux call itself has a timeout |
| The plugins make no model calls of their own | the lab's port plan risk table | The hook decides from the event and the environment; the plugin ships no model call |

What the plugin chose on purpose, and the finding behind each: [1] [6] [7] [9]

| Choice | The finding or issue behind it |
| --- | --- |
| Two pane options, `@mistty_state` and `@mistty_resume`, instead of drawing the border | The user's own `pane-border-format` decides what the border looks like; the plugin only sets the values |
| The same four hook events as mistty-herdr | The plugin issue lists them: working while a turn runs, blocked (waiting on an approval or a question), idle at the turn's end, cleared at session end |
| Outside tmux, every hook exits before any tmux call | The plugin issue's What; pinned by guard fixtures |
| Only a root session moves the pane; a subagent never writes it, so unlike herdr a subagent's approval never blocks the pane | The plugin issue's What; enforced before the handler dispatch |
| Blocked clears only when a tool runs again | "The only sign an approval or question was answered: the tool ran" |
| The spawn timeout is 3 seconds, raised from 1 (the spawn is the tmux subprocess the hook starts and waits for) | Reports dropped on a busy machine; fixed in both plugins [19] |
| State in a per-pane file, tmp then rename | The hook is a fresh process each call and needs the pane's last status on disk |
| Fixtures run both twins through a stub `tmux` that records argv | No real tmux server is ever contacted; the stub records argv to a log file |

The hook budget is 8 seconds [8], while the spawn timeout inside the hook is 3 seconds [9]; no source states why the budget is 8.

## How it was built

The build tracker's tmux issues, pulled 2026-12-04; dates are the issues' created and completed dates. [1]

| Date | What | Evidence |
| --- | --- | --- |
| 2026-11-24 | The herdr plan demoted herdr: three hours, no more work that week, the owner does not run herdr daily | [19] |
| 2026-11-26 | The tmux plugin asked for and filed: same states as herdr, in the pane border | [1] |
| 2026-11-26 | The Python plugin shipped: four bindings, one script, the state machine | hub commit b99c65f [16] |
| 2026-11-26 | The trademark notice added to the README like the other plugins | hub commit 4f3ba44 [16] |
| 2026-11-27 | The live-demo example added | hub commit cd08219 [16] |
| 2026-11-28 to 11-29 | The busy-machine fix: reports dropped when a spawn passed 1 second; the timeout rose to 3 seconds in both plugins, herdr and tmux | hub commit cd6074a [16] [19] |
| 2026-11-30 | The plugin issue completed, both twins answering every fixture | [1] |
| 2026-12-01 | The public main planted (the plant: the first commit that put the public tree in place) at tag hub-v0.1.0 | hub commit 3eaa8d0 [16] |
| 2026-12-04 | The manifest gained a display name and icon so Vibe's plugin list shows the plugin | hub commit 4dd0181 [16] |

The four build commits (b99c65f, 4f3ba44, cd08219, cd6074a) are older than the plant and sit outside the planted history; the shas still resolve. [16]

## Limits and what is still open

| Limit | Why |
| --- | --- |
| A killed session leaves its last word on the border | Only `session_end` with reason `exit` clears the options; "unsets both when the session ends" holds only for a clean quit [9] |
| Any other session-end reason is ignored | `crash`, `error` and every other value return without a call; the probe's case F shows it [9] |
| `blocked` needs a notification the plugin knows | Only `approval_requested` and `question_asked` set it; a new notification type reports nothing [9] |
| `idle` needs `turn_completed` or `turn_failed` | If neither arrives, the border keeps `working`; the README's one-line summary hides this gap [9] [6] |
| Subagent activity is invisible | Every child event returns at the parent check, so a long child turn looks like a working parent [9] |
| Two sessions in one pane share one state file | The key is the pane id, not the session [9] |
| The pane id is sanitised, so the option is per pane only | `%7` becomes `_7.json`, and the option lives on that pane, not the window or the server [9] |
| It cannot draw anything itself | The user's `pane-border-format` decides what appears, and with no format the state is invisible [6] |
| A failed tmux call is silent | Errors are swallowed by design, so the border simply does not change [9] |
| A stale file can make the next tool call look like a resume | A `post_tool` after a leftover `blocked` writes `working` even if nothing was blocked this turn [9] |
| The hook path is unquoted in `hooks.toml` | `python3 ${PLUGIN_ROOT}/hooks/tmux_state.py` breaks if the install path holds a space, where the other plugins quote the path [8] |
| The Node twin requires a Node floor it does not check | Below 26.13.1 the entry fails before any guard; nothing converts that into a silent exit [14] |
| Nothing prunes the state folder | One file per pane accumulates [9] |

Needs tmux 3.1 or newer, per the README: not verifiable from this repo; the machine this page ran on has tmux 3.7c and the snippet works there, so the floor stays the author's claim. [6]

Open items: a subagent's approval never blocks the tmux pane, and no source records whether the difference from herdr is deliberate; the hook budget is fixed in code, and the busy-machine fix chose to raise the limit rather than make it configurable; the live `tmux.conf` snippet check is the issue's done-when, the issue is Done, and the check result is not recorded here; this reasoning page is the tracker's open item. [1] [19]

## Sources

Paths under `docs/` and `vibe/` are in the author's private lab repo (MISTTy, the author's earlier product). Every other path is in the hub repo (the plugin catalog this page ships from). The build tracker and the probe log are private; they are cited for issue quotes and dates only.

1. the build tracker, private; not public, cited for issue quotes and dates only
2. docs/research/mistty-hub-catalog.md, row 23
3. docs/research/vibe-3.1.4-hook-probe.md
4. vibe/app_server/_herdr.py (the 2.x herdr service, lab)
5. AGENTS.md (hub root), the plugin rules
6. plugins/python/mistty-tmux/README.md
7. plugins/python/mistty-tmux/EXAMPLES.md
8. plugins/python/mistty-tmux/ai.mistral.vibe/hooks.toml
9. plugins/python/mistty-tmux/hooks/tmux_state.py
10. plugins/python/mistty-tmux/plugin.json
11. plugins/python/mistty-tmux/tests/test_fixtures.py
12. plugins/fixtures/mistty-tmux/
13. plugins/fixtures/mistty-tmux/ (the shared fixture files both runners read)
14. plugins/javascript/mistty-tmux/ (README, hooks, lib, constants, tests)
15. plugins/python/mistty-herdr/ (the sibling: ai.mistral.vibe/hooks.toml, hooks/herdr_report.py)
16. hub git history: commits b99c65f (2026-11-26), 4f3ba44 (2026-11-26), cd08219 (2026-11-27), cd6074a (2026-11-29), 3eaa8d0 (2026-12-01), 4dd0181 (2026-12-04)
17. README.md (hub root), line 23, the mistty-tmux row
18. docs/research/vibe-theme-plan.md, §5 (the lab theme plan)
19. docs/research/plugin-hub-plan.md, step 2 (the herdr schedule)
