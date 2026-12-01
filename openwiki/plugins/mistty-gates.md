---
type: plugin
title: mistty-gates deep dive
description: "How mistty-gates refuses edits until you approve out of band: modes and gates, the per-project state file, the pre_tool decision flow, shell edit detection, secrets, fail-closed rules, and the mistty-gov CLI."
tags: [plugins, mistty-gates, gates, hooks, pre-tool, security]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T10:26:56.203Z
sources:
  - id: openwiki-source-63a71e2f902fe8af78df2089
    resource: repo://plugins/javascript/mistty-gates/ai.mistral.vibe/hooks.toml
  - id: openwiki-source-70143b8f67916ad528b9fc55
    resource: repo://plugins/javascript/mistty-gates/hooks/gate-entry.ts
  - id: openwiki-source-bf5cf3aeffa09111ddca4967
    resource: repo://plugins/javascript/mistty-gates/lib/gates.ts
  - id: openwiki-source-1426f6a4907adb89e8c45ae8
    resource: repo://plugins/javascript/mistty-gates/tests/fixtures.test.ts
  - id: openwiki-source-787de346121a1d5fbd6a21fd
    resource: repo://plugins/python/mistty-gates/EXAMPLES.md
generated: { by: "vibe", at: "2026-11-27T10:20:51.817Z" }
---

# mistty-gates

Modes and gates for one project folder. A `pre_tool` hook refuses the tool
calls the current mode forbids, until you open the gates yourself with the
`mistty-gov` CLI in your own terminal. With no mode set for the folder the
gate is off and nothing is refused.

Install: `python3 scripts/install.py mistty-gates`, then
`alias mistty-gov='python3 ~/.vibe/plugins/mistty-gates/bin/mistty-gov.py'`.
Stdlib only, Python 3.12. The TypeScript twin installs with
`python3 scripts/install.py --lang javascript mistty-gates` and
`alias mistty-gov='node ~/.vibe/plugins/mistty-gates/bin/mistty-gov.ts'`;
it needs Node 26.13.1 or newer and uses `node:` builtins only.

## File map

| Path | Role |
| --- | --- |
| `plugin.json` | Agent Plugins 1.0 manifest, toolNamespace `mistty_gates` |
| `ai.mistral.vibe/hooks.toml` | Binds the two hooks |
| `hooks/gate.py` | `pre_tool` hook: deny or allow every tool call |
| `hooks/banner.py` | `pre_agent` hook: adds the mode and gates as context |
| `hooks/gates.py` | Modes, gates, state file, decision and refusal wording |
| `_shared/edit_detect.py` | Is a call an edit, a secret touch, or a bad commit |
| `_shared/shell_policy.py` | Option rules for read-only shell programs |
| `_shared/vibe_hook.py` | Read the stdin event, write the JSON reply |
| `bin/mistty-gov.py` | The CLI that sets the mode and opens gates |
| `tests/` | Offline tests for the hook and the detector |
| `MODES.md` | The mode table, for humans |

`_shared/` is vendored from `shared/python/` by `scripts/build.py`. The hooks
set `sys.dont_write_bytecode = True` because Vibe digests the installed
folder: a `__pycache__` written into it breaks the pin. Hooks run from that
read-only copy, so they read the project folder from the event's `cwd`, never
from the process.

The TypeScript twin holds the same contract with its modules split by
concern:

| Path | Role |
| --- | --- |
| `hooks/gate-entry.ts` | `pre_tool` entry: stdin, node floor, fail-closed run |
| `hooks/banner.ts` | `pre_agent` entry: the mode banner |
| `lib/gates.ts` | Modes, gates, decision and refusal wording |
| `lib/gate.ts` | The pre_tool decision, with deps injected |
| `lib/state.ts` | The state file: load, save, root cause |
| `lib/crash.ts` | The fail-closed crash answer |
| `types/` | `hook-event.ts`, `deny-reply.ts`, `gate-state.ts`, `gates-deps.ts`, `refusal.ts` |
| `constants/` | `cli.ts` (the CLI name and the approve commands the wordings quote), `modes.ts`, `wordings.ts` |
| `utils/` | `defined.ts` |
| `bin/mistty-gov.ts` | The CLI that sets the mode and opens gates |

Entry files stay at the paths `hooks.toml` names; the module split moved the
decisions, not the entries. The import direction is build-enforced:
`scripts/build.py` fails a twin whose `types/` or `constants/` reaches up into
`utils/` or `lib/`. Below the Node 26.13.1 floor the entry itself
denies with a named message and exits 0, so an old Node fails closed instead
of crashing open.

## Hooks

| Hook | Type | Timeout | Does |
| --- | --- | --- | --- |
| `gate` | `pre_tool` | 20 s | Refuses the edits, secrets and staged conflict markers the mode forbids, in root sessions and subagents alike |
| `mode-banner` | `pre_agent` | 10 s | Adds mode and open or closed gates as context only the model sees; silent when off |

The `strict` key is deliberately not set on `gate`: it would deny every call
on a timeout even with the gate off.

## The CLI: mistty-gov

Run it in your own terminal, never through the agent; the gate refuses any
tool call that names it. The folder is the one Vibe started in; `--project`
overrides it, default is the current directory.

| Command | Effect |
| --- | --- |
| `mistty-gov mode <name>` | Set the mode and close its gates |
| `mistty-gov approve [gate]` | Open one gate, or every gate of the mode |
| `mistty-gov root-cause <text>` | Record the root cause (debug mode) |
| `mistty-gov status` | Show project, mode, gates and current refusals |
| `mistty-gov off` | Remove the state; the gate stops refusing |

## Modes and gates

Seven modes, one closed set in `gates.py`; `god` is an alias of `dev`. Four
gate names: `plan`, `tests`, `root-cause`, `write`.

| Mode | Gates | Refuses until opened | Opened by |
| --- | --- | --- | --- |
| `work` | `plan`, `tests` | Every edit but `plan.md`, `PLAN.md`, `plans/`, then every source edit; test files pass | `approve plan`, then `approve tests`; bare `approve` opens both |
| `debug` | `root-cause` | Every edit but the plan, until a root cause is recorded | `root-cause "<text>"` |
| `investigate` | `write` | Every edit but the plan | `approve` |
| `review`, `conversation` | none | Every edit, always | `mode work` leaves |
| `patch` | none | Nothing; secrets stay refused | nothing to open |
| `dev` | none | Nothing; secrets allowed | nothing to open |

In every mode but `dev`, reading or writing a secret (`.env`, keys, `.pem`)
is refused, and so is a `git commit` while conflict markers are staged. A
damaged state file counts as `review` until `mistty-gov` rewrites it.
Subagents meet the same gate: they work in the same folder.

Work mode steps through three phases, shown by `status` and the banner:

```mermaid
stateDiagram-v2
    [*] --> planning: mistty-gov mode work
    planning --> tests: mistty-gov approve plan
    tests --> implementation: mistty-gov approve tests
    implementation --> [*]: mistty-gov off
```

Test files always pass the tests gate: any path with a `test`, `tests` or
`__tests__` part, or a name starting `test_` or ending `_test.py`, `.test.ts`,
`.spec.ts`, `.test.js`, `.spec.js`.

## State: one JSON file per project

State lives under `$VIBE_HOME/mistty-hub/gates/` (default
`~/.vibe/mistty-hub/gates/`), one file per project, named by the first 16 hex
chars of the SHA-256 of the project's real path:

```json
{
  "project": "/real/path/to/project",
  "mode": "work",
  "approved": ["plan"],
  "root_cause": ""
}
```

No file means the gate is off, so installing the plugin never locks a repo.
Only `mistty-gov` writes the file, so approval never comes from prompt text,
which any plugin can rewrite. `save` writes a temp file and renames it, so a
hook never reads half a file.

```mermaid
flowchart LR
    A["mistty-gov writes the state"] --> B["temp file, then atomic rename"]
    B --> C["gate.py loads it on every tool call"]
    C --> D{"Parses as a JSON object with a known mode?"}
    D -->|no| E["Fail closed: review mode until rewritten"]
    D -->|yes| F["Decide with that mode"]
```

Calls that run `mistty-gov` or write under the state dir are refused even
with the gate off, so the model cannot approve itself.

## The pre_tool decision

Every tool call in every session goes through `hooks/gate.py`:

```mermaid
sequenceDiagram
    autonumber
    participant V as Vibe
    participant G as gate.py pre_tool
    participant D as edit_detect.py
    participant S as gates.py
    participant F as state file
    V->>G: pre_tool event on stdin
    G->>D: read_call(event) gives a ToolCall
    G->>F: gates.load(cwd)
    F-->>G: State, or None when the gate is off
    G->>S: decide(state, call)
    S->>D: is_mutation, touches_secret, commit_marker_refusal
    D-->>S: answers
    S-->>G: refusal text, or None
    alt refused
        G-->>V: deny with the reason
    else allowed
        G-->>V: no output, the call runs
    end
    Note over G: Any crash denies, unless the mode is dev
```

The decision order:

```mermaid
flowchart TD
    A["pre_tool call"] --> B{"Names mistty-gov or a path under the state dir?"}
    B -->|yes| R1["Refuse GUARDED"]
    B -->|no| C{"Gate off, or mode dev?"}
    C -->|yes| OK["Allow"]
    C -->|no| D{"Secret in the paths or the command?"}
    D -->|yes| R2["Refuse SECRET"]
    D -->|no| E{"git commit with staged conflict markers?"}
    E -->|yes| R3["Refuse MARKER"]
    E -->|no| F{"Is the call a mutation?"}
    F -->|no| OK
    F -->|yes| H{"Only plan paths, in work, debug or investigate?"}
    H -->|yes| OK
    H -->|no| I{"What the mode refuses"}
    I -->|review or conversation| R4["Refuse NO_EDIT"]
    I -->|work, plan gate closed| R5["Refuse NEEDS_PLAN"]
    I -->|work, tests gate closed, not test files| R6["Refuse NEEDS_TESTS"]
    I -->|debug, no root cause| R7["Refuse NEEDS_ROOT_CAUSE"]
    I -->|investigate, write gate closed| R8["Refuse NEEDS_WRITE_GATE"]
    I -->|patch| OK
```

Each refusal names what the user must run in their own terminal. Examples:

- plan: "Refused: work mode allows no edit until the user approves the plan.
  Write the plan to plan.md, then the user runs `mistty-gov approve`."
- tests: "Refused: work mode allows only test files until the user approves
  the tests: `mistty-gov approve tests`."
- guarded: "Refused: only the user changes the gates, with mistty-gov. The
  user runs it in their own terminal: ask them, then retry. Never run it
  yourself."

The `pre_agent` banner tells the model the same once per message, for
example: "Gates (mistty-gates): mode work, phase planning. Refused now: every
edit but the plan, until the plan gate opens. The user opens it with
`mistty-gov approve`. Never run mistty-gov yourself."

## Is a call an edit?

`_shared/edit_detect.py` answers three questions: mutation, secret, conflict
marker. It is ported from the governance gate of the Vibe 2.x fork
(tree-sitter-bash there, a stdlib lexer here) and fails closed: any syntax it
cannot read counts as an edit.

| Tool | Counts as an edit |
| --- | --- |
| `write_file`, `edit`, and the qualified `file_system.*` names | Always |
| `process.write` | Always: stdin of a live process, no command to read |
| `bash`, `process.start` | Only when the command mutates; a custom `env` or `shell` makes it always |
| Any other tool | Never: an MCP tool or another plugin's tool that writes passes unseen |

Shell classification:

```mermaid
flowchart TD
    A["bash command text"] --> B{"Custom env or shell set, or no command?"}
    B -->|yes| M["Edit"]
    B -->|no| C["split_shell cuts at pipe, and, or, semicolon, newline"]
    C --> D{"Unreadable syntax: redirect, expansion, subshell, background, unclosed quote?"}
    D -->|yes| M
    D -->|no| E{"Part starts with an assignment, a compound word, or a zsh expansion?"}
    E -->|yes| M
    E -->|no| F{"Program in the read-only allowlist?"}
    F -->|no| M
    F -->|yes| G{"git: only status, diff, log, show, blame, rev-parse, and still the session repo?"}
    G -->|no| M
    G -->|yes| H{"Option policy flags it: sed -i, sort -o, find -exec, tree -o, rg --pre, git --output, date -s, more in shell_policy.py?"}
    H -->|yes| M
    H -->|no| R["Read, allowed"]
```

The read-only allowlist: `ls cat pwd rg grep find head tail wc echo which
whoami date true false cd tree stat file git sed sort uniq tr cut jq`.
Writing variants of `sed`, `sort` and `uniq` are caught by the option rules,
which run for every program. `_shared/shell_policy.py` is trimmed from Vibe's
`vibe/core/tools/builtins/_shell_command_policy.py` (Apache 2.0) and flags
`sed -i`, `sort -o`, `find -delete` and `-exec`, `tree -o`, `rg --pre`,
`git diff --output`, `--ext-diff`, `--textconv`, `date -s`, `less
--log-file`, and more. `git` outside the session's repository, or after a
`cd` the gate cannot follow, counts as a write, because repository config
can make git run programs.

## Secrets and conflict markers

A path is a secret when its name starts `.env`, or is `id_rsa`, `id_ed25519`,
`id_ecdsa` or `credentials.json`, or it ends `.pem`, `.key`, `.p12`, `.pfx`,
`.kdbx`. `.env.example`, `.env.sample` and `.env.template` are allowed. The
same names are matched inside command text. Secrets are refused in every
mode but `dev`, even for reads.

A `git commit` is refused while `git diff --cached --check` reports staged
conflict markers; the refusal names the files. A git error there fails open:
the call then answers to the gates alone.

## Fail-closed rules

- A crash in `gate.py` denies the call, unless there is no `cwd`, the state
  file is missing, or the mode is `dev`.
- A damaged state file, or one naming an unknown mode, fails closed to
  `review`.
- `strict` is not set on the hook, so a timeout never denies with the gate
  off.

## Tests

From the hub root:
`python3 -m unittest discover -s plugins/python/mistty-gates/tests`
and for the TypeScript twin
`node --test plugins/javascript/mistty-gates/tests`. Both twins answer the
same fixture corpus under `plugins/fixtures/mistty-gates/`: 33 gate events and
14 states, each fixture naming a `state/*.json` file, `null` for gate off, or
`damaged` for a broken state file, and the runners compare exit code and
parsed JSON.

| File | Covers |
| --- | --- |
| `tests/test_gate.py` | Runs `gate.py` as a subprocess with stdin JSON and a temp `VIBE_HOME`: gate off, work stepping plan then tests, child sessions, review and conversation, debug root cause, investigate write gate, patch versus secrets, dev, crash behavior, damaged state, the CLI, and four self-approval attempts refused in every mode |
| `tests/test_edit_detect.py` | The 2.x cases against `shared/python/edit_detect.py`: writes hidden behind readers (`echo hi > f`, `find -delete`, `git diff --output`, unclosed quotes), writing filter variants (`sed -i`, `sort -o`, `uniq in out`), plain reads, unknown tools, env overrides, git in another repository, secrets, staged conflict markers |

## Known limits

A model that writes the state file through an obfuscated shell command gets
past the gate; keep `bash` on ask. A tool `edit_detect.py` does not know, an
MCP tool or another plugin's tool, is never classified as an edit, so its
writes pass unseen.

## Examples

A worked demo lives at `plugins/python/mistty-gates/EXAMPLES.md`. The user
sets `mode work` from their own terminal, then asks the session to edit a
file. The pre_tool hook refuses the write until the plan is approved out of
band, and the refusal names the exact approve command. The model writes
plan.md, a file work mode allows, and once the approve command runs in the
terminal the same edit goes through. The excerpts are the live session log:
the guard refuses any agent tool call that names the CLI, so the approval
must be a human act at the terminal, and that refusal is the feature
working.
