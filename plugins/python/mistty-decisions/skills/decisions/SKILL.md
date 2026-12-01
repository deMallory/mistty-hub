---
name: decisions
description: Log a decision line before acting on a call no human answered, and name every open line in the final report of a task. Guidance for the model, not a user command.
user-invocable: false
allowed-tools: bash
---

# Decisions

## When to log

Write a line through `mcp_decisions.decision_log` before you act on a call no human answered. The tool description holds the full list. The short form: a standing grant is not an answer, it said yes to a program, not to this call; logging never blocks you.

## Open lines in the final report

In the final report of a task, name every decision line still open (not ratified or reversed), with its id and summary. Check the open lines yourself with the CLI, and tell the user how to settle them: `python3 bin/decisions.py list`, then `ratify <id>` or `reverse <id>`.

The CLI sits at `../../bin/decisions.py` from this skill's base directory. Run it with `python3` and the absolute path:

```bash
python3 <base>/../../bin/decisions.py list
python3 <base>/../../bin/decisions.py ratify <id>
python3 <base>/../../bin/decisions.py reverse <id>
```
