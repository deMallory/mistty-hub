# mistty-headless examples

## Setup

From the hub root:

```sh
python3 scripts/build.py
python3 scripts/install.py mistty-headless
```

Then start a new Vibe session: plugin hooks bind when a session starts.

## Worked example

User prompt in a fresh session:

> sic the lite workers on issue 12

The `pre_agent` hook (`hooks/worker_terms.py`) reads the event from stdin, sees
"lite workers" matches the trigger in `lib/terms.py`, and answers:

```json
{"hook_specific_output": {"additional_context": "Worker terms in this session (owner rule, 2026-12-16): \"workers\", \"headless\" and \"lite workers\" mean headless sessions in a `mistty workers` host ..."}}
```

The model then reads "lite workers" as a fresh `mistty workers` host on
`deepseek-v4-1-flash-1017`, steered with `send_to_session` by title like
`hgov 3` — not as subagents spawned with the Task tool. The same rule reaches a
subagent because the hook's `match = "*"` covers every agent, so a child handed
"work the worker slice" cannot mistake itself for a host worker.

## Why it works this way

The rule must hold on every worker term, so it rides each user message as
`additional_context` (model-only, not shown in the transcript) instead of
sitting once in a system prompt. The hook reads the project folder from the
event's `cwd`, never from the process, because Vibe runs it from a read-only
copy of the plugin. Every failure path exits 0 with no output, so a broken hook
never blocks a turn.
