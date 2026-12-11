---
name: orchestrate-workers
description: Load this skill when an agent or session must run worker sessions: dispatch tasks to them, steer them, monitor them, nudge idle ones back to work, land their commits, and guide them until a project completes.
---

# Orchestrate Workers

One session orchestrates; the worker sessions build. Workers are headless sessions in one worker host, `mistty workers`, on DeepSeek V4.1 Flash; an administrator session (Mistral Large 4, high thinking) sets how many each orchestrator gets. The orchestrator owns dispatch, steering, monitoring, landing, and cleanup. The workers own their slices. This skill is the rulebook for both sides of that line.

## 1. Division of labor

The orchestrator lands and assigns. Workers never push, never open PRs, never change issue states, never self-dispatch their next task. Any deviation (a self-push, a self-opened PR, a self-picked task) is overruled at once, with the rule restated in the correction.

### Dispatch checklist

The orchestrator clears every row before the order leaves:

| Check | What the order must carry |
| --- | --- |
| Prior work | `git log origin/main --grep=<issue>` run and read, so the worker does not redo a slice that already landed. |
| Scope | The issue id, the exact paths in scope, and the base commit the worker starts from. |
| Finish line | What the worker hands back, the files it may touch, and the checks the orchestrator runs before landing it. |
| Crosses a boundary | A change that crosses two languages, or a server and its client, carries a written plan the orchestrator reviews before the worker edits. See Boundary plan review below. |

### Boundary plan review

A worker that edits one side of a wire contract can break the other side without knowing it. So a slice that crosses a boundary starts with a plan: the files on each side, the fields that change, and the call path of any new code. The orchestrator reads it and answers before the worker edits. The review checks three things:

| Check | Question |
| --- | --- |
| Strict models on the other side | Does the other half parse the message with a model that rejects unknown fields, such as `extra="forbid"`? If so, that model changes in the same slice. |
| Lock ownership on the call path | Which lock does each new call take, and does a caller up the path already hold it? |
| One PR | Do both halves ship together in one PR? |

A typical catch: one half adds a field to a message, and the other half parses it with a strict model that would reject it and crash. Or a new notice calls a helper that takes a lock its caller already holds: a deadlock. A plan round catches both before any edit.

## 2. Where work happens

Workers work where the orchestrator puts them and never create worktrees of their own. If a task seems to need a different tree, that is itself the escalation: surface it, do not work around it. If the orchestrator moves the work, the worker carries its uncommitted changes there before committing.

## 3. Shared-tree discipline

Each worker stages and commits only its own files. Never `git add -A`; never stage another worker's uncommitted files; leave them untouched. File-disjoint slices run together as parallel workers in one checkout; slices that touch the same files or depend on each other stay sequential in dependency order.

## 4. Turn endings

Every worker turn ends with a commit or an explicitly named blocker. Never end a turn on a progress note. The orchestrator's dispatches carry this as a standing reminder.

## 5. No approval cycles

Workers run whatever checks the work needs (builds, scoped tests) without asking permission. Escalate only genuine blockers or contradictions between the spec and what is found, never for permission. The orchestrator answers gates and questions fast; nothing approval-shaped sits idle.

## 6. Orchestrator autonomy

Landing, gates, issue updates, rulings, and cleanup are the orchestrator's to make on the user's behalf, within the grants the user gave. Only user-reserved actions go up:

| Goes to the user | The orchestrator decides |
| --- | --- |
| Deletes of unmerged work | Landing |
| Protected-branch force-pushes | Gates |
| Ownership questions on tasks held elsewhere | Issue updates, rulings, cleanup |

## 7. Monitoring loop

Poll on an interval: wait about 60 s, read every worker's tail, report, repeat; nudge idle workers about every 3 minutes. Reports go in the main chat, never buried in reasoning.

Every report carries, per running worker, its current move and its plan: the slice it is landing, the artifact it writes, the commit it aims for. At every phase change, restate the remaining phase plan as a compact tree. Report every interval even when nothing changed.

### Verify before reporting

Every claim about state cites the check that proved it, run in the same turn: the command, the log record, the diff. No check, no claim. A tool call seen in a worker's tail is not its outcome: `gh pr create` in the tail does not mean the PR exists, `git push` does not mean it landed. Read the result, or run `gh pr list`, `git log origin/<branch>`, `git diff`. Facts the orchestrator cannot see, such as its own model settings, are stated as unknown.

This holds for reports to the user, messages to peers, and corrections to workers. Typical unchecked claims that turn out false: an import break called harmless that is a syntax error, a deleted line reported as added, a PR reported open after its creation was cancelled.

When gh or the GitHub API is unreachable (curl 000, ENOTFOUND, DNS outage), verify from git instead: `git fetch origin && git log origin/main --grep=<subject>` plus the squash commit on main, then report "verified via git log; gh unreachable". Never report a PR state you could not check, and never pass an unverifiable claim downstream as settled. A landing request for an already-merged PR is a no-op: check `git log origin/main` first, reply "already landed at <sha>", take no action. (insights 2026-12-10, K6: the 2026-12-08 DNS outage)

## 8. Steering mechanics

Steers queue behind a worker's active turn; they cannot interrupt it. A turn in flight can finish against a just-sent order, even commit or push before the order lands. Supersede on its end; never assume the queued order was seen. Steer idle workers back to their commit.

Start the host once, with the administrator's count: `mistty --workdir <checkout> workers --count <N> --model deepseek-v4-1-flash-1017 --title worker > <run folder>/workers.jsonl 2> <run folder>/workers.err &`, and record its PID. `workers.jsonl` lists each worker's session id and title, then one line per turn start and end. Stop the host by its recorded PID only, never by process name. The orchestrator must be an interactive `mistty` session in the same home, with `[session_peers] enabled = true`. Use the session tools: `list_sessions` to find workers and their status, `read_session` to read a tail, `send_to_session` to steer with precise orders (scope, files, rules, the commit expected). Keep orchestration state in a scratch file, updated at every landing and dispatch, so the run survives context compaction.

### One steerer per worker

A worker takes orders from exactly one session. Settle which one before the first dispatch; when the user has not named it, ask before anyone sends. Every other watching session, a supervisor included, sends its findings to the steerer and nothing to the worker. The steerer folds them into its own next message.

| Rule | Why |
| --- | --- |
| One correction in flight. The next one waits until the worker has acted on it and the steerer has read the diff. | A worker handed two corrections blends them: it takes part of one and part of the other and drops the rest. |
| No correction while the worker waits on an approval. | The message lands after the act it was meant to stop: a "do not commit" arrives after the commit. |
| A code fix goes out as a full replacement block or a restore-then-edit recipe, quoting the current file state. Never by line number. | A worker that patches by line number edits the wrong line once the file has moved. |

### Standing orders are never re-typed

A dispatch never re-states a standing order or a grant inline. It names the file and section that carries it ("per COMMON.txt rules 1-6", "per handover.md Grants"), and the worker reads it from disk. If an order or grant is not yet in a file, the steerer writes it into the run's COMMON.txt or handover.md first (with a date), then dispatches by reference. Re-typed orders drift and need supersedes lines; file orders do not. handover.md is the only record of grants: at session start, before the first dispatch, read its Grants section; a grant that lives only in a chat or steer line dies with that message's context. (insights 2026-12-10, K5)

## 9. Landing procedure

1. Review the worker's diff against its report.
2. Push the branch.
3. Open the PR per the repo's PR conventions.
4. Merge per the repo's merge style.
5. Clean up after the merge: delete remote and local branches, remove worktrees, `git fetch --prune`, except branches still in use by remaining slices.
6. Close the issue per the repo's tracker format; issues that continue across slices get progress comments instead.

## 10. Known failure modes and countermeasures

| Failure mode | Countermeasure |
| --- | --- |
| (a) Idle on a progress note mid-slice | Rescue steer restating "carry through to the commit this turn". |
| (b) Missing uncommitted work | Check the tree, commits, and stashes before accusing; a worktree the worker was told not to create is the first suspect. |
| (c) Checkout races | Never switch or rebase branches in a shared checkout while workers hold it; defer branch surgery to a quiet boundary. |
| (d) Watcher or docs commits riding worker PRs | Benign, let them ride. |
| (e) Conflicting sibling PRs on the same files | Land one, rebase the other. |
| (f) A worker that acknowledges a rule then breaks it | The correction restates the acknowledged rule and asks for an accounting line in its next report. |
| (g) Worker silent past two poll intervals, or spinner live with no output for over 10 minutes | Steer once: "continue the brief from its file, or end on <TAG>-STOP-BLOCKED: <reason>". If still silent after one more interval, interrupt the turn and re-dispatch the step from its brief file to a fresh worker. Never nudge the same silent worker a third time. (insights 2026-12-10, K3) |

## 11. State keeping

The orchestration todo list advances at every landing, dispatch, and phase change. The scratch file holds standing orders, workers and their tasks, landed PRs, branch state, the remaining menu, and the landing procedure, rewritten rather than appended.
