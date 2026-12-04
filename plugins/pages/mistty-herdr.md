# mistty-herdr

mistty-herdr is a plugin for Vibe, the Mistral coding agent CLI. It tells a herdr pane what the Vibe session inside it is doing: `working` while a turn runs, `blocked` while an approval or a question waits, `idle` when the turn ends, and released when the session exits. herdr is the owner's (the project author's) pane runner: it starts one terminal pane per session and draws the state of the agent inside it. Official Vibe reports nothing to such a pane. The plugin is homemade because Vibe has no hook that speaks herdr's contract (a hook: a script Vibe runs at a named moment), and the author's earlier 2.x service already did [1] [4].

## Why it exists

A pane that supervises coding sessions needs to know what each agent is doing. The port issue states the gap: "A herdr pane should show whether the agent is working, blocked or idle. Official Vibe does not report this." (the build tracker, private) [1] [2]

The second failure is quieter: a report that misbehaves must not cost the turn. A report is the one call the hook makes to herdr: the state word, a sequence number, and the resume argv (the command that reopens the session). The hook's own rule: "A report must never disturb a turn: every failure exits 0 with empty stdout." (module docstring) [6] A third failure is a pane left holding a finished session: the pane keeps showing a session the user already quit, which is why the plugin releases it on exit with the contract call `herdr pane release-agent`. [6]

What it costs: one short-lived process per hook event, a 3 second cap on the herdr call inside a 5 second hook budget, and one small state file per pane that is never deleted. It adds nothing to a turn's output and makes no network call of its own. [9] [10]

## What it does

Four Vibe hook events drive one 217-line script. A turn starts, the pane reads working. An approval request or a question arrives, the pane reads blocked, and the hook passes Vibe's message to herdr with `--message`, so the pane can show it. The turn ends, the pane reads idle. The user quits, the pane is released, which clears the agent it was showing. Outside a herdr pane every hook returns before it does anything. [6] [9] [10]

Worked example, from EXAMPLES.md (the report contract lines; the source presents the variables as set inside a real herdr pane, and the fixtures (a fixture: a recorded input with the expected calls) pin the same argument lists): [7]

```text
herdr pane report-agent pane-1 --source mistty --agent vibe --state working --seq 7 --agent-session-id s1 -- vibe --resume s1
herdr pane report-agent pane-1 --source mistty --agent vibe --state blocked  --seq 8 --message "Allow the write?"
herdr pane release-agent   pane-1 --source mistty --agent vibe --seq 9
```

One number in that listing is illustrative, not real: `--seq` is the wall clock in milliseconds, so a live value has about 13 digits, and the fixtures mask it as `<seq>` because two runs never agree. [7] [10]

The same flow, re-run while researching this page against the real Python hook (worker's own probe, `VIBE_HOME` pointed at a temp folder, a stub herdr recording each call): with `HERDR_ENV=1` and no pane variables, the hook exits 0 and calls nothing; with the three variables set, the five events produce the working, blocked, working, idle and release calls above, and the state file ends holding the release call's seq alone. [7]

## How it works

```mermaid
flowchart TD
    V["Vibe fires a hook event"] --> B1["herdr-working: pre_agent"]
    V --> B2["herdr-resumed: post_tool"]
    V --> B3["herdr-notification: notification"]
    V --> B4["herdr-release: session_end"]
    B1 --> S["python3 hooks/herdr_report.py"]
    B2 --> S
    B3 --> S
    B4 --> S
    S --> G{"HERDR_ENV is 1 and HERDR_BIN_PATH and HERDR_PANE_ID are set?"}
    G -- "no" --> X["exit 0, no output, no call"]
    G -- "yes" --> P["read the event, load the pane state file"]
    P --> D{"which event"}
    D -- "pre_agent" --> D1{"root session?"}
    D -- "post_tool" --> D2{"stored status is blocked?"}
    D -- "notification" --> D3{"which notification type"}
    D -- "session_end" --> D4{"root session and reason exit?"}
    D1 -- "yes" --> C1["report-agent working plus resume argument"]
    D1 -- "no" --> X
    D2 -- "yes" --> C2["report-agent working"]
    D2 -- "no" --> X
    D3 -- "approval_requested or question_asked" --> C3["report-agent blocked with the message"]
    D3 -- "turn_completed or turn_failed, root" --> C4["report-agent idle"]
    D3 -- "anything else" --> X
    D4 -- "yes" --> C5["release-agent"]
    D4 -- "no" --> X
    C1 --> W["save the state file"]
    C2 --> W
    C3 --> W
    C4 --> W
    C5 --> W
```

### The four bindings

Four hook bindings, one script, no `match` key on any of them, so every event of that type reaches the script and the script decides: `herdr-working` on `pre_agent`, `herdr-resumed` on `post_tool`, `herdr-notification` on `notification`, `herdr-release` on `session_end`, each with a 5 second timeout. There is nothing else to bind: no skills folder, no MCP server, no CLI entry; the plugin is the four hooks, the script, the icon and the docs. [9] [11]

### Stage 1: the guard

`main()` reads three environment variables before anything else. `HERDR_ENV` must equal the exact string `1`. `HERDR_BIN_PATH` and `HERDR_PANE_ID` must both be non-empty. Any miss returns without a call, without a state write and without output. The rest of the file runs only inside a pane. [10]

### Stage 2: the event

The script reads stdin and parses it once into an `Event` record with six fields: event name, session id, whether this is a root session, notification type, message, and end reason. Invalid JSON or a non-object payload returns at once, as does an event name outside the four known ones. [10]

### Stage 3: state in, call out

The pane's state file is loaded, one handler runs, and the file is saved only when the handler says it made a call. The handler table maps the four event names to four functions. [10]

### Stage 4: the herdr call

`report()` builds the argument list in a fixed order: binary, `pane`, `report-agent`, pane id, `--source mistty`, `--agent vibe`, `--state <state>`, `--seq <number>`, then optional `--message`, then optional `--agent-session-id` with the resume argument after a bare `--`. `release()` builds `pane release-agent` with the same source, agent and seq. Both hand the list to `subprocess.run` with no shell, all three streams on DEVNULL, a 3 second timeout and `check=False`. [10]

### Stage 5: the save

The state is written to a temporary file and then renamed over the real one, so a half-written file is impossible. [10]

### Decision logic

Seven choices decide what the pane sees.

Root only, almost everywhere. `is_root` is true when the event carries no `parent_session_id` (a root session is the session the user started; a subagent is a session Vibe starts inside it, and its event carries the parent's session id). A subagent's `pre_agent` returns without a call, so a child turn never flips the pane to working; a subagent's `session_end` never releases the pane; a subagent's `turn_completed` is ignored too. The one exception is the blocked state: a subagent's approval request or question is reported, because it blocks the same user just as much as the root's. [10]

Blocked, then working again only on a tool call. `post_tool` does one job: if the stored status is `blocked`, report `working`; otherwise do nothing. A tool that ran is the only proof an approval or a question was answered. A refused approval produces no tool call, so the pane keeps saying blocked until the turn ends. [10]

Four notification types. `approval_requested` and `question_asked` report `blocked` and pass Vibe's own message text through `--message`. `turn_completed` and `turn_failed` report `idle`, root only. Any other notification type does nothing. An absent message is not an error: the fixture with no message expects the call without `--message`. [10] [13]

Release only on a clean exit. `session_end` releases only when the reason is exactly `exit`. Any other reason, a timeout for instance, leaves the pane holding the agent. That is the crash gap in one line: only a graceful exit releases. [8] [10]

Sequences. `--seq` takes the larger of "last stored seq plus one" and the current time in whole milliseconds. After a restart the clock alone keeps it rising. A new pane starts at 1 only if its state file is missing and the clock reads zero, which never happens. [10]

Fail-open, twice over. Nothing in the script can fail a turn. The spawn sits inside a suppress for `OSError` and `SubprocessError`. State reads degrade to an empty record. A damaged state file is treated as empty and rewritten, which a fixture pins. State writes swallow `OSError`. The outermost `try` prints a traceback to stderr and still exits 0. [10] [13]

The 3 second limit. The spawn gets 3 seconds, inside a 5 second hook budget. That leaves 2 seconds of margin, so a hung herdr cannot hold a turn past its budget. No file in the hub records why the limit is 3 seconds; the code only names the constant. [9] [10]

### State

One JSON file per pane, keyed by the pane id, under the hub's shared state folder (the hub: this plugin catalog's repo; `~/.vibe/mistty-hub` is the folder the hub's plugins keep state in, and this plugin owns only its `herdr/` subfolder). The base is `$VIBE_HOME` when set, else `~/.vibe`. The pane id is made file safe by replacing every character outside `A-Za-z0-9._-` with an underscore. [10]

```text
$VIBE_HOME (default ~/.vibe)/
└── mistty-hub/
    └── herdr/
        ├── pane-1.json          pane-1, holding {"seq": 1796405207282, "resume_session_id": "s1", "status": "idle"}
        └── pane-_3.json         pane id "pane:%3", with the colon replaced by an underscore
```

The body is `json.dumps` of three keys, in the order they were first set: `seq`, `resume_session_id`, `status`. [10] [13]

| Scope | What it holds | Survives a restart |
| --- | --- | --- |
| Per pane | `seq`, `status`, and the session id already advertised | Yes, the file is the only memory |
| Per session | Nothing of its own: the session id sits in the pane's file | Only while the pane exists |
| Per repo | Nothing | Not applicable |
| Global | Nothing | Not applicable |

Two consequences. No file is ever deleted, so one file accumulates per pane id for the life of the machine; the folder holds a few hundred bytes each. And the resume argument is advertised once per session id, so `resume_session_id` is what stops every later turn from repeating it. [10]

The plugin does not use `${PLUGIN_DATA}`. Since Vibe 3.2.0 that folder belongs to the installed plugin, not to a session, so it cannot hold per-pane state that must survive sessions. [5] [10]

### Configuration

There is no config file and no settings block. Four environment variables are the whole surface, and the script reads each of them exactly once. [10]

| Variable | Read by | Default | Effect when unset |
| --- | --- | --- | --- |
| `HERDR_ENV` | `main()` | none | Anything but `1` silences the plugin |
| `HERDR_BIN_PATH` | `main()` | none | Silence; the hook never searches `PATH` for herdr |
| `HERDR_PANE_ID` | `main()` | none | Silence |
| `VIBE_HOME` | `state_file()` | `~/.vibe` | State goes under `~/.vibe/mistty-hub/herdr/` |

`HERDR_STUB_LOG` is a fifth name, read only by the test stub. The three `HERDR_*` values are set by herdr for the program it starts in a pane; the plugin's own documents say so, and no file in the hub defines them. [7] [6]

Two limits are also fixed in code rather than configured: the 3 second spawn timeout and the 5 second hook budget. `python3` must be on the `PATH`, since the binding names it directly. [9] [10]

This plugin is the herdr sibling of mistty-tmux: same three states, same four moments, different output. tmux writes two pane options, `@mistty_state` and `@mistty_resume`, through the `tmux` binary. herdr takes a report call with a state, a sequence and a resume command. They are separate plugins with separate names, and both bind the same four events for the same three words. [15] [10]

### The twins

Both twins ship: `plugins/python/mistty-herdr/` and `plugins/javascript/mistty-herdr/`. Same plugin `name`, same `toolNamespace` `mistty_herdr` (the manifest field that prefixes the plugin's tools), so installing one replaces the other. [11] [14]

| Aspect | Python | JavaScript |
| --- | --- | --- |
| Bindings | Four, one script, timeouts 5 s | Four, one script, timeouts 5 s [14] |
| Layout | One 217 line hook plus vendored `_shared/` | `hooks/` entry, then `lib/`, `utils/`, `constants/`, `types/` [14] |
| Decision code | Handlers mutate the state and run herdr | `handle()` returns the argument list and never runs it [14] |
| Clock | `time.time_ns()` read inside `next_seq` | the wall clock passed in as a parameter [14] |
| State file bytes | `json.dumps` defaults | `dumpState` reproduces Python's separators and ASCII escapes [14] |
| Tests | 22 fixture tests | 22 fixture tests plus 11 unit tests [14] |

The twins agree on every decision. The four handlers, the root-only rule, the blocked-to-working rule, the four notification types, the exit-only release and the resume-once rule are line for line the same. Both read the same fixtures from `plugins/fixtures/mistty-herdr/`. Both exit 0 on every path. [14] [12] [13]

The differences are structural, not behavioural. The Python hook is one file; the twin splits the same logic across five layers, so its decision path can be tested without spawning a process. Both trees also carry a vendored copy (copied in by the build) of the shared layer, which `build.py` gives every plugin that has hooks. The twin uses one module of it: `_shared/vibe-hook.ts` supplies `readEvent` and the raw event type. The other five modules in its `_shared/` are imported by nothing in the twin. The Python plugin goes further and imports none of its copy: `_shared/vibe_hook.py`, `_shared/edit_detect.py` and `_shared/shell_policy.py` are all unused, and the hook's own imports are all standard library. [16] [14] [10]

## Why a homemade plugin

What existed, and what each lacked:

| What | Where | What it had | What it lacked | Measured or described |
| --- | --- | --- | --- | --- |
| The 2.x herdr service (the owner's previous, pre-plugin setup, frozen at the lab tag mistty-2.x-freeze) | the lab's `vibe/app_server/_herdr.py`, 259 lines | The herdr 0.9.5 self-report contract: working, idle, blocked, resume argv, release on quit; a coalescing queue (one that merges pending reports into the latest state) with best-effort ordering (a sequence number on each report, but no promise to apply them in order) | Lives in the 2.x app server; the coalescing queue did not port | Described; the contract lines carried over [4] [1] |
| Official Vibe 3.1.4 | the day 0 probe (a measurement run before any code, driving Vibe 3.1.4 and logging what happens) | Hook types exist for the needed moments | Nothing reports agent state to a pane | Measured for `pre_tool` and `post_agent` only. The four events this plugin uses come from its hooks.toml; the live pane run of 2026-11-30 exercised the working, idle and outside-pane paths, and blocked and release rest on the fixtures, not the day 0 probe [3] [9] [13] |
| mistty-tmux, the sibling plugin | hub `plugins/python/mistty-tmux/` | The same three states, written as tmux pane options | Speaks tmux, not the herdr pane contract; the owner runs tmux today | Described; the choice is recorded in the tracker: "I switched to herdr back then but went back to tmux, it's just simpler for me" [1] [15] |

The constraints that ruled out the alternatives: [5]

| Constraint | Stated where | How it shaped the plugin |
| --- | --- | --- |
| Hook scripts use the Python 3.12 standard library only; Vibe runs them with the system `python3`, with no environment to install into | hub `AGENTS.md` rules | The hook is one stdlib script; it runs the binary named in `HERDR_BIN_PATH`, and never searches PATH for herdr |
| One feature per plugin | hub `AGENTS.md` rules | The pane report ships alone, without tmux, gates, checks or decisions |
| The plugins in this week make no model calls of their own | the lab's port plan risk table | The hook decides from the event and the environment, never from a model |
| Hooks run from a read-only pinned copy; the project folder comes from the event, not the process | hub `AGENTS.md` rules | The hook touches no project file; its state lives outside the plugin |
| State that outlives a session goes in `~/.vibe/mistty-hub/<plugin>/`; `PLUGIN_DATA` cannot hold per-pane state since Vibe 3.2.0 | hub `AGENTS.md` rules; the state docstring | One small state file per pane under `~/.vibe/mistty-hub/herdr/` |
| A report must never disturb a turn | the hook's docstring | Every failure exits 0 with empty stdout; the herdr call itself has a timeout |

What the plugin chose on purpose, and the finding behind each: [1] [2] [9] [10] [4]

| Choice | The finding or issue behind it |
| --- | --- |
| Four bindings, one script | The 2.x service's state machine, carried into the hub's hook events; the catalog planned three bindings, and the port grew a fourth, `post_tool` |
| Guards before any call: `HERDR_ENV=1`, `HERDR_BIN_PATH`, `HERDR_PANE_ID` all set, or the hook exits | Outside a herdr pane every hook exits at once; the live demo shows the path |
| Only a root session moves the pane between working and idle; a subagent's ask still blocks the pane | "subagent's turns end inside its parent's turn"; "A subagent's ask blocks the user as much as the root's" |
| The pane returns to working only when a tool runs again | "The only sign an approval or question was answered: the tool ran" |
| Release only on a root session's `exit` reason | Any other session_end reason is not a quit |
| Sequence numbers are time-based milliseconds | Time based, so they keep rising across sessions and restarts; the catalog keeps only best-effort ordering for the port |
| Resume argv carries a safe session id only: `^[A-Za-z0-9._-]+$`, because herdr rejects apostrophes or control characters | The 2.x service's same guard |
| The herdr spawn gets a 3 second timeout and its output is discarded | Raised from 1 second after reports dropped on busy machines |
| State written to a temporary file then renamed; a corrupt file loads as empty | A fresh process each call needs the pane's last report on disk |
| The vendored `_shared/edit_detect.py` and `_shared/shell_policy.py` ship in the folder but no hook imports them; `_shared/vibe_hook.py` is imported, for the event reader | Verified by grep; the build vendors each plugin's language tree into its `_shared/` [17] |

The hub port reports the agent name as `vibe`; the 2.x service reported `mistty`, and no source states why the name changed. The lab service sets `HERDR_AGENT = "mistty"` [4]; the hub plugin sets `AGENT = "vibe"` [10]. The report carries the agent name with `--agent`. No source in the hub says how herdr keys an agent.

## How it was built

The build tracker's herdr issues, pulled 2026-12-04; dates are the issues' created and completed dates. [1]

| Date | What | Evidence |
| --- | --- | --- |
| 2026-11-24 | The port filed: working, blocked or idle, release, from the 2.x service; three hours; the coalescing queue lost | tracker issue [1] |
| 2026-11-26 | The TypeScript twin filed and done the same day: the four hooks, fixtures through a stub herdr binary | tracker issue [1] |
| 2026-11-26 to 11-29 | Tests added: a stub herdr recording its calls, 22 tests; the issue asks each to fail on a wrong call, and its notes record that no mutation run was done | tracker issue; the runner is the plugin's tests folder [12] |
| 2026-11-28 to 11-29 | The busy-machine fix: reports dropped when a spawn passed 1 second; the timeout rose to 3 seconds in both plugins, herdr and tmux | tracker issue, shared with mistty-tmux [18] |
| 2026-11-30 | The port completed; live proof in a real pane: working during a turn, idle at its end, no-herdr runs clean. This is the run that shows the plugin working in a real pane | tracker issues [1] |
| 2026-12-01 | The public main is planted (the first commit that put the public tree in place) at tag hub-v0.1.0 | hub commit 3eaa8d0 [19] |
| 2026-12-02 | The stale per-session `PLUGIN_DATA` reason corrected, the same docstring correction as the other plugins that day | hub commit 7b104ed [19] |
| 2026-12-04 | `icon.json` and the `displayName` added so Vibe's plugin list shows the plugin | hub commit 4dd0181 [19] |

The schedule demoted this plugin deliberately: the plan's step 2 gives herdr three hours and "no more work this week", because the owner does not run herdr daily. [20]

## Limits and what is still open

| Limit | Why |
| --- | --- |
| Works only inside a herdr pane | Three environment variables must be present, else silence [10] |
| A refused approval keeps the pane blocked | Nothing clears `blocked` except a tool call or the next turn [10] |
| An interrupted turn keeps the pane working | The gaps doc records it, and no arm here handles an interrupt [8] [10] |
| A crash never releases the pane | Only `session_end` with reason `exit` releases [10] |
| The blocked subtitle is Vibe's text | The message field is passed through unchanged [10] |
| No queue, no retry, no ordering beyond `--seq` | One spawn per event, fire and forget, no result read [10] |
| A slow herdr loses the report silently | The 3 second timeout kills the spawn and the error is suppressed [10] |
| The state folder grows without bound | No deletion, no expiry, one file per pane id [10] |
| A pane id collision shares a file | Two panes whose ids differ only in unsafe characters map to one name [10] |
| The four notification type names are the plugin's reading | No file in the hub defines them; the sibling tmux plugin reads the same four [15] |

The tests prove the argument lists, not the pane. A real herdr binary is never run in the suite: the stub records what the hook asked for, and the assertions compare that. The tests were run green during this page assembly: 22 Python cases and 33 Node cases, counts from those runs. The issue asks that each test fail on a wrong call; its notes record that no mutation run (breaking the hook on purpose to see red) was done. [12] [1]

Open items: the coalescing queue is lost (the hook sends one best-effort call per event); the owner runs tmux, not herdr (the sibling plugin is the one in daily use); the agent name changed in the port, and no source states why. [1] [15]

## Sources

Paths under `docs/research/` and `docs/adr/` are in the owner's MISTTy lab repo, which is not public. Every other path is in the hub repo (the plugin catalog this page ships from). The build tracker and the day 0 probe log are private; they are cited for issue quotes and dates only.

1. the build tracker, private; not public, cited for issue quotes and dates only
2. docs/research/mistty-hub-catalog.md, row 23
3. docs/research/vibe-3.1.4-hook-probe.md
4. vibe/app_server/_herdr.py (the 2.x herdr service, lab)
5. AGENTS.md (hub root), the plugin rules
6. plugins/python/mistty-herdr/README.md
7. plugins/python/mistty-herdr/EXAMPLES.md
8. plugins/python/mistty-herdr/GAPS.md
9. plugins/python/mistty-herdr/ai.mistral.vibe/hooks.toml
10. plugins/python/mistty-herdr/hooks/herdr_report.py
11. plugins/python/mistty-herdr/plugin.json
12. plugins/python/mistty-herdr/tests/test_fixtures.py
13. plugins/fixtures/mistty-herdr/
14. plugins/javascript/mistty-herdr/ (README, lib, constants, utils, tests)
15. plugins/python/mistty-tmux/ (the sibling: hooks/tmux_state.py, README.md)
16. scripts/build.py
17. README.md (hub root), the vendoring row
18. docs/research/plugin-hub-plan.md (the lab port plan)
19. hub git history: commits 3eaa8d0 (2026-12-01), 7b104ed (2026-12-02), 4dd0181 (2026-12-04)
20. docs/research/plugin-hub-plan.md, step 2
