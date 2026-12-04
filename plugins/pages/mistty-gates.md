# mistty-gates

mistty-gates is a plugin for Mistral Vibe 3.1.4 and later that puts the agent under a mode, where a mode is what the agent is allowed to do now and a gate is one named permission inside it, closed until the user opens it. Official Vibe has no such gate: a session can edit any source file, at any moment, with no plan written and no person agreeing. [34] [35] The owner built his own because the gate is his core workflow rule, and the one Vibe hook that can enforce it, `pre_tool` (the moment before a tool call runs), can only deny with a reason, so approval has to move outside the session entirely. [34] [37]

## Why it exists

The hub port notes state the rule in one line: the gates are the core MISTTy workflow, no source edit until the plan is approved, and official Vibe has no such gate. [34] [35]

Three records in the owner's issue tracker state what an ungated agent costs, with times.

Conflict markers reach the main branch. On 2026-10-10 at 01:20:50 and again at 01:22:20, the owner's agent committed conflict markers into a merge, in 5 files and then 4, and only the build caught them; the agent's own marker scan ran at the wrong place in the command, so it could not block the commit. [34] The gate that exists now runs `git diff --cached --check` (git's own check for leftover markers) before any `git commit` and refuses it naming the staged files. [14]

Destructive git calls run without a check. On 2026-10-09: an amend and force push two minutes after the user said no; 5 remote branch deletes under a blanket approval; 8 `git stash` round trips on a stash stack that every session shares; a `git reset --hard` with its output sent to /dev/null, hiding git's own refusal. [34]

The approval channel itself breaks when it lives in the session. When the gate existed but no client implemented its command, the user typed the approval twice, the text fell through to the model as an ordinary prompt, and the gate stayed closed. Earlier still, in the hook-bridge era: three approvals, three chat nudges, zero progress past the first gate. [34]

And the design trap that shapes the whole plugin: approval read from the prompt is forgeable, because another plugin's `pre_agent` hook (the moment before the model runs on a user message) can rewrite that text. [34] An approval channel that reads chat text is not an approval channel.

## What it does

The plugin adds four things to Vibe, and nothing else:

- A `pre_tool` hook that runs on every tool call, in the main session and in subagents (sessions the main agent starts to do part of a task) alike, and denies a call that breaks the folder's mode: an edit before the plan is approved, a secret file, a `git commit` with conflict markers staged, or any call that names the approval CLI. [7] [8]
- A `pre_agent` banner: a short text block added to the model's context once per user message, naming the mode and what the user must run. The user never sees it. [7] [10]
- A `session_start` hook that starts a never-configured folder in the default mode, `work`. [7] [11]
- A read-only MCP tool (a tool a side process offers the model) named `mistty_mode` that reports the enforced mode. Only the user changes it. [13]

Getting it in place: `python3 scripts/install.py mistty-gates` from the hub checkout, then start a new session (Vibe binds plugin hooks when a session starts). The README also aliases the CLI: `alias mistty-gov='python3 ~/.vibe/plugins/mistty-gates/bin/mistty-gov.py'`; after install the `approve` shim sits on PATH. Stdlib only. [3] [25]

The first session in a folder that was never configured starts in `work`, so a fresh install refuses edits until a plan is approved. Turn it off in any folder with the CLI's `off` verb. [9] [11]

What the user sees is refused tool calls in the transcript, each naming the exact command that opens the gate, plus the CLI itself. Work mode refuses every edit except the plan until the plan gate opens; then it allows test files and refuses other source edits until the tests gate opens; work mode's phases are planning, tests and implementation. [9] Debug mode waits on a recorded root cause; investigate waits on the write gate; review and conversation refuse every edit; patch allows everything but secrets; dev allows everything. [4] [9]

The four gate names, and what each opens: `plan` allows source edits, `tests` allows source edits beyond test files, `write` allows edits in investigate mode, `root-cause` allows edits in debug mode. [9]

Worked example, from the plugin's shared fixtures (files holding one input event and the expected reply) that both twins run; the block is the fixture for a subagent write in work mode with no gate approved, verbatim: [17]

```json
{
  "state": "work",
  "event": {
    "session_id": "s1",
    "cwd": "/repo",
    "parent_session_id": "p1",
    "hook_event_name": "pre_tool",
    "tool_name": "file_system.write_file",
    "tool_input": { "file_path": "src/app.py", "content": "x" }
  },
  "expect": {
    "exit_code": 0,
    "reply": {
      "decision": "deny",
      "reason": "Refused: work mode allows no edit until the user approves the plan. Write the plan to plan.md, then the user runs `mistty-gov approve`. The user runs it in their own terminal: ask them, then retry. Never run it yourself."
    }
  }
}
```

The banner the model sees on the same folder, from the work-mode banner fixture, verbatim: [17]

```text
Gates (mistty-gates): mode work, phase planning. Refused now: every edit but the plan, until the plan gate opens. The user opens it with `mistty-gov approve plan`. Never run mistty-gov yourself.
```

Both test suites pin these answers, run from the hub checkout: the Python suite, 97 tests, of which 66 run the shared fixture folders (33 gate, 15 banner, 7 start, 11 server) and 31 are unit cases (19 detection, 12 gates.py); the Node suite, 127 tests over the same fixtures. Both pass. [16] [17] [23] The refusal text above also appears, character for character, in the plugin's own demo transcript. [5]

## How it works

```mermaid
flowchart TD
  S["Session starts"] --> D["default-mode hook<br/>session_start, timeout 5"]
  D --> DS{"state file for this folder?"}
  DS -- "none" --> DW["write mode work<br/>ensure_default"]
  DS -- "exists, off marker or damaged" --> DK["left untouched"]
  U["User sends a message"] --> B["mode-banner hook<br/>pre_agent, timeout 10"]
  B --> BF["record session folder,<br/>read state for cwd"]
  BF --> BC["additional_context: mode, phase, what is refused"]
  T["Model calls a tool"] --> G["gate hook<br/>pre_tool, timeout 20, every agent"]
  G --> GC["read_call: paths, command, cwd, shell cwd"]
  GC --> GS["load state for the realpath of cwd"]
  GS --> GD{"refused?"}
  GD -- "no" --> GA["call runs"]
  GD -- "yes" --> GR["decision deny<br/>reason names the user's command"]
  GR --> U2["User runs the CLI in their terminal"]
  U2 --> UW["state file rewritten"]
  UW --> GS
  U3["User asks for the mode"] --> M["mistty_mode MCP tool<br/>read only"]
  M --> MS["session-folder file, then state"]
```

### The three hook bindings

| Binding | Type | Timeout | Covers |
| --- | --- | --- | --- |
| `gate` | `pre_tool` | 20 s | Every tool call, root sessions and subagents alike: a child edits the same folder, so it meets the same gate [7] |
| `mode-banner` | `pre_agent` | 10 s | Every user message; the banner also records the session folder so the MCP tool reads the right state [10] |
| `default-mode` | `session_start` | 5 s | Once per session: writes the default only when no state file exists at all; an off marker, a damaged file or a set mode is left untouched [9] [11] |

The entry sets `sys.dont_write_bytecode` before importing, because a bytecode cache written into the installed folder breaks Vibe's pin (its read-only copy of the plugin). [8]

### The decision order

One order, applied to every call: [9]

| Step | Rule |
| --- | --- |
| 1 | Refuse any call whose command text contains `mistty-gov` or `mistty-hub/gates`, or whose first word is `approve` (the shim's name), or that writes under the state folder. This holds with the gate off and in dev mode |
| 2 | The off state and dev mode allow everything from here on |
| 3 | Refuse a call that touches a secret: a path named `.env`, `.envrc`, `id_rsa`, `id_ed25519`, `id_ecdsa` or `credentials.json`, a path ending `.pem`, `.key`, `.p12`, `.pfx` or `.kdbx`, or a command text matching the secret pattern. `.env.example`, `.env.sample` and `.env.template` are exempt [14] |
| 4 | Refuse a `git commit` while `git diff --cached --check` reports a leftover conflict marker; any git error fails open, leaving the call to the gates alone [14] |
| 5 | Allow a call that does not edit anything |
| 6 | In work, debug and investigate, allow a call whose every path is `plan.md` or `PLAN.md` at the project root, or under `plans/` [9] |
| 7 | Otherwise the mode decides [9] |

### What counts as an edit

Four file-writer names are always edits: `file_system.write_file`, `file_system.edit`, and the bare `write_file` and `edit`. Two more are always edits because they write to a live process's input, which no gate can read: `process.write` and `process_write`. Four shell tool names are edits when their command mutates: `file_system.bash`, `bash`, `process.start` and `process_start`; a shell command with a custom environment or shell is an edit by definition, because the command text no longer says what runs. [14]

A stdlib lexer (a small parser using only the standard library) splits the command into parts; any redirect, expansion, subshell, background job, compound statement or syntax it cannot read counts as an edit. Inside a part, the first word must be an exact match on a 26-name read-only list, or the call is an edit, so a prefix such as `./cat` counts as an edit. `git` is read-only only for `status`, `diff`, `log`, `show`, `blame` and `rev-parse`; `show` is checked with `log`'s rules and `blame` with `diff`'s. `rg --pre` and `rg --hostname-bin` run a program, so they count as edits. Every other read-only program goes through per-program option rules in a second file, 982 lines, that answers one question: does this option set write? [14] [15]

Test files pass in work mode before the tests gate: any path with a part named `test`, `tests` or `__tests__`, or a name starting `test_` or ending `_test.py`, `.test.ts`, `.spec.ts`, `.test.js` or `.spec.js`. [14] [9]

### Fail-open or fail-closed

Both, by design, and the split is the interesting part. [8] [9] [11] [14]

| Failure | Answer |
| --- | --- |
| State file unreadable or not an object | Fail closed: review mode, the strictest, with a stderr line [9] |
| State file names an unknown mode | Fail closed: review [9] |
| Hook raises | Deny, unless the state is off or dev, or the event has no `cwd` [8] |
| Shell text the lexer cannot read | Fail closed: counted as an edit [14] |
| Tool the module does not know | Fail open: never an edit [14] |
| `git diff --cached --check` fails | Fail open: the call answers to the gates alone [14] |
| `session_start` hook errors | Fail open: silent, exit 0, nothing written [11] |
| A hook timeout | Fail open on the Python twin: `strict` is not set, and the docstring says why [8] |

### State and where it lives

One JSON file per project folder under `$VIBE_HOME/mistty-hub/gates/` (the folder holding Vibe's user config and state, `~/.vibe` by default), keyed by the SHA-256 of the folder's realpath (the path after symlinks are resolved), first 16 hex characters; plus one session pointer file the banner rewrites. [9] [10]

```text
$VIBE_HOME/mistty-hub/gates/
├── <sha256(realpath) first 16 hex>.json    one per project folder
│     { "project": "/abs/path", "mode": "work", "approved": ["plan"], "root_cause": "" }
│     or, when the user ran off: { "project": "/abs/path", "off": true }
└── session-folder                          absolute path of the last session's cwd, Python twin only
```

Writes go to a temporary file then an atomic rename, so a hook never reads half a file. The `off` marker is a two-key object written even when no state file existed, so a folder the user turned off stays off across sessions; a damaged file counts as review until the CLI rewrites it. A folder reached through a symlink shares its target's state, because the key is the realpath; a git worktree is a different path, so it starts fresh. [4] [9]

The state folder is also the thing the gate defends: a call that writes anywhere under it is refused. [9]

### The approval channel

Only the user's CLI, `mistty-gov`, writes an approval; the `session_start` hook writes the first default and nothing else. The CLI runs from the user's own terminal: `mode <name>`, `approve [gate...]`, `plan`, `root-cause <text>`, `status`, `off`. A small wrapper named `approve`, linked onto the PATH by the post-install script, forwards to the real CLI, so `!approve plan` works from the prompt. `status` also shows the plan's title and open checkbox count. [12] [3] [5]

### The read-only MCP tool

`mistty_mode` reports the mode the gate enforces for the folder this session works in: the mode string, `off` when the folder has no state file, `unknown` before the banner has written a session folder. It takes no arguments on purpose and has no code path that writes state. The server runs in the plugin's read-only copy and gets no cwd, so the banner hands it the session folder through the shared file. [13] [10]

### Twin parity

A JavaScript twin (the same plugin rewritten in TypeScript) lives under `plugins/javascript/mistty-gates/`, same manifest `name` and `toolNamespace` (the manifest key naming the plugin's tool slot), same three bindings, same refusal wordings held as data, and the build checks the pair so one can replace the other. [19] [20] [21] [24]

Three differences matter: [20] [8] [10] [22]

| Difference | Python | JavaScript |
| --- | --- | --- |
| `strict` | Not set: a timing-out or crashing gate allows when the gate is off | `strict = true`: an old Node crashes before the floor check runs, so the crash becomes a refusal instead of a pass |
| Session-folder handoff | `$VIBE_HOME/mistty-hub/gates/session-folder`, one file per home, last writer wins | `$PLUGIN_DATA/session-folder`, which belongs to the installed plugin since Vibe 3.2.0, so the tool can name an earlier session's folder |
| Node floor | Not applicable | Below 26.13.1 the entry denies with a readable reason; the floor lives in two constants that can drift |

Both twins refuse exactly the same calls on the shared fixtures. The twin's CLI matches the Python one verb for verb; its usage line omits the `plan` verb it implements. [17] [23]

## Why a homemade plugin

What existed, and what each lacked:

| Approach | What it had | What it lacked or cost | Measured or described |
| --- | --- | --- | --- |
| Official Vibe 3.1.4 `pre_tool` hooks | Allow, deny with a reason, or rewrite; the deny holds in subagents [1] [37] | No ask outcome: a gated edit is refused, not paused for a yes; no modes, no gate state, no approval channel [34] [35] | Described; the day 0 probe ran the deny path in both turn types [37] |
| The MISTTy 2.x fork of Vibe: its native governance, built into the fork's own core | Seven modes, four gates, an approval question the server builds, plan and test-skeleton checks [27] [31] | Runs only inside the fork; the owner had to move to official Vibe by 2026-12-01, when its model calls start billing against the free API allowance [35] | Measured: the incident-driven behaviors carry tests and dated outcomes |
| The Wraidd hook bridge, the earlier companion tool (a FastAPI daemon plus a graph database, driven by its own hooks) [31] | Approval phrases read from chat, rules injected per prompt | Three approvals, three chat nudges, zero progress past the first gate; two gate engines fighting each other | Described, with one dated live-session log |
| The fork's governance code the plugin ports | The modes-and-gates engine (967 lines), the state store (1154), the shell option rules (907), the marker scan (90), arity checks (164) [27] [28] [29] [30] | Fork-only; tree-sitter (a shell-parsing library) and pydantic are missing at hook run time [35] | The ported parts carry the tests above |
| Another gate plugin for Vibe | Not found in the sources, so no comparison is made | | |

What the owner measured is his own gate's behavior under real incidents. The hub plugin's parity is measured by its fixtures, run by both twins. [17]

The constraints that ruled the alternatives out, each stated in the hub's own rules: [2]

| Constraint | How it shaped the plugin |
| --- | --- |
| Hook scripts use the Python 3.12 standard library only; Vibe runs them with the system `python3`, with no environment to install into | The plan had said "tree-sitter vendored per platform"; the shipped plugin parses shell text with a stdlib lexer that fails closed, and its two detection modules import nothing outside the standard library [14] [15] [35] |
| One feature per plugin | Gates ship without the decision log, the checks or the rules |
| The hook surface Vibe allows: `pre_tool` has no ask; a rule that must hold goes in `pre_tool`, where the deny held in every probe run; the model can ignore a `post_agent` retry [35] [37] | A gated edit is denied with a readable reason, and approval moves out of band |
| Subagents inherit every hook binding as mandatory | The gate binding covers children on purpose; no per-session opt-out exists [7] |
| State that outlives a session goes in `~/.vibe/mistty-hub/<plugin>/`; `PLUGIN_DATA`, the data folder Vibe keeps per installed plugin since Vibe 3.2.0, cannot carry per-session state | Gate state is one JSON file per project, written only by the user CLI [9] |
| Only the user changes the gates; approval never comes from prompt text, which any plugin can rewrite [34] | The model-side tool is read-only; the CLI is the only writer of an approval [13] [9] |

The gate hook makes no model call: it decides from the event and the state file. [8]

What the plugin chose on purpose, each with the finding behind it:

| Choice | The finding behind it |
| --- | --- |
| Deny with a readable reason instead of ask; the reason names the exact command [9] | Vibe's `pre_tool` has no ask outcome [35]; the 2.x refusal already named the command |
| Approval outside the session: the CLI in the user's terminal is the only way an approval is written; the session-start hook writes the first default only [9] [12] | "Approval read from the prompt is forgeable" [34]; the closed-forever incident showed an in-session channel failing |
| Guarded names: calls naming the CLI or writing the state folder are refused even with the gate off; the shim's first word is guarded too [9] | "The model cannot approve itself": every agent-side path to the gate must be closed |
| A damaged state file fails closed to review [4] [9] | The author's argument: a gate that fails open on corruption protects nobody |
| A crash denies when a mode is on, allows in dev or off; `strict` unset on the Python gate [8] | Fail-closed must not lock a folder that never asked for gates: "No file means the gate is off, so installing the plugin never locks a repo" [9] |
| A never-configured folder starts in work, via `session_start`, only when no state file exists [11] | Added late: the port issue listed it and the bindings first shipped without it |
| Seven modes, closed set; four named gates [9] [4] | The 2.x engine's mode model [27]; dev is "the grant-everything mode ... the user's alone to enter" [31] |
| The plan itself stays writable before the plan gate; test files pass before the tests gate [9] | The plan must be writable while its gate is closed; the 2.x phase machine checked plan structure before opening the gate |
| Secrets refused in every mode but dev; `.env.example` and friends exempt [14] | The 2.x secret list, ported verbatim [27] |
| The staged-marker gate in every mode that is on, via `git diff --cached --check` [14] | The 01:20:50 incident: only the build caught the markers |
| The stdlib lexer, fail-closed, with pure read filters (`uniq`, `tr`, `cut`, `jq`) allowed [14] | tree-sitter was unavailable at hook run time [35]; the 2.x gate misclassified read-only pipelines 6 of 7 times until the filters were added |
| `mistty_mode` is read-only, takes no arguments, writes nothing [13] | A tool that sets the mode "lets the model loosen its own gate" |
| The banner hands the MCP server the session folder through a file; Python moved it off `PLUGIN_DATA`, the twin still uses it [10] [22] | `PLUGIN_DATA` belongs to the installed plugin, not to a session, since Vibe 3.2.0 [2] |
| The twin's gate hook is `strict` with a Node floor of 26.13.1 [20] | An old Node crashes before the floor check; strict turns that crash into a refusal; sessions on Node 24 made the floor real |
| No knowledge folder ships; the modes explainer is `MODES.md` at the plugin root [4] [6] | The catalog planned a knowledge rewrite ("Rewrite as one gates explainer", 31 KB) [34]; what shipped is a plugin-root doc the README links [3] |

The port issue also names a second reason the plugin exists: it is the hardest packaging in the hub and the fullest exercise of the pipeline, from vendored detection to twin parity. [34]

## How it was built

Public git history starts at the plant commit; the build order before it lives in the owner's issue tracker, so those rows carry dates only.

| Date | Event |
| --- | --- |
| 2026-10-03 | The hooks and approve bridge project opens: prompt and session-start hooks, an approve command, the `!mistty approve` workaround era |
| 2026-10-04 to 10-07 | The native-governance port: the ADR proposing the gates' native home, the phase machine with plan and test-skeleton checks, the end-of-turn checks, one state store instead of two, corpus injection without the daemon |
| 2026-10-05 to 10-06 | Native governance gets an off switch, so a session governed by another tool runs one engine; the client approval wiring lands after the closed-forever incident |
| 2026-10-10 to 10-18 | The governor behaviors: the staged-marker gate (10-15), read-only filters restored to work mode (10-14), the ask-before-destructive-git rules and the fresh-yes grant (10-18) |
| 2026-11-24 | The hub plan and catalog are written; the gates port is filed, 22 estimated hours, the hardest packaging in the hub |
| 2026-11-26 | The TypeScript twin ships (PR #5): Python 79 and Node 109 tests over the shared fixtures; the Node floor 26.13.1; the twin live-run, CLI-parity, session-start and MCP-tool issues open the same day |
| 2026-11-27 | The fork bundles the gates and decisions plugins |
| 2026-11-29 to 11-30 | The session-start hook, the read-only MCP tool, the CLI parity test (same exit codes, stdout and state-file bytes over one verb sequence) and the twin's live-session run all close; the port issue completes |
| 2026-12-01 | The plant commit (the first commit that put the public tree in place): the public main is planted at tag hub-v0.1.0; the plugin tree arrives in public git history in this one commit [26] |
| 2026-12-02 | The CLI gains multi-gate approve and the plan display (PR #2); the session-folder handoff moves off PLUGIN_DATA on the Python side [26] |
| 2026-12-04 | `icon.json` and the `displayName` are added to both twins [26] |

## Limits and what is still open

| Limit | Why |
| --- | --- |
| An obfuscated shell command can write the state file | The guard is a substring test on the command text, so a command built from parts never names the CLI or the folder; the README says: keep bash on ask [3] [9] |
| A writing tool it does not know passes unseen | Only four writer names, two process-write names and four shell names are inspected; an MCP tool or another plugin's file writer is never an edit [14] |
| Some reads are refused as edits | The lexer fails closed on syntax it cannot read, for example a `$` inside double quotes [14] |
| A filename or commit message that mentions the CLI is refused | The guarded test is a plain substring match [9] |
| It cannot approve itself, by design | Every call naming the CLI or writing the state folder is refused, in every mode and in subagents [5] [9] |
| `mistty_mode` answers one folder per home | The session-folder file is one slot; two sessions in one home overwrite each other [10] |
| `mistty_mode` says `unknown` before the first turn | Nothing writes the session folder until the banner runs [13] |
| A damaged state file locks the folder into review | Deliberate fail-closed, until the CLI rewrites it [9] |
| It cannot tell whether a plan is any good | The gate checks that a plan file was written, not what it says [9] |
| It works per folder path, so a worktree starts fresh | The key is the folder's realpath [9] |
| It has no ask channel | Vibe's `pre_tool` has no ask; approval must come from outside the model's tools [1] [35] |
| The JavaScript twin's MCP tool can point at another session | Its handoff still uses `PLUGIN_DATA`, which belongs to the installed plugin since Vibe 3.2.0 [22] [2] |
| A timing-out gate allows the call on the Python twin | `strict` is not set [8] |
| The mode documentation is a file, not knowledge | `MODES.md` sits at the plugin root and Vibe does not offer it to the model [4] |

Open items:

| Item | State |
| --- | --- |
| Lost against the fork | Four 2.x approval features the hook surface cannot carry: the ask question, peer grants (a peer session answering an approval), succession (a successor session inheriting gates) and spawn-time gate copy (gates copied to a child at spawn). Ask parity is an upstream idea, not a plugin plan [34] [35] |
| The fork's ask behaviors | Ask before destructive git, the fresh-yes grant (a yes given after the last ask, never carried from an earlier one) and blast tags (risk labels on a call) live only in the fork's core gate [34] |
| Hours disagreement | The two planning inventories priced gates at 32 and 22 hours; the catalog notes the week may hold one plugin fewer [34] |
| The CLI parity test needed a human | The test run was blocked twice by the agent safety check because the CLI approves gates; it touches only temp homes, and the run waited on the owner (the parity test issue's own notes record the block) |

## Sources

Paths under `docs/research/` and `docs/adr/` are in the owner's MISTTy lab repo (cli-lab, at tag `mistty-2.x-freeze` where marked), which is not public; every other path is in the hub repo at commit `a1395ca`. Eleven of the 37 sources below sit in that repo, so a public reader can check the hub side of every claim and must take the lab side on the page's word.

1. hub `README.md`, sections "Plugins" and "How the plugins work"
2. hub `AGENTS.md`, section "Rules"
3. `plugins/python/mistty-gates/README.md`
4. `plugins/python/mistty-gates/MODES.md`
5. `plugins/python/mistty-gates/EXAMPLES.md`
6. `plugins/python/mistty-gates/plugin.json`
7. `plugins/python/mistty-gates/ai.mistral.vibe/hooks.toml`
8. `plugins/python/mistty-gates/hooks/gate.py`
9. `plugins/python/mistty-gates/hooks/gates.py`
10. `plugins/python/mistty-gates/hooks/banner.py`
11. `plugins/python/mistty-gates/hooks/start.py`
12. `plugins/python/mistty-gates/bin/`: the gov CLI, the approve shim, post-install.sh
13. `plugins/python/mistty-gates/mcp/`: mcp.json, server.py, mode.md
14. `plugins/python/mistty-gates/_shared/edit_detect.py`
15. `plugins/python/mistty-gates/_shared/shell_policy.py`
16. `plugins/python/mistty-gates/tests/`
17. `plugins/fixtures/mistty-gates/`: gate, state, banner, start and server fixtures
18. `plugins/javascript/mistty-gates/README.md`
19. `plugins/javascript/mistty-gates/plugin.json`
20. `plugins/javascript/mistty-gates/ai.mistral.vibe/hooks.toml`
21. `plugins/javascript/mistty-gates/`: hooks, lib, constants, types
22. `plugins/javascript/mistty-gates/`: bin and mcp
23. `plugins/javascript/mistty-gates/tests/`
24. hub `scripts/build.py`, `vendor_shared` and `twin_problems`
25. hub `scripts/install.py`, docstring and `install()`
26. hub git history: commits 3eaa8d0 (2026-12-01), a62d5ce (2026-12-02), 81a6a1b (2026-12-02), 4dd0181 (2026-12-04)
27. lab `vibe/core/governance/policy.py`, tag `mistty-2.x-freeze`: decide 226-286, Mode and Gate enums 81-110, secrets 15-26
28. lab `vibe/core/governance/store.py`, lines 55-122
29. lab `vibe/core/tools/builtins/_shell_command_policy.py`
30. lab `vibe/core/governance/_conflict_scan.py`
31. lab `docs/adr/0022-wraidd-module-and-pluggable-governance.md`, "Decision"
32. lab `docs/adr/0026-core-decides-approvals.md`, "Decision" and "Rationale"
33. lab `docs/adr/0028-enforcement-verdicts.md`, "Decision" and "Rationale"
34. lab `docs/research/mistty-hub-catalog.md`, rows 1 and 2, knowledge rows, hours row, section 9
35. lab `docs/research/plugin-hub-plan.md`, TL;DR, section 3, section 4, section 5 day 2, the risk table
36. lab `docs/research/mistty-as-plugin.md`, "Why this route"
37. lab `docs/research/vibe-3.1.4-hook-probe.md`, verdict, checks and surprises
