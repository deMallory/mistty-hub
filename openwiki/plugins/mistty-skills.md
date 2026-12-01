---
type: "Reference"
title: "mistty-skills"
openwiki_generated: true
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T10:20:51.817Z
sources:
  - id: openwiki-source-142ad436c2ec13070f2f0cb9
    resource: repo://plugins/python/mistty-skills/EXAMPLES.md
  - id: openwiki-source-836b960f06301d809857b141
    resource: repo://plugins/python/mistty-skills/plugin.json
  - id: openwiki-source-b444aa7effc9014b5b8c87fb
    resource: repo://plugins/python/mistty-skills/README.md
  - id: openwiki-source-0461db4b46c8bbcb93ec0c24
    resource: repo://plugins/python/mistty-skills/skills/pr-rust-lesson/SKILL.md
  - id: openwiki-source-64a466dba4dc71c5399bd05f
    resource: repo://plugins/python/mistty-skills/skills/write-design-doc/SKILL.md
generated: { by: "vibe", at: "2026-11-27T10:20:51.817Z" }
---


# mistty-skills

mistty-skills bundles eight skills that work in any repo. Vibe names them
`mistty-skills:<skill>`. The plugin is skills alone: its manifest declares no
hooks and no MCP server, and there is no JavaScript twin yet.

## The eight skills

| Skill | For |
| --- | --- |
| `write-design-doc` | Implementation-ready design proposals under `docs/design`, with a bounded decision review before drafting |
| `write-adr` | Architecture Decision Records under `docs/adr`, when a decision or convention must be recorded |
| `write-tests` | Tests with proper decoupling: ports and adapters, fakes over mocks, characterization before refactor |
| `mutation-check` | Prove a fix's tests catch the fix: break it on purpose, see red, revert, see green |
| `python-style` | Typed, modern Python 3.12+ conventions: style, hints, imports, logging, errors, file I/O |
| `ci-supply-chain` | Git workflow, CI and GitHub Actions, dependency and image pinning, external binary downloads |
| `orchestrate-workers` | Run worker sessions: dispatch, steer, monitor, nudge, land commits until the project completes |
| `pr-rust-lesson` | Every PR body in a repo that wants Rust lessons carries a short lesson, pitched at `RUST_LEVEL` from the repo's `AGENTS.md`, beginner by default |

## How it is built

One folder per skill under `skills/<skill>/SKILL.md`, the layout every Vibe
plugin uses, plus the manifest with `toolNamespace mistty_skills`. Because a
plugin with no hooks ships no `_shared/` copy, the plugin folder is just the
manifest, the README and the eight skill folders.

## Install

From the hub root: `python3 scripts/install.py mistty-skills`, then start a
new Vibe session. Skills load at session start, like hooks would.

## Examples

A worked demo lives at `plugins/python/mistty-skills/EXAMPLES.md`. Asked to
review a stray Python file's style, the session loads
`mistty-skills:python-style` first, then answers with findings that each map to
a rule in the skill: the mutable default with a test proving it, the unused
import, the missing type hints, the main guard. The plugin is skills alone, no
hooks and no server, so the review follows the skill's rules instead of the
model's habits.
