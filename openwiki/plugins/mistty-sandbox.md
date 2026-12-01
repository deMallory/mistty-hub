---
type: plugin
title: mistty-sandbox deep dive
description: How mistty-sandbox wraps approved shell commands in an OS sandbox on macOS and Linux, what stays writable, and how the model learns of a refusal.
tags: [mistty-sandbox, hooks, sandbox, security]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T10:20:51.817Z
sources:
  - id: openwiki-source-46f8a5e7c3a47fe78bbb24d1
    resource: repo://plugins/python/mistty-sandbox/ai.mistral.vibe/hooks.toml
  - id: openwiki-source-a3fa55817bf14bb57b2af985
    resource: repo://plugins/python/mistty-sandbox/EXAMPLES.md
  - id: openwiki-source-186a2e26c3662da9d8a74f59
    resource: repo://plugins/python/mistty-sandbox/hooks/hint.py
  - id: openwiki-source-a139933da13fd53945ecf523
    resource: repo://plugins/python/mistty-sandbox/hooks/sandbox.py
  - id: openwiki-source-c69e68c8ce478fedd75da783
    resource: repo://plugins/python/mistty-sandbox/hooks/wrap.py
  - id: openwiki-source-8a2733bf40e62ce8f76a2901
    resource: repo://plugins/python/mistty-sandbox/README.md
generated: { by: "vibe", at: "2026-11-27T10:20:51.817Z" }
---

# mistty-sandbox

mistty-sandbox runs each `bash` and `process.start` command inside an OS
sandbox: `sandbox-exec` on macOS, `bwrap` on Linux. Reads stay open. Writes go
to the session folder, its git worktree, temp dirs and the paths you add. A
missing binary runs the command unsandboxed and says so.

## File map

| Side | Files |
| --- | --- |
| Python | `hooks/wrap.py` (pre_tool entry), `hooks/hint.py` (post_tool entry), `hooks/sandbox.py` (367 lines: config, policy, profile) |
| TypeScript | `hooks/wrap.ts`, `hooks/hint.ts` (entries), `lib/sandbox.ts` (the core), `types/{deps,policy}.ts`, `constants/{policy,denials,limits,notices}.ts`, `utils/{shell,toml}.ts` |

## Hooks

| Hook | Type | Does |
| --- | --- | --- |
| `sandbox-wrap` | `pre_tool` | Rewrites the approved command to run inside the sandbox |
| `sandbox-hint` | `post_tool` | After a refused write or host, tells the model how to get it |

## On and off

The sandbox is off until you turn it on, in
`~/.vibe/mistty-hub/sandbox/config.toml`: `enabled = true`, plus
`writable_paths = ["~/extra"]` and `network = "deny"` if you want them. The
wrap is silent while off.

## The wrap and the approval

The writable roots come from the session folder, its git worktree, the temp
dirs and the configured paths, expanded once per call. The network is open
unless the config denies it. Vibe checks approval against the rewritten
command, so an allowlisted command asks once wrapped: with `bash` on `ask`,
every shell call asks.

A missing `sandbox-exec` or `bwrap` runs the command unsandboxed and prints
a notice, so the sandbox never turns a missing binary into a silent pass.

## The hint

When the sandbox refuses a write or a host, the `post_tool` hint goes after
the shell's own output and names the way to get the refusal lifted. It never
retries the command.

## Tests and install

Python twin: `python3 -m unittest discover -s plugins/python/mistty-sandbox/tests`
from the hub root. TypeScript twin: `node --test
plugins/javascript/mistty-sandbox/tests`. Both answer the fixture corpus
under `plugins/fixtures/mistty-sandbox/`: `hook/` wrap and hint outcomes,
including a denied write, a denied host and a missing binary.

Install: `python3 scripts/install.py mistty-sandbox`, then start a new Vibe
session.

## Examples

A worked demo lives at `plugins/python/mistty-sandbox/EXAMPLES.md`. With the
sandbox on, the session is asked to append a word to a file outside the allowed
roots. The wrapped command fails with the OS refusal, nothing lands on disk,
and the post_tool hint names the one fix: the user adds the path to
`writable_paths` in the config. The model does not retry around the refusal;
the masked excerpt is the live capture.
