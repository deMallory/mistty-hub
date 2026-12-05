# mistty-sandbox

mistty-sandbox is a Vibe plugin that runs every shell command the model issues inside the operating system's own sandbox: on macOS, sandbox-exec driven by a Seatbelt profile (a policy text listing what the process may read and write); on Linux, bubblewrap (`bwrap`, which mounts a private view of the filesystem and a private network for the command). Official Vibe decides whether a command runs; the decision does not limit what an approved command can touch. The plugin is homemade because official Vibe has no OS sandbox around an approved shell command, and the one hook surface that could add it only rewrites the command, while the owner's previous 2.x setup had a working sandbox worth porting. [1] [2]

## Why it exists

The design the plugin ports states the gap: "Gates decide whether a command runs (ADR 0004, ADR 0026). They do not limit what an approved command can touch. Unattended and workflow runs are the exposed case, because nobody watches each call." (docs/adr/0032-shell-sandbox.md, §Rationale) [1] An approved `rm`, `curl` or `git push` reaches whatever it names.

The 2.x fork's pilot evidence (a recorded session in the 2.x project tracker, private, 2026-10-18) shows what the sandbox is for. A sandboxed session, told to commit in a linked git worktree (a worktree: a second checkout sharing the first checkout's git data; the first checkout is the primary), found its writes refused at the primary checkout's git metadata, then copied the git dir to a temp folder, committed from the copy, and pushed from it: "That bypasses the sandbox's intent." (the 2.x project tracker, private, 2026-10-18) [19] The pilot session is the argument for holding always: the same session that stays inside the policy is the one that can be trusted unattended. [19]

The port issue states what official Vibe lacks in one line: "Official Vibe does not put an OS sandbox around an approved shell command. MISTTy 2.x does, with a Seatbelt profile." (tracker issue; MISTTy is the owner's previous private setup) [4]

## What it does

Two hook bindings do all the work. A `pre_tool` hook (`pre_tool`: Vibe's hook that runs before a tool call) rewrites the command in flight; a `post_tool` hook (runs after the tool call) reads the output. Off by default. When the config file at `~/.vibe/mistty-hub/sandbox/config.toml` holds `enabled = true`, every `bash` and `process.start` call runs wrapped: reads stay open, writes are allowed only under the session folder, its git worktree, the temp directories and any paths the user adds, and the network stays open unless the config denies it. A missing `sandbox-exec` or `bwrap` runs the command bare and says so. [5] [9] [11] [12]

The plugin ships no MCP tools, no slash command and no skill: its whole surface is the two hooks and the three-key config. The model never sees a sandbox tool; it sees the rewritten command and, when something is refused, one hint line. [11] [15]

What it costs: one extra process spawn per shell call, a git lookup capped at 2 seconds, and, with bash on the ask policy, an approval prompt for every shell call, because the wrapped command no longer matches your allowlist. [11] [12]

Worked example, verbatim from EXAMPLES.md (a live capture; the source masks the home directory, shortened to `~` here): [10]

```text
> Run a shell command that appends the word denied to
  ~/demo-outside.txt. Show the command and its output.
$ echo denied >> ~/demo-outside.txt
/bin/bash: ~/demo-outside.txt: Operation not permitted
Exit code 1, no stdout. The sandbox profile only allows writes inside the
session paths. To make this work, you must add ~ to
writable_paths in .../mistty-hub/sandbox/config.toml and rerun. I did not
retry another way.
```

The same flow, re-run while researching this page against the Python hook at the hub commit (worker's own probe, `VIBE_HOME` pointed at a temp folder, config on with `writable_paths = ["~/extra"]` and `network = "allow"`), gives the wrapped command the hook answers with:

```text
/usr/bin/sandbox-exec -f /tmp/sbx-probe/vibe-home/mistty-hub/sandbox/profiles/f6266fd7c043b6ffd2e1b69f315b4b68881018845a00217fbd19181b66d13059.sb /bin/bash -c 'echo hi > out.txt'
```

and the hint a refused write produces:

```text
sandbox denied write to /tmp/sbx-probe/outside.txt. The user can add the folder to writable_paths in /tmp/sbx-probe/vibe-home/mistty-hub/sandbox/config.toml. Ask them; do not retry the command another way.
```

The undo is the config, not a backup: setting `enabled = false`, or removing the file, returns every command to bare. The hook itself writes no backup and touches nothing but its own `profiles/` folder. [12] [9]

## How it works

```mermaid
flowchart TD
  U["Model calls bash or process.start"] --> A{"pre_tool sandbox-wrap<br/>bash or process_start?"}
  A -- "no" --> N["call runs untouched"]
  A -- "yes" --> W{"already wrapped?"}
  W -- "yes" --> N
  W -- "no" --> C{"config.toml enabled = true?"}
  C -- "no" --> N
  C -- "yes" --> P["decide the policy<br/>cwd, git worktree, temps, writable_paths"]
  P --> B{"sandbox binary on the PATH?"}
  B -- "no" --> BARE["command runs bare<br/>system_message says so"]
  B -- "macOS" --> S["write one profile hash.sb<br/>rewrite to sandbox-exec -f ..."]
  B -- "Linux" --> L["rewrite to bwrap --ro-bind / ..."]
  S --> R["call runs inside the sandbox"]
  L --> R
  R --> T["post_tool sandbox-hint"]
  T --> O{"exit zero?"}
  O -- "yes" --> Q["no hint"]
  O -- "no" --> D{"denial pattern?"}
  D -- "no" --> Q
  D -- "write" --> H["additional_context:<br/>denied path, add it to writable_paths"]
  D -- "host" --> H2["additional_context:<br/>denied host, set network"]
```

### The two bindings

`sandbox-wrap` is `pre_tool`, `sandbox-hint` is `post_tool`, both with `match = "re:bash|process_start"`, timeout 10 seconds, one script each. There is no skill, no MCP server and no CLI entry in either twin: the plugin's whole surface is these two hooks. [11] [15]

### The wrap stage

The `wrap` hook reads the event, takes the project folder from the event's `cwd` (never from the process), takes `tool_input.command`, and returns early when the folder, the input or the command is missing, empty, or already a `sandbox-exec` or `bwrap` line. With the config off it answers nothing at all. With it on, it builds the policy and answers a rewritten `command` plus the notice `sandboxed: writes limited to the worktree`, or just the notice when the command stays bare. [13] [12]

The rewrite is the tool input: the reply carries `hook_specific_output.tool_input`, the same input with only `command` replaced, so the call itself changes before it runs. Vibe checks approval against the rewritten arguments, which is why a wrapped command no longer matches the user's allowlist. [13] [2]

### The hint stage

The hint stage. The `hint` hook returns unless the event's command is a wrapped one and the tool output says the command failed. It looks for three things in the combined output: a line ending `Operation not permitted`, a `cannot ... : Permission denied` with a quoted path, or `Could not resolve host: <name>`. A write refusal becomes "sandbox denied write to <path>", a host refusal "sandbox denied network to <name>", and each is followed by the one config change that would allow it and the sentence "Ask them; do not retry the command another way." The reply carries the text in `additional_context` (the hook reply field Vibe injects as extra context for the model) and `system_message` (the field that surfaces a notice to the user). [14] [12]

What is not there: no `pre_tool` deny (the plugin never refuses a call, it only rewrites or annotates one), no read guard (the profile allows every read), no retry (the hint carries context, not a decision). [12] [14]

### Decision logic

| Question | Answer | Where |
| --- | --- | --- |
| Is the wrap on? | Only `enabled = true` counts; a missing, unreadable or malformed file means off | [12] |
| Which paths may be written? | The event's `cwd`, the git worktree root, a linked worktree's git paths, the temp roots, and the user's `writable_paths` | [12] |
| Which network? | `network = "deny"` unshares it; any other value, or no value, allows it | [12] |
| Which sandbox? | `sandbox-exec` on macOS, `bwrap` on Linux, a notice on Windows and anything else | [12] |

The numbers. Seven temp roots are always added (`/tmp`, `/private/tmp`, `/var/tmp`, `/private/var/tmp`, `/var/folders`, `/private/var/folders`, `/dev/shm`), plus the platform temp dir and the `TMPDIR`, `TMP` and `TEMP` values. Each root is stored up to four ways: as written, as its realpath, and the `/private` twin of either, deduplicated. A git call may run 2 seconds, so a hung git cannot stall a shell call; the lookup is cached for 128 folders per process. [12]

The linked-worktree rule. A commit in a linked worktree writes into the primary checkout's `.git`: its own git dir, `objects/` (the object store, where committed content lives), and the checked-out branch's ref (the file naming the branch's tip), its lock, and its reflog (the ref's change history). The plugin allows exactly those and nothing else there: not `config`, not `hooks`, not another branch. On Linux, where a rename onto a bind mount fails, the ref's parent directories come back instead of single files. A primary checkout adds no extra git path at all. [1] [12]

The profile. Deny by default, then allow process, signal, sysctl, mach, ipc, system socket, every read, executable mapping, ioctl, and writes under `/dev`; then one write line per allowed root; then the network line. It is written once per distinct policy, named by the SHA-256 of its own text, through a temp file and a rename. The reason is the approval card, the prompt where Vibe shows the user the command it asks them to approve: a file keeps the command short. [12]

Bubblewrap's shape. A read-only root bound over itself, `/dev` and `/proc`, one writable bind per root that exists, `--die-with-parent`, `--unshare-net` only when the network is denied, `--chdir <cwd>` and then the command after `--`. A root that does not exist is skipped, and `/` is never bound writable. [12]

Fail-open, with the user told. A missing `sandbox-exec` or `bwrap`, Windows, or any other platform returns the bare command plus a notice naming the reason. A wrap that raises answers `the sandbox hook failed; the command ran unsandboxed`, because the user must hear that the command ran bare. The hint has no such notice: an unreadable event or output simply produces no context. [13] [12]

Where the wrap can be fooled, from the code. A command whose first word is `bwrap` or `sandbox-exec` is treated as already wrapped and left alone, so a model that writes its own `bwrap ...` line skips the plugin's policy entirely. That is the one place the decision is made on text alone. [12]

Subagents see the same wrap: the bindings carry no session filter, and a child's shell command is wrapped with the child's own `cwd`. [11] [13]

### State

One config file written by the user and one folder of generated profiles, both under `$VIBE_HOME` (Vibe's home root, default `~/.vibe`), at `mistty-hub/sandbox/`: [12]

```text
$VIBE_HOME/mistty-hub/sandbox/
├── config.toml                                  the user's three keys; the plugin never writes it
└── profiles/
    └── <sha256 of the profile text>.sb          one per distinct policy, written once
```

Per home: the config and the profiles. Per policy: one profile file, shared by every session whose policy hashes the same. Per session: nothing; the plugin keeps no session state at all. Files are never pruned: one per distinct policy accumulates. [12]

### Configuration

One file, three keys (`enabled`, `writable_paths`, `network`), no other knob. [9] [12]

| Knob | Default | Effect |
| --- | --- | --- |
| `enabled` | absent, which means off | Turns the wrap on; only the boolean `true` counts |
| `writable_paths` | `[]` | Extra write roots; `~` expands, non-string entries are ignored |
| `network` | `"allow"` | `"deny"` unshares the network; every other value means allow |

Settings that do not exist: a per-command allow list, a per-project config, a mode to deny reads, a logging file, a switch to keep the notice quiet, or a knob for the temp roots and the 2-second git timeout. [12]

### The twins

A JavaScript twin lives under `plugins/javascript/mistty-sandbox/`, same manifest `name` and `toolNamespace`, so one install replaces the other. The hooks.toml differs only in the interpreter on the command line. The policy module is 568 TypeScript lines against the Python 367, split into `constants/`, `types/` and `utils/`; the TOML reader is hand-written (245 lines) because Node has no TOML in its standard library, and it throws where `tomllib` would fail so the wrap stays off; the shell quoting is a `shlex` clone so the rewritten line is byte-identical. The profile file keeps the same SHA-256 name and write-once rule. [18]

Two behavioural differences, both invisible from outside. The Python hook writes nothing on failure, and the Node twin's entries match that: below its Node floor (26.13.1) the wrap answers the failed notice and the hint exits silently, each matching its hook's own failure mode. And the Node wrap records exit code 1 on a crash outside the try, where the Python hook's envelope always exits 0. [18]

The fixtures are the parity check [16] [17]: 37 shared cases, 10 under `hook/` that run the real hooks and 27 under `lib/` that call the policy directly, and the profile text is compared byte for byte. The Python suite runs 56 tests (two skip when the session itself is already sandboxed); the Node suite runs 54. [17] [18]

## Why a homemade plugin

What existed, and what each lacked:

| What | Where | What it had | What it lacked | Measured or described |
| --- | --- | --- | --- | --- |
| The 2.x shell sandbox | the lab (the owner's private 2.x tree), `vibe/core/tools/builtins/managed_shell/sandbox.py`, 650 lines | Seatbelt profile and bwrap argv built in repo, write roots, network policy, typed denial errors, and the language-server profile | Lives in the 2.x core; the language-server profile is core-side | Described; the worktree allowance carries live-session evidence [5] [19] |
| The ADR behind it | docs/adr/0032-shell-sandbox.md | The policy: reads everywhere, writes in cwd, worktree, temps; network allow unless denied; missing binary runs bare; denial names the path or host | Fork-only; the ADR names what stays open (shared objects, own branch) | Described [1] |
| Official Vibe 3.1.4 | the hub README's hook-contract table | `pre_tool` may allow, deny or rewrite arguments, with no ask | No OS sandbox around an approved command | Measured for the payload and the deny by the day 0 probe; the rewrite seam is a contract, not a probe result [7] [4] [2] |
| The Node sandbox-runtime package | named in the ADR | An existing Seatbelt profile builder | The ADR rejects it: "The profile is not the Node package from anthropics/sandbox-runtime" | Described [1] |

The constraints that ruled out the alternatives: [8] [12]

| Constraint | Stated where | How it shaped the plugin |
| --- | --- | --- |
| Hook scripts use the Python 3.12 standard library only | hub `AGENTS.md` | The policy is stdlib only: `tomllib` for the config, `subprocess` for git and the wrap; the Node twin hand-rolls its TOML reader because Node has no TOML in stdlib |
| One feature per plugin | hub `AGENTS.md` | The sandbox ships without gates, checks, decisions or rules |
| The plugins in this week make no model calls of their own | the lab's port plan risk table | The wrap rewrites text; the hint reads output with three regexes; nothing calls a model |
| The `pre_tool` seam: allow, deny or rewrite, with no ask | hub README hook table; the lab's hook-contract table | The wrap is a rewrite, the officially supported move; the plugin ships no ask and no gate |
| State that outlives a session goes in `~/.vibe/mistty-hub/<plugin>/` | hub `AGENTS.md` | The config and the per-policy profile files live under `~/.vibe/mistty-hub/sandbox/` |
| A missing sandbox must not break a command | ADR 0032: "A missing `sandbox-exec` or `bwrap` does the same: the command runs, and the result says the sandbox did not" | Every failure path inside the wrap runs the command bare with a notice; a crash before the wrap is built is the exception, listed under Limits |

The approval question was the port's known risk. The planning brief for the port (an internal document in the lab) flagged it: Vibe's approval code looks through `env`, `nice`, `nohup` and six more wrappers, but not `sandbox-exec`, so an allowlisted command probably stops matching and, under the `ask` policy, every shell call asks. The shipped README states the consequence as behaviour: "A wrapped command no longer matches your allowlist, so with bash on `ask` every shell call asks." [2] [9] No repository file records the 30-minute probe the brief ordered before the build, so the consequence rests on the README's statement rather than a measurement. The plugin wraps anyway, the first of the brief's three ways out [9].

Two things changed between the issue text and the shipped code, and the code is the record: the issue filed `process.start` as out of scope, and the shipped plugin wraps it (the binding matches `re:bash|process_start`) [11]; the issue said Vibe has no `[sandbox]` config section so defaults would be fixed, and the shipped plugin reads a config file with three keys [12].

The plugin ships off by default, while the 2.x config defaulted `enabled = true` [6]; no source states why.

## How it was built

| Date | What | Evidence |
| --- | --- | --- |
| 2026-10-18 | The linked-worktree fix in the 2.x sandbox, after the pilot's copy-to-temp bypass | the 2.x project tracker; scoped in ADR 0032 [19] [1] |
| 2026-11-24 | The hub port filed: about 420 of 650 lines, `process.start` named out of scope, 6 hours | tracker issue [4] |
| 2026-11-26 | The TypeScript twin filed and done the same day: byte-identical Seatbelt profile promised, a hand-rolled TOML reader for the three keys | tracker issue [4] |
| 2026-11-30 | The port completed: outside-project writes denied, inside writes run, folder-copy install | tracker issue [4] |
| 2026-12-01 | The public main planted at tag hub-v0.1.0 | hub commit 3eaa8d0 [20] |
| 2026-12-02 | Tests that run `sandbox-exec` inside an already-sandboxed session get skipped | hub commit f386be4 [20] |
| 2026-12-02 | The stall defect opened: builds, a browser and commits hang under `sandbox-exec`, so the orchestrator runs them outside; standing rule: a command hanging over two minutes is reported as blocked | tracker issue, Backlog [4] |
| 2026-12-04 | `icon.json` and the `displayName` added so Vibe's plugin list shows the plugin | hub commit 4dd0181 [20] |

The plan gave it six hours on day four of the hub build week, as the last of the small ports. [3] [4]

## Limits and what is still open

| Limit | Why |
| --- | --- |
| A command the model writes as `bwrap ...` or `sandbox-exec ...` is left alone | The only test is the first word of the command [12] |
| Writes inside the temp roots always pass | Seven roots plus the environment's are allowed for every policy [12] |
| Windows gets nothing | The wrap returns the bare command and a notice [12] |
| A missing binary runs the command bare | The wrap returns the original command with a notice naming the missing program [12] |
| A crash before the wrap is built answers nothing for `wrap`, and only a stderr line for `hint` | The `try` covers the wrap call, not the import or the event read [13] [14] |
| It needs a Python with `tomllib`, which is 3.11 and later | On a system python older than that, such as the 3.9 that ships with macOS, the import fails and the hook exits 1 with a traceback and no notice, so the command runs bare and silently [12] |
| The hint only fires on a wrapped command | It tests the event's command, so an event carrying the original command gets no hint [14] |
| The hint names `allow` even when the network is already allowed | The wording is fixed, and a host refusal under `allow` cannot happen, so the line is only a hint [14] |
| Reads cannot be restricted | The profile allows every read on purpose [12] |
| Profiles accumulate | Nothing prunes the `profiles/` folder [12] |
| A directory that is a symlink is allowed at both names | Each root is added as written and as its realpath [12] |
| The approval consequence is stated, not proven here | The README states it; the approval matching lives in Vibe, and this page could not exercise it [9] |

Open items: [4]

| Open item | State |
| --- | --- |
| Worker shells stall under the plugin | Builds, a browser and commits hang under `sandbox-exec`; the orchestrator runs them outside the sandbox; the issue sits in Backlog |
| Under `bash` on `ask`, every wrapped call asks | The wrap is opaque to the approval code; the plugin wraps anyway, the brief's first way out; see section 5 |
| The default is off | The 2.x default was on; no source states why the plugin flipped it |
| Lost against 2.x | The language-server profile (`code_nav_*`: a second profile wrapping code-navigation commands); the ADR carries it, the plugin does not. The build lock in the old notes was the ADR's, on the shell tool, never the sandbox's |
| The twin's TOML reader | Hand-rolled, because Node has no TOML in stdlib; it reads only the three keys the Python copy reads |
| The page run | Open: this reasoning page is the tracker's open item |

## Sources

Paths under `docs/research/` and `docs/adr/` are in the owner's MISTTy lab repo, which is not public. Every other path is in the hub repo (the plugin catalog this page ships from).

1. docs/adr/0032-shell-sandbox.md, §Decision and §Rationale
2. docs/research/hub-port-briefs.md, §2.6
3. docs/research/plugin-hub-plan.md, step 8 and hook-contract table
4. docs/research/mistty-hub-catalog.md, row 5, and the plugin's tracker issues
5. vibe/core/tools/builtins/managed_shell/sandbox.py (the 2.x implementation, lab)
6. vibe/core/config/models.py (the 2.x config, lab)
7. README.md (hub root), the hook-contract table
8. AGENTS.md (hub root), the plugin rules
9. plugins/python/mistty-sandbox/README.md
10. plugins/python/mistty-sandbox/EXAMPLES.md
11. plugins/python/mistty-sandbox/ai.mistral.vibe/hooks.toml
12. plugins/python/mistty-sandbox/hooks/sandbox.py
13. plugins/python/mistty-sandbox/hooks/wrap.py
14. plugins/python/mistty-sandbox/hooks/hint.py
15. plugins/python/mistty-sandbox/plugin.json
16. plugins/python/mistty-sandbox/tests/
17. plugins/fixtures/mistty-sandbox/
18. plugins/javascript/mistty-sandbox/ (README, lib, utils, tests)
19. the 2.x project tracker, private; not public, cited for the incident only
20. hub git history: commits 3eaa8d0 (2026-12-01), f386be4 (2026-12-02), 4dd0181 (2026-12-04)
