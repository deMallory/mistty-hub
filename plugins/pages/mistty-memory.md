# mistty-memory

mistty-memory is a plugin for Vibe (Mistral's host CLI) that keeps one fact per record, keyed `type/scope/subject`, in an append-only JSONL log (one JSON object per line) under `$VIBE_HOME/mistty-hub/memory/` (default `~/.vibe/mistty-hub/memory/`). A recall hook runs before each main-session turn and sends matching records that session has not already received. [31] [34]
Agents forget: "duplicate memories pile up; rules and instructions saved in memory are not respected later; context injection alone does not fix either." [1]
The plugin is homemade because a Vibe hook may use only the Python 3.12 standard library, may not call a model of its own, and cannot load a vector database. [27] [24] [26]

## Why it exists

A saved rule is later ignored. A new session writes the same fact again. Injecting more text does not fix either. [1]

Five survey findings, quoted with their section names, and the numbers those sections report:

1. "Documented limits: duplicates, stale facts, ignored rules." "Saved rules are injected, never enforced." Anthropic's docs, quoted there: “context, not enforced configuration”. OpenAI tells users that must-follow rules belong in AGENTS.md (the repo's agent convention file). Six further Claude Code issues report rules or memory ignored. [2]
2. Same section: "Live-turn writes duplicate and go stale, so every vendor added an offline pass." Claude Code Auto Dream (an offline consolidation pass), Codex phase 2, Honcho dreaming, ChatGPT duplicate reports. Hard caps then drop the newest entries: Claude Code loads "200 lines or 25 KB" of the index; Codex injects about 5K tokens. [2]
3. "Stored rules are context, and context adherence falls with length and turns." PrefEval (a published preference-following benchmark), 3,000 preference and query pairs, 10 models, up to 100k tokens: "Zero-shot preference following under 10% at 10 turns (about 3k tokens) for most models". With a reminder at 10 turns the same models reach 0.45, 0.91 and 0.98; at 300 turns (103k tokens) the reminder collapses to 0.02 and 0.05 for the first two. Multi-IF: o1-preview 0.877 at turn 1 to 0.707 at turn 3, 4,501 conversations. "LLMs Get Lost in Multi-Turn Conversation": average 39% drop versus single turn. IFScale: best model 68% at 500 instructions. MultiChallenge: best frontier model 41.4%, all under 50%. Lost in the Middle, GPT-3.5 at 20 documents: 75.8% first, 53.8% middle. [3] [4]
4. "Verdicts on the design idea." Idea: "Duplicates come from the extractor, not from the store." Verdict: holds. Letta and Claude Code share a file layout and both dedup by periodic audit. Mem0's extractor says “when in doubt, extract”. The survey's verdict: the write gate is the fix. The plugin's four-week soak has not started. [5] [26]
5. Same verdicts. Idea: "Rules saved in memory are not respected because injection is the only mechanism." Verdict: holds. PrefEval under 10% zero-shot; Multi-IF decay per turn; seven Claude Code issues (survey §7.2; §3 names six further). A memory-based enforcer is only partly a fix: a verifier pays when it carries information the generator lacked; a deterministic check is the strongest signal; a small judge on one prose rule has no published accuracy. [5] [22]

The survey's last row in section 3: "No benchmark measures the duplicate rate of a store, or rule adherence from memory in a coding agent." [2]

On the owner's own tree, the only cross-session memory was a hand-edited `MEMORY.md` (a markdown file at the repo root): 931 lines, 12 H2, 97 H3 entries, no ids, no schema. Ten near-duplicate pairs by H3 title. The grants group restates “no force push, no amend” five times. [6] [7] [4]

Conflict resolution is weak in the published numbers: MemoryAgentBench FactConsolidation, GPT-4o agents, about 60% single-hop, at most 7% multi-hop. [2] [4]

LoCoMo, the ranking vendors quote, does not rank systems. An audit found 99 of 1,540 answers (6.4%) wrong; the judge accepted 62.81% of deliberately wrong topical answers. Each vendor uses its own answer model, judge and prompt. [8]

## What it does

Python and JavaScript implementations (twins: same plugin name and toolNamespace, one installed in place of the other) share the plugin `name` `mistty-memory`, the `toolNamespace` `mistty_memory` (the plugin id Vibe uses for tools), the record schema and JSON bytes, ladder, BM25 word ranking, and hook points. The parity test runs the same steps through both twins and compares store files byte for byte on its ASCII fixtures. The text helpers are aligned where the audit found drift: content hashes fold Python whitespace (including U+0085 and U+001C-U+001F) to one space, number flips use Unicode decimal digits, recall budgets count code points rather than UTF-16 units, and `~user` expansion follows the account home; `normalize` character tables can still differ when Python and Node ship different Unicode versions. [31] [32] [33]

Types are `rule`, `preference`, `correction`, `decision`, `project_fact`, and `reference`. Scope is this repo or `global`. [34]

At `session_start` (main sessions only), `memory-session-start` injects the current repo and global `current()` rule records once, most seen first, capped at 60 rules, 200 lines and 40,000 characters. Before each main-session turn, the `memory-recall` hook runs on `pre_agent` (Vibe's hook before the model runs; `match = "main"` means the main session only). It ranks `current()` repo and global records against the prompt with BM25 and sends the best matches as `additional_context` (extra text Vibe injects for the model). Both hooks share the per-session sent-hash file, so each record is sent at most once per session. A later turn can still send a record that the cap or the character budget skipped. `recall_text` skips hashes already stored under `memory/sessions/`; it does not disable the hook after the first turn. [36] [37] [34]

Two doors write memory. The `memory` skill (a named instruction pack the model can run) runs CLI `add` when the user states something to keep. Capture scores typed prompts into candidates; with `capture_auto_write` on (the default during the soak) each candidate runs through the same dedup ladder and may write the store, while still appending its verdict and action to `candidates.jsonl` and `measures.jsonl`. Set `capture_auto_write: false` in `$VIBE_HOME/mistty-hub/memory/config.json` to keep log-only candidates that the user confirms with CLI `accept`. Capture always types the candidate as `rule` / `repo`, even when the sentence is a preference or a URL. The capture hook writes no stdout, so the model is not told that a candidate was scored. The skill documents `add`, `list`, and `forget`; `candidates` and `accept` are CLI-only. [40] [42] [39] [46]

From the plugin README the Python command is `python3 bin/mistty-memory.py add|list|forget`. The CLI module also documents `candidates` and `accept <id>`. The JavaScript twin's README stores records with `node ~/.vibe/plugins/mistty-memory/bin/mistty-memory.ts add|list|forget`. [44] [39] [62]

The user sees the model's later answer, plus CLI lines `stored:` / `seen again:` / `contested:` / `refused:`, `list`, and `forget`. Those verbs are from CLI `add`. EXAMPLES.md shows the model writing `Stored:` in prose after the skill runs `add`; that is not capture. A rule may carry one check that denies a tool call or sends a main-session reply back. [39] [40] [42] [44]

It costs no extra API key by default: the hooks make no outbound model call unless `capture_classifier`, `dedup_judge` or `prose_judge` is set to `shadow`. Stage 2 adds the Mistral client foundation (`lib/mistral.py` and `lib/mistral.ts`): EU endpoint default, `MISTRAL_API_KEY` or `config.json` key, 30 EUR daily budget, retries, strict JSON Schema, content-hash cache and secret-free `model_call` rows. Stage 3A adds the optional capture classifier shadow pass (`capture_classifier: "shadow"`): a Mistral 5 Nano triage gate, then Ministral 3 8B typed extraction, logged to `shadow.jsonl` without changing the store; prompts are redacted and capped at 4000 code points. Stage 3B adds the optional dedup residue judge (`dedup_judge: "shadow"`): up to five unresolved contested pairs per turn go to Ministral 3 8B and log verdict and reason to `shadow.jsonl` only; `eval --dedup-labels` reports judge agreement and false supersedes. Stage 3C adds the optional prose rule judge (`prose_judge: "shadow"`): up to three unchecked rules per main-session turn are judged against the reply with Shieldstral 1.0 3B and a Ministral 3 8B fallback, logging verdict and redacted `how_to_apply` to `shadow.jsonl` only; `eval --prose-labels` reports agreement, false blocks and retries. Stage 3D adds the curator (`curator: "off" | "shadow" | "active"`, default off, explicit CLI `curate [--json]` or scheduled worker, not every turn): deterministic exact-duplicate merge and 90-day one-off expiry plus a Mistral Batch API contested-pair digest at 50% price, shadow proposals in `shadow.jsonl`, secret-free `curator` rows in `measures.jsonl`, and active apply that never deletes (supersede writes a successor snapshot). Python hooks use the 3.12 standard library only. The JavaScript twin's floor is Node 24.1.0; its README says Node 24 or newer. State lives on disk under `~/.vibe/mistty-hub/memory/` as an append-only log; the optional curator closes stale or duplicate records with superseded snapshots and keeps history, and active mode waits for its dry-run gate. The host this page describes is official Vibe 3.1.4 or later. There is no slash command and no statusline (no extra status-bar item). Install from the hub (this plugin catalog) root: `python3 scripts/install.py mistty-memory`, or `python3 scripts/install.py --lang javascript mistty-memory` for the JavaScript twin. One twin replaces the other in `~/.vibe/plugins/mistty-memory`. The hub README states the license as Apache 2.0. [24] [27] [61] [62] [28] [44]

Live session, verbatim from EXAMPLES.md: [45]

```text
> Remember that this project indents with tabs.
Stored: this project indents with tabs, record rule/repo/indent-with-tabs.
> What indentation does this project use?
Tabs, per your rule from the last session. The tab rule comes from your
instruction, not the code.
```

The model stored through the `memory` skill, which runs the CLI `add` path. The recall hook fed matching records as context on the next message. [45] [40]

Same fact stored with the CLI, then the recall hook twice in one session. Verbatim from an isolated temp-store probe (real store untouched). `$TMP` in that listing is the temp home, not the user's store:

```
== add ==
stored: rule/repo/indent-with-tabs e6141520bbb52ed1
== list ==
e6141520bbb52ed1  current    x1   rule/repo/indent-with-tabs
    This project indents with tabs.
== recall session s1 ==
{"hook_specific_output": {"additional_context": "Records from Mistty memory that match this message, best match first:\n- This project indents with tabs.\n  How to apply: Use tab characters, not spaces."}}
== recall again, same session ==
stdout bytes: 0
== store files ==
$TMP/home/mistty-hub/memory/5c52707c04b5469b/records.jsonl
$TMP/home/mistty-hub/memory/sessions/s1.json
== records.jsonl line ==
{"key": "rule/repo/indent-with-tabs", "type": "rule", "scope": "repo", "subject": "indent-with-tabs", "statement": "This project indents with tabs.", "why": "", "how_to_apply": "Use tab characters, not spaces.", "status": "current", "valid_from": "2026-12-01", "valid_to": null, "superseded_by": null, "contested_with": null, "content_hash": "e6141520bbb52ed1", "source": {"origin": "cli"}, "seen_count": 1, "last_seen": "2026-12-01"}
```

The printed `stored:` line is CLI `add` (`origin: cli` on the JSON). The capture hook never prints `stored:`; with `capture_auto_write` on it writes `records.jsonl` through `Store.admit` and logs the action in `candidates.jsonl` and `measures.jsonl`. The second recall in session `s1` writes no stdout because `recall_text` skips hashes already saved under `memory/sessions/`. [39] [37] [34] [42]

## How it works

```mermaid
flowchart TD
  A[Session start in a main session] --> S[memory-session-start]
  A2[User message in a main session] --> B[memory-recall pre_agent]
  A2 --> C[memory-capture pre_agent]
  D[memory skill or CLI add] --> E[admit: write through the ladder]
  C -->|capture_auto_write on| E
  C --> F[candidates.jsonl]
  F -->|capture_auto_write off| G[CLI accept]
  G --> E
  E --> H[records.jsonl append]
  H --> I[fold latest snapshot per content_hash]
  I --> S
  S -->|rules once per session| K[additional_context]
  I --> B
  B --> J[BM25 rank current repo plus global]
  J --> K
  I --> L[rule-check-call pre_tool]
  I --> M[rule-check-reply post_agent]
  L --> N[deny the tool call]
  M --> O[deny the reply so the turn retries]
```

**Capture.** The `memory-capture` hook runs on `pre_agent`, `match = "main"`. It skips a subagent (`parent_session_id` set). Each prompt sentence that matches a signal becomes a candidate, previews `decide` against `live()` repo plus global records (`live()` is current and contested; forgotten records are excluded), and appends to `candidates.jsonl` next to the repo store. With `capture_auto_write` on (the default), every candidate then calls `Store.admit` and logs its actual verdict, action (`stored`, `resighted`, `contested` or `closed`) and a `capture` measures row; with the config off, action is `proposed` and `accept` writes later. Signals, in order: `remember`; correction phrases `to be clear`, `no wait`, `i mean`, `actually`, `instead`; rule words `never` and `always`; phrases `from now on`, `do not`, `don't`; a backtick path that contains `/`; an `http` or `https` URL. Subject comes from `subject_for`. `accept` takes an exact unclaimed candidate id, builds a record with `origin: capture`, and calls the same `admit` path as `add`. An empty, prefix, or already claimed id fails with exit 1 and `no proposed candidate`. Capture redacts secrets in the candidate `statement`, `subject`, and `id` (`key=value`, Bearer, URL userinfo, common token shapes) to `[REDACTED]` before logging. `candidates.jsonl` is pruned on append: entries older than 30 days are dropped, the last 200 parseable lines are kept, corrupt lines are dropped, and the rewrite is atomic mode 0600. Capture scores at most 20 sentences per turn (`SENTENCE_CAP`), each at least 3 characters after whitespace fold. [36] [42] [46] [47] [40] [39]

**Storage.** `Store.put` appends one JSON object plus newline to `records.jsonl`. The leaf store directories are created mode `0700`; their parent hub folders keep the process umask, and the log is opened append/create mode `0600`. Reads fold the log to the latest snapshot per `content_hash`. Empty lines, invalid JSON, and records missing string `content_hash`/`key`/`statement`/`subject`/`status`, optional string `why`/`how_to_apply`/`last_seen`, or a valid integer `seen_count` are skipped. `content_hash` is sixteen hex chars of sha256 of `key` + newline + the lowercased statement with Python `str.split()` whitespace runs collapsed to one ASCII space (Unicode whitespace including U+0085 and U+001C-U+001F; BOM is not folded). Repo folder name is sixteen hex chars of sha256 of the main-checkout path. A `.git` file starting `gitdir:` that points at `.../.git/worktrees/<name>` resolves to that checkout, so those worktrees share one store. Other worktree layouts do not. Global records live in `memory/global/`. `admit` runs the ladder, then writes a new snapshot, a bumped resighting, or a contested snapshot. [34] [35]

**Recall.** `memory-recall` loads `current()` records from repo and global stores (`current()` is status `current` only, so contested is not recalled), ranks them, and replies `{"hook_specific_output": {"additional_context": text}}` (`hook_specific_output` is Vibe's hook JSON field). The block starts with `Records from Mistty memory that match this message, best match first:` then `- <statement>` and optional `  How to apply: <how_to_apply>`. Sent `content_hash` values are stored in `memory/sessions/<sanitized session_id>.json` and skipped later in that session. [37] [38] [34]

**Enforcement.** A `rule` may carry one `check`. `rule-check-call` on `pre_tool` (Vibe's hook before a tool runs) `match = "*"` (every tool and every agent) denies a matching call, subagents included. `rule-check-reply` on `post_agent` (Vibe's hook after the reply) `match = "*"` returns at once when `parent_session_id` is set; in a main session a match replies `{"decision": "deny", "reason": ...}` so the turn is sent back. Active checks load `live()` rule records (status not `superseded`), so a contested rule with a check still matches. A rule with no check is only recalled. [36] [41] [43] [52]

### Ranking

BM25 is word ranking. It lives in `rank()`. The JavaScript twin uses the same formula. [34] [35]

`terms()` lowercases, extracts words, drops stopwords and words shorter than 2 characters, then strips a trailing `s` when length is greater than 3 and the word does not end in `ss`. Python word characters are `[^\W_]+`. JavaScript word characters are `[\p{L}\p{N}]+` with the unicode flag. [34] [53]

53 stopwords, stored as a frozenset / `Set`: `a an and are as at be but by can do does for from has have how i if in into is it its me my of on or our so that the their them then there these this to us was we what when where which who why will with you your`. Recall ranks on content words only, so a prompt word like "the" would match every record. [34] [56]

Each record is ranked on subject (dashes turned to spaces), `statement`, `why`, and `how_to_apply`. `why` is scored here and is omitted from the context lines the model sees (`entry()` prints statement plus optional how_to_apply, with CR, LF, U+2028 and U+2029 flattened to spaces so a memory cannot forge extra bullets). [34]

For each query term with tf > 0 (how often the word appears in the record): `idf` (rare-word weight) `= log(1 + (N - df + 0.5) / (df + 0.5))`, then `score += idf * tf * (k1+1) / (tf + k1 * (1 - b + b * dl / avgdl))`. `N` is the number of records, `df` is how many records contain the term, `dl` is this record's length, `avgdl` is average record length. `log` is the natural logarithm. `k1 = 1.2` (term saturation), `b = 0.75` (length normalization). A record that shares no query term keeps score 0 and is dropped. [34] [56]

Ties sort by score, then `seen_count` (how often the record was seen), then `last_seen`, then insertion order, all descending. The later record in the input list wins a full tie. [34] [35]

Caps: at most 8 records (`RECALL_CAP`). At most 6000 characters including the header (`RECALL_CHAR_BUDGET`). If a ranked record would pass the character budget, it is skipped and a later shorter record may still fit, so the context is not strictly the top 8. [34] [56]

### Guards

**Each hash at most once per session.** After a successful recall, hashes are written to `memory/sessions/<id>.json`. Session ids are sanitized: characters outside `[A-Za-z0-9_.-]` become `_`. Corrupt or missing session files load as an empty set. On write, session files other than the one just written whose mtime is older than 30 days (`STALE_SECONDS = 30 * 24 * 3600`) are unlinked. Prune runs only when a sent file is written. [37] [38]

**Dedup ladder.** `admit` (CLI add and accept) and `decide` (capture) run the same tiers. A forgotten record (status `superseded` and `superseded_by` empty) matching the candidate's `key` or `content_hash` returns `closed` and writes nothing. Live records are ordered so `current` outranks `contested`. [34]

- Tier 1: same `key` is `resighting` (CLI prints `seen again:`). [34]
- Tier 2: same statement fingerprint is `resighting`. The fingerprint is sixteen hex chars of sha256 of `normalize(statement)` only. `content_hash` is key plus folded statement; the fingerprint ignores the key. [34]
- Tier 3: if the candidate has fewer than `MIN_WORDS = 4` distinct words, the verdict is `new`. Else every live record with at least 4 words is compared (sorted by `content_hash`; a MinHash shortlist from the previous builtin module is gone). Best Jaccard (word-set overlap: shared words over union, not meaning) >= 0.9 and no `flips()` is `resighting`. Best Jaccard >= 0.7 is `contested`. Else `new`. [34] [54] [44]

`resighting` bumps `seen_count` and `last_seen` and appends that snapshot. `contested` stores the candidate with `status: contested` and `contested_with` set to the match hash. Contested records are omitted from `current()`, so recall skips them. They stay in `live()`, so they are listed and a contested rule with a check still enforces. [34]

`flips()` is true when a negation word sits on only one side (`not never no none nor without cannot t always`; the lone `t` is what `normalize` leaves of "don't"), or each side has a number word or a digit-bearing token the other lacks. A flip blocks resighting at Jaccard >= 0.9 and falls through to contested when Jaccard >= 0.7. [34] [54]

**Corrupt input.** Bad JSONL lines and corrupt record snapshots are skipped on read. Non-object or non-JSON stdin becomes `{}` and the hook returns with no output. Every hook wraps `main` so an exception prints a traceback on stderr and exits 0 with empty stdout (fail open: the turn continues). At add time a bad type, scope, subject, empty statement, or bad/non-portable check prints `refused:` and exits 2. At load time a stored check this twin cannot parse is skipped with a stderr `skipped:` line, so enforcement continues. Rule-check hooks enforce a 1 second regex timeout and fail open with the stderr notice `timeout: regex check exceeded 1s`. [34] [46] [55] [37] [42] [41] [43] [52]

**Subagents.** Capture and recall return when `parent_session_id` is set. `rule-check-call` has no such return; it checks subagent tool calls. `rule-check-reply` returns when `parent_session_id` is set, so a subagent reply is allowed; a retry there would replace the report the parent receives. [42] [37] [41] [43] [36]

### Where memory lives

```
$VIBE_HOME/mistty-hub/memory/          # memory_root(); leaf dirs created 0700
├── <repo-hash>/                       # sha256 of main-checkout path, 16 hex
│   ├── records.jsonl                  # append-only log, created 0600
│   ├── candidates.jsonl               # capture candidates and accept lines, created 0600
│   └── shadow.jsonl                   # Stage 3A/3B/3C/3D shadow predictions, created 0600
├── global/
│   └── records.jsonl                  # --scope global
├── sessions/
│   └── <session-id>.json              # JSON list of content hashes already sent
├── cache/mistral/                     # <request hash>.json, created 0700/0600
├── measures.jsonl                     # capture, recall, rule-denial, model_call and curator rows, created 0600
└── config.json                        # Stage 1 to Stage 3D defaults, optional
```

[34] [46] [59]

`VIBE_HOME` comes from the environment, else `~/.vibe`. Repo-scoped records use `repo_root` (nearest `.git`, else cwd) then `main_checkout` (the checkout a `gitdir:` worktree was added from, else that root). Global records are one folder for every repo. Session files are per Vibe `session_id`, under `memory_root()/sessions/`, so they are shared across repos under the same memory root. Session JSON is written via a temp file then replace; that write does not set mode 0600. `list` without `--all` shows `live()` records (current and contested). `--all` shows every folded snapshot, including forgotten. [34] [37] [39]

### Rules with checks

A record is one JSON object: `key`, `type`, `scope`, `subject`, `statement`, `why`, `how_to_apply`, `status` (`current` / `superseded` / `contested`), `valid_from`, `valid_to`, `superseded_by`, `contested_with`, `content_hash`, `source.origin` (`cli` / `capture` / `import`), `seen_count`, `last_seen`, and optional `check: {kind, value}`. Subject must match `^[a-z0-9][a-z0-9-]*$`. [34] [60]

`valid_from` and `valid_to` are stored. Recall and checks filter on status, not on those dates. [34] [52]

Only `type=rule` may carry a check. CLI flags `--check-reply`, `--check-tool`, `--check-path` are mutually exclusive. [34] [39] [40]

| Kind | CLI flag | What it searches | On match |
| --- | --- | --- | --- |
| `reply_regex` | `--check-reply` | final `response_text` | `post_agent` deny, main session retries |
| `tool_pattern` | `--check-tool` | leaf tool name + newline + JSON input | `pre_tool` deny |
| `path_glob` | `--check-path` | `path`, `file_path`, `file` via case-sensitive fnmatch | `pre_tool` deny |

[52] [41] [43]

Leaf tool name is the segment after the last `.` (`file_system.write_file` is matched as `write_file`). Deny reason: `broke the rule '<subject>': <statement>`, joined with `; ` when several match. `parse_check` compiles regex kinds and refuses constructs whose meaning differs between Python and JavaScript: `\A`, `\Z`, `\z`, `(?P<name>`, `(?<name>`, `\k<`, `\u{`, `\N{...}`, conditionals `(?(...`, `\p{...}` and `\P{...}`, `(?>`, `(?#`, inline flags such as `(?i)` and `(?-i:)`, possessive `++` `*+` `?+` `}+`, and the Unicode-vs-ASCII escapes `\d`, `\s`, `\w`, `\b` and their upper-case forms. Lookbehinds `(?<=` and `(?<!` stay allowed. The refusal is fail-closed at add time, and an older stored check carrying one of these is skipped by the twin that loads it. [55] [52] [48] [44]

## Why a homemade plugin

Existing products inject saved rules as context. [11] Existing frameworks call an extra model on every write (extractor, subroutine, or edge list). [10] Official Vibe accepts small plugins: hooks, skills, MCP (Model Context Protocol tools), knowledge, and agents. [24] It never replaces the client. [25] A hook cannot load a vector database. [26] Hooks get no Python packages. [24]

The hub (this plugin catalog) plan's deadline is 2026-12-01, when it says daily work moves to official Vibe (the stock Mistral Vibe CLI). [24]

The owner confirms that daily work did move to official Vibe on that date, and that this is why he switched from his fork to the official CLI. [owner statement, 2026-12-02]

The owner's stated reason for BM25 over embeddings: his notes have no meaningful links between them, so embeddings would add little, and BM25 is much faster. [owner statement, 2026-12-02]

What the survey evaluated, and whether it measured or only described:

**Open-source frameworks (described from docs and papers; not independently scored).** Named in "Open-source memory frameworks": Mem0, Letta (MemGPT), Zep + Graphiti, LangMem, Cognee. [10]

| System | What it is | What it lacked or cost |
| --- | --- | --- |
| Mem0 | Vector store, one row per fact; a separate extractor LLM call per `add()` | OSS dedup is exact md5 plus "skip if semantically equivalent" in the prompt. v3 dropped UPDATE and DELETE because the reconciliation pass "was slow, and it was where context got destroyed. Overwrites sometimes erased key information … Deletes sometimes removed information that would be relevant later." Rule enforcement: none. The extractor prompt says “when in doubt, extract”. |
| Letta (MemGPT) | In-context memory blocks; later a git-backed markdown tree (MemFS) with root files always loaded and a `MEMORY.md` index | No classifier. Dedup by periodic `/doctor` audit, not at write time. Same shape as Claude Code auto-memory. Rule enforcement: none. Size limits force consolidation. |
| Zep + Graphiti | Temporal knowledge graph; edges carry `valid_at` / `invalid_at` | Only framework that separates duplicate from contradicted, forbids inferring contradiction from recency, and invalidates instead of deleting. Entity pre-pass is cheap (exact name, entropy gate, MinHash Jaccard 0.9); edges still need an LLM list. Small models "break the JSON schema". Rule enforcement: none. |
| LangMem | Storage-agnostic LangGraph store; a "memory subroutine" LLM | Dedup is "the existing memories you pass"; no threshold. Delete off by default. A prompt optimizer rewrites the system prompt from feedback; "nothing checks a rule at run time". |
| Cognee | Graph plus vector plus relational stores; `cognify` extraction | Write decision, dedup and conflict: not documented. Rule enforcement: none. Keyless GLiNER mode (a named-entity model that can run without an API key); small Ollama models fail structured output. |

MinHash here is a cheap shortlist on names. Jaccard is a word-overlap score. The survey calls Letta's failure modes the closest predictor of the Claude Code failures in the owner's use. [10]

**Product-embedded and research systems (described from docs and papers).** Named in "Product-embedded and research systems": Claude Code auto-memory (markdown plus MEMORY.md index, live-turn writes, Auto Dream, first 200 lines or 25 KB, “context, not enforced configuration”); ChatGPT memory (saved list plus summary, duplicates reported); Cursor (memories removed in 2.1.x, Nov 2025; Rules injected by mode); Codex (`MEMORY.md` off by default, two idle phases, about 5K tokens, must-follow rules go in AGENTS.md); Gemini (saved info; extraction not found); Honcho (asynchronous deriver, background dreaming, queried not enforced); MemoryBank (LLM summaries, Ebbinghaus-style forgetting); A-MEM (linked notes, LLM annotates each note); Generative Agents (memory stream plus reflections, recency decay). None of those rows lists rule enforcement beyond injection. [11]

**Methods the survey tables** (papers; some report a number, none is a coding-agent memory product): MemGPT, Letta sleep-time agents, Generative Agents, Reflexion, MemoryBank, A-MEM, HippoRAG 2, Mem0, Zep / Graphiti, MemTree, Memory-R1, RMM. Reflexion is one of the few with a measured win: HumanEval 91.0 versus 80.1 (GPT-4), and that win uses tests as the verifier. A-MEM: 1,200 to 2,500 tokens per operation versus 16,900 for MemGPT-style baselines. RMM details are single-source and sit in section 9. [12] [22]

**Benchmarks the survey reports** (published numbers; not comparable across vendors): LoCoMo, LongMemEval (about a 30% accuracy drop for commercial assistants), MemBench, MemoryAgentBench, BEAM, PrefEval, STALE. Zep's own LongMemEval claim: +15.2% (gpt-4o-mini), +18.5% (gpt-4o), latency down 90%. Mem0 paper LoCoMo J: 66.88 / 68.44 / 72.90, full context beats both. Zep re-run by Zep: 75.14. Zep re-run by Mem0: 58.44. "The dispute has no neutral resolution." Vendor LoCoMo scores "do not rank systems". "A claim with one source sits in section 9, marked unverified, and carries no weight in the recommendation." Stand-alone accuracy of a 3B to 8B model on extraction, worthiness classification or duplicate detection: "Not found." Published false-merge rate for an embedding threshold on memory records: "Not found." [13] [8] [9] [14] [15] [20]

**Runtime enforcers (described; they are not memory stores):** CLAUDE.md, MEMORY.md, Cursor rules, `.claude/rules` (context only); Claude Code command hooks (exit 2 blocks); Claude Code prompt or agent hooks; Guardrails AI; OpenAI Agents SDK guardrails; NeMo Guardrails; LlamaFirewall; ShieldAgent; Shieldstral 3B (a small Mistral safety model) and gpt-oss-safeguard. None of those is a durable, per-repo memory of the user's own rules. The markdown rule files are "None, context only" at the check point. [16]

**What the owner's previous agent stack already had** (read from the tree, 2026-10-24): context ledger, session mind card, enforcer verdict store, advisor score file, governance journal (all one session); rule corpus (global, read-only: 16 domains, 334 rules plus 159 methodology nodes); repo-root `MEMORY.md` (cross-session, by hand). A word-ranking (BM25) plus optional vectors ranker already existed (floor 0.30, top 5, 1200 chars) and injected on the legacy loop only. The unified harness injected no retrieved rules. No durable cross-session store, no write pipeline, no path from a learned rule to the enforcer, no sanctioned home for a curator (a later pass that expires, merges, and surfaces contested pairs). [6] [17] [18]

Each constraint that ruled those alternatives out:

**Stdlib-only Python hooks.** "Hook scripts use the Python 3.12 standard library only." Vibe runs them with the system `python3`, with no environment to install into. The store module states "Stdlib only." Hub plan decision 6 (`uv` is a Python package runner): "standard library first. `uv run --script` with inline metadata only when the standard library won't do". Effect: Mem0, Graphiti, Cognee, LangMem, embedding cosine gates, MinHash LSH (locality-sensitive hashing) libraries, and any `pip install` memory SDK cannot run inside the hook. [27] [34] [24]

**One feature per plugin.** "One feature per plugin." Users pick what they want; a plugin never needs another one installed. Several plugins under `plugins/<name>/`, because Vibe's `/plugins` toggles each one. Effect: memory is its own package. It does not bundle gates, the corpus, or an enforcer judge. [27] [24]

**No model calls of its own.** Hub catalog row for `mistty-memory` (plan text, not the shipped hook list): "`session_start` recall, `pre_agent` capture, MCP `memory_save`; no model call". `session_start` is a session-open hook the earlier forked CLI (2.x) had. The shipped plugin recalls on `session_start` and `pre_agent` and has no MCP `memory_save`. Risk table: "A plugin's model calls may not count as Vibe usage." Mitigation: "The plugins in this week make no model calls of their own." ADR (architecture decision record) for the 2.x module: "No model decides ADD, UPDATE or DELETE on the write path, in any phase." "Phase A (first ship, no model on the write path) calls none." Effect: Mem0's per-`add()` extractor, Graphiti's edge LLM, LangMem's subroutine, and Claude Code's live-turn writer are out of the hook. [24] [26] [36]

**Hooks only where the official CLI allows.** Official 3.1.4 `pre_tool` returns allow, deny, or allow with rewritten arguments. There is no ask. `pre_agent` can add model-only context. `post_agent` deny retries the turn, 3 times at most, and the model can ignore the retry. A rule that must hold goes in `pre_tool`. Plugin data is per session; state that outlives a session goes in `~/.vibe/mistty-hub/`. No statusline, theme, or slash command. The plugin binds `session_start` (ranked rule recall), `pre_agent` (matching recall, capture), `pre_tool` (deny a breaking call), `post_agent` (retry a breaking reply). [24] [28] [27] [36]

**Per-repo records.** Survey question 2, answered 2026-10-25: the store is `<VIBE_HOME>/mistty/memory/<repo-hash>/`; the repo-root `MEMORY.md` is temporary. ADR: "Memory is scoped by repo, never by session." A versioned file in the repo "made every memory edit a commit and every stale entry a review item." Hub AGENTS.md: "State that outlives a session goes in `~/.vibe/mistty-hub/<plugin>/`." The plugin store is `~/.vibe/mistty-hub/memory/<repo-hash>/`. Effect: Claude Code's in-repo markdown tree, Letta's MemFS, and a shared vector database across repos are out. [29] [26] [27] [34] [44]

**The owner's rule on API keys.** "If a plugin component makes its own outbound model calls, those go on a separate API key, never on the Vibe allowance." Combined with the billing risk above, the memory hooks still make no outbound call unless `capture_classifier: "shadow"` is enabled; the Mistral client uses `MISTRAL_API_KEY` or `config.json` only when a classifier calls it. The skill adds a store-side rule: "Never store a secret, a token, or anything the user did not state as worth keeping." Effect: a plugin that talks to Mem0 Cloud, Zep, or an embedding endpoint would spend a second key and would have to keep that key out of the store. [25] [40]

What it chose on purpose, given those constraints:

**Word ranking (BM25) over embeddings.** The 2.x ranker was already "BM25 plus optional vectors, floor 0.30, top 5, 1200 chars". [6] Survey section 8.1 proposed per-prompt retrieval "using the existing BM25 plus vector ranker". [19] An embedding cosine gate has thresholds "from 0.6 (candidate floor) to 0.98; no source gives a false-merge rate". [20] A hook cannot load an embedding model under the stdlib-only rule. The plugin ranks with BM25 alone, k1 1.2, b 0.75, cap 8 records, 6000 characters. ADR flag: do not "back a vector database or an embedding service beyond the existing ranker." [34] [44] [26]

**Once-per-session delivery.** Context adherence falls with length and turns. Claude Code's own cap is 200 lines or 25 KB. [3] [4] Survey 8.1: `session_start` injects an always-on tier of rules, capped, ordered by `seen_count`. [19] The 2.x module staged rules at session start, at most 60 rules, 200 lines, 40,000 characters, and logged `recalled.jsonl` so a resume adds no second copy. [26] The hub plugin now binds both seams: `session_start` injects the current repo and global rules once, most seen first, capped at 60 rules, 200 lines and 40,000 characters; `pre_agent` (official Vibe injects there, once per user message) ranks matching records and shares the once-per-session sent guard. Caps: 8 records, 6000 characters per message, shared sent hashes per session. [44] [38] [24]

**The dedup ladder.** Survey lesson: "Dedup cheap and deterministic first (canonical key, hash, MinHash or embedding shortlist), then a small judge on the shortlist." "Supersede, never delete; treat “unknown” as contested." A typed key `type/scope/subject` turns UPDATE into a lookup. [21] An LLM write path that decides ADD/UPDATE/DELETE is "wrong as the main path": Mem0 built it and removed it because it destroyed information. [5] Graphiti: Jaccard 0.9 merge, entropy gate, "NEVER mark facts as contradicted unless the new fact explicitly makes the old fact false." [10] [20] The plugin keeps tiers 1 and 2 (same key, same normalised words) and tier 3 (word Jaccard: 0.9 same, 0.7 contested, negation or number flip holds it contested). Exact over every live record; the 2.x MinHash shortlist was dropped. A forgotten record is superseded (closed, with no successor) and never comes back. [44] The first home eval on the imported set: 113 new, 63 re-sightings, 15 contested. [30]

**Repo-scoped stores.** One append-only JSONL per repo hash; worktrees share the main checkout. Reads fold the log: they keep the latest snapshot per digest. Global records get their own folder. Chosen over in-repo `MEMORY.md` because that file was hand edited, carried ten near-duplicate pairs, and had no schema. [44] [34] [7] [18]

**Rules with checks.** Saved rules are “context, not enforced configuration.” A verifier pays when the check carries information the generator lacked. IFEval shows 25 instruction types are program-checkable. [2] [22] The owner's answer to survey question 1 (2026-10-25): a parallel builtin memory channel, agnostic of the corpus; the enforcer ADR is not amended. [29] [26] A `check` on a `rule` is a machine predicate: reply regex, tool pattern, or path glob. A match denies the tool call or sends the reply back. A rule without a check is recalled only. [44] [40]

## How it was built

The build tracker's memory project, 21 issues, pulled 2026-12-01. Dates are the issues' created and completed dates. The public cites for this timeline are the survey answers, the ADR, and the hub plan. [29] [26] [24]

Shipped, in completion order:

1. 2026-10-23 opened, 2026-10-25 completed. Survey of agent memory systems (six axes, load-bearing claims re-checked by hand). First complete draft 2026-10-24. Owner review 2026-10-25, six open questions answered. [29]
2. 2026-10-25. ADR for the builtin memory module and its parallel hooks. [26]
3. 2026-10-25. Typed memory store and one-shot import of the 97 `MEMORY.md` entries.
4. 2026-10-28. Deterministic dedup ladder (same key, same words, Jaccard, contested holds).
5. 2026-10-29. Five end-to-end memory scenarios that run across sessions.
6. 2026-10-29. Two home evals: duplicate rate and rule adherence.
7. 2026-10-29. Pin the first record's `last_seen` in the dedup admit test (failing on main since 2026-10-29).
8. 2026-10-30. Parallel builtin hooks that enforce compilable memory rules (check field on a `rule`).
9. 2026-10-30. (2.x) Post-turn capture with a logged score and no write (Codex-style no-op until the soak, a four-week live test).
10. 2026-10-30. (2.x) Store captured candidates as current records for the soak. The hub plugin now auto-writes captured candidates by default (`capture_auto_write`) and still logs them to `candidates.jsonl`; `accept` remains for off mode.
11. 2026-10-30. Compile checks for the imported rules and load the live memory store.
12. 2026-10-30. (2.x) Inject the repo's current memory rules at session start.
13. 2026-10-30. (2.x) Show the governance feed on every TUI theme.
14. 2026-11-04. Log every memory decision and report the numbers from real use (trial: two sessions, nine lines).
15. 2026-11-04. Reconcile the turn-end rule cap: docs and code agree on 8.
16. 2026-11-04. (2.x) Open internal tools and memory numbers from a `/tools` hub page.

Still open on that project (one line each, same 21):

17. 2026-10-25, backlog. Soak the deterministic memory for four weeks and decide go or no-go. Owner's rule: no continuous improvement before a long-run test. Phase A ships with no model in the loop.
18. 2026-10-25, backlog. Small judge tiers for dedup residue (Jaccard 0.7 to 0.9) and prose rules. A small judge is a later small model on leftover near-duplicates. Opens only after the soak decision.
19. 2026-10-25, backlog. Memory curator as a scheduled in-process worker (expire, merge re-sightings, surface contested pairs).
20. 2026-10-30, in progress. Prepare the live memory store so the soak measures something. Checked 2026-10-30: no store under the launcher home; the import wrote no `check`.
21. 2026-11-04, backlog. Stop the check-backtracking test (a 0.5 s wall-clock timing test) from failing on machine load.

Hub port, after the 2.x freeze: the rewrite of that module as a hub plugin. Plan dated 2026-11-24: `mistty-memory` is catalog step 6, 14 hours, days 3 and 4, "no model call". Deadline 2026-12-01, when model calls from the fork bill against the free API allowance and daily work moves to official Vibe. [24] What the plugin kept and changed from 2.x is the PORT table (the kept-or-lost table in PORT.md): BM25 per message, 8 records, 6000 characters, CLI plus skill instead of a builtin, candidates accepted by hand. [44]

## Limits and what is still open

From the 21 issues:

- The four-week soak has not started. Go or no-go is the owner's decision. A judge or curator must not turn on before that decision exists. [26]
- Preparing the live store so the soak measures something was still in progress on 2026-10-30. The soak cannot start on an empty store with no compiled checks.
- The small-judge tier for residue and prose rules is backlog. Survey: LLM judges about 60% single-hop, at most 7% multi-hop; “unsure” stays a valid answer. [15] [19]
- The curator pass is backlog. Offline consolidation alone is "wrong" as a complete fix: every vendor added it and the complaints persist. [5]
- The check-backtracking test (a 0.5 s wall-clock timing test) is flaky under machine load. Carryover, backlog.

From the survey's unanswered future, already decided or still waiting:

- Parallel channel versus amending the enforcer: decided 2026-10-25, parallel channel. [29]
- Store location: decided, side file per repo hash, not a versioned file in the repo. [29]
- Which small model for later phases: Shieldstral if it fits, otherwise another Mistral model; never a non-Mistral model. Deferred until the soak. [29] [26]
- Who labels capture and contested pairs: a session proposes, the owner confirms line by line. [29]
- Import of the frozen Claude Code archive as a second labelled set: yes for development. [29]

From the hub plugin itself:

- Repo records stay under their repo hash. Only `--scope global` is visible from another checkout. [34]
- Ranking drops any record that shares no BM25 term with the prompt. Tier 3 Jaccard walks every live record with at least 4 words. The character budget can skip a high-ranked record and still keep a later shorter one. [34] [44]
- Contested records are stored and listed (`live()`) and are omitted from recall (`current()`). A contested rule with a check still enforces. [34] [52]
- `forget` appends a `superseded` snapshot with `superseded_by` empty. A later add of that key or `content_hash` is `closed` (`refused`, CLI exit 1). There is no successor rewrite. [34] [39]
- Session sent files are pruned only when `memory-recall` or `memory-session-start` writes a new sent file, and only after 30 days. [37]
- `\d`, `\s`, `\w`, `\b`, inline flags, conditionals, `\N`, and `\p` are refused in checks so Python and JavaScript do not silently interpret them differently. A tool-input float such as `1000.0` serializes as `1000` in JavaScript. `flips()` number tokens use Unicode decimal digits in both twins. `normalize` still follows each runtime's Unicode character tables, so fingerprints and tier-2 comparisons can diverge for characters added in a newer Unicode version. [44] [34] [35]
- A stored check this twin cannot parse is skipped (fail open at enforce time). [52]
- Capture always proposes `type=rule` `scope=repo`; during the soak it auto-writes through the same dedup ladder, recording the action and verdict in `candidates.jsonl` and `measures.jsonl`. `accept` keeps repo scope for the log-only mode. Capture writes nothing to stdout, so the model is not told that a candidate was logged. [46] [39] [42]
- `import` of a markdown index is a dry run until `--apply`. `path_glob` looks only at input fields `path`, `file_path`, and `file`. `measures.jsonl` and the `report`/`eval` CLI commands are ported for Stage 1; recall and rule-denial events are logged from live hooks. Per-session sent list is shared between session_start and pre_agent and covered by twin parity tests. Stage 2 adds the twinned Mistral client foundation (`lib/mistral.py`, `lib/mistral.ts`): config defaults include `mistral_base_url` (`https://api.eu.mistral.ai/v1`), `mistral_batch_base_url` (`https://api.mistral.ai/v1`, since the EU endpoint has no batch jobs route), `mistral_model`, `mistral_models`, timeout, max tokens, retries, daily budget, prices and optional `mistral_api_key`; the client reads `MISTRAL_API_KEY` or the config key, validates strict JSON Schema, caches validated values by request hash, retries transient failures, fails open, and logs secret-free `model_call` rows. Recorded reply fixtures are under `plugins/fixtures/mistty-memory/mistral/`; unit tests use the injected transport and no network, plus an opt-in live smoke test per twin. Stage 3A adds optional capture shadow mode (`capture_classifier: "shadow"`): gate then typed extraction, logged to `shadow.jsonl` with strict schema, redaction, 4000-code-point bounds, fail-open behavior and `shadow_capture_precision`/`shadow_capture_recall` in `eval`. Stage 3B adds optional dedup residue shadow mode (`dedup_judge: "shadow"`): current-turn contested candidates and existing contested pairs, at most five per turn, with verdicts `same`, `different`, `contradicts` or `unsure`, redacted statements and reasons, already-ok pair skip, and `dedup_judge_agreement` plus `false_supersedes` counts in `eval --dedup-labels`. Stage 3C adds optional prose rule shadow mode (`prose_judge: "shadow"`): unchecked live rules in the main-session reply hook, at most three rules per turn, Shieldstral 1.0 3B first with Ministral 3 8B JSON fallback, redacted rule and reply bounded to 4000 code points, `how_to_apply` redacted and bounded to 300, same-turn skip, and `prose_judge_agreement` plus `false_blocks` and `retries` counts in `eval --prose-labels`. Stage 3D adds the curator (`curator`: `off` default, `shadow` or `active`; CLI `curate [--json]`): deterministic exact-duplicate merge and 90-day one-off expiry, Batch API contested-pair digest at 50% price via `mistral_batch_base_url` (`/files`, `/batch/jobs`, `/batch/jobs/<id>`, `/files/<id>/content`; task `curator`, prompt `curator-v1`, up to 20 pairs, strict merge/supersede/expire/keep schema), shadow `shadow_curator` proposals plus a `curator` measure row with counts/cost/latency/unresolved contested, and active apply that never deletes and writes a successor snapshot on supersede. Default is off, so no hook calls a model by default. [39] [44] [52]

Survey "What this does not promise": a classifier that catches every memory-worthy turn; conflict resolution by model; prose preferences enforced as hard as regex rules. [23]

## Sources

Paths under `docs/research/` and `docs/adr/` are in the owner's MISTTy lab repo, which is not public. The survey is `docs/research/agent-memory-survey.md` there. Every other path is in this repo.

Survey: [1] §Goal, "Pain points this must answer". [2] §3. [3] §5.1. [4] §7.1. [5] §7.2. [6] §6.1. [7] §6.3. [8] §2.4. [9] evidence rule. [10] §1.1. [11] §1.2. [12] §2.2. [13] §2.3. [14] §2.5. [15] §4.1. [16] §5.3. [17] §6.2. [18] §6.5. [19] §8.1. [20] §4.3. [21] §4.7. [22] §5.2. [23] §8.4.

24. docs/research/plugin-hub-plan.md. 25. docs/research/mistty-as-plugin.md. 26. docs/adr/0035-builtin-memory-module.md
27. AGENTS.md. 28. README.md. 29. docs/research/agent-memory-survey.md. 30. docs/research/memory-evals.md
31. plugins/python/mistty-memory/plugin.json. 32. plugins/javascript/mistty-memory/plugin.json. 33. plugins/javascript/mistty-memory/tests/parity.test.ts
34. plugins/python/mistty-memory/lib/memory_store.py. 35. plugins/javascript/mistty-memory/lib/memory-store.ts
36. plugins/python/mistty-memory/ai.mistral.vibe/hooks.toml. 37. plugins/python/mistty-memory/hooks/memory_recall.py. 38. plugins/javascript/mistty-memory/hooks/memory-recall.ts
39. plugins/python/mistty-memory/bin/mistty-memory.py. 40. plugins/python/mistty-memory/skills/memory/SKILL.md; plugins/javascript/mistty-memory/skills/memory/SKILL.md
41. plugins/python/mistty-memory/hooks/rule_check_call.py; plugins/javascript/mistty-memory/hooks/rule-check-call.ts
42. plugins/python/mistty-memory/hooks/memory_capture.py; plugins/javascript/mistty-memory/hooks/memory-capture.ts
43. plugins/python/mistty-memory/hooks/rule_check_reply.py; plugins/javascript/mistty-memory/hooks/rule-check-reply.ts
44. plugins/python/mistty-memory/PORT.md; plugins/python/mistty-memory/README.md. 45. plugins/python/mistty-memory/EXAMPLES.md
46. plugins/python/mistty-memory/lib/capture.py. 47. plugins/javascript/mistty-memory/lib/capture.ts. 48. plugins/javascript/mistty-memory/lib/rule-check.ts
52. plugins/python/mistty-memory/lib/rule_check.py. 53. plugins/javascript/mistty-memory/utils/text.ts. 54. plugins/javascript/mistty-memory/constants/ladder.ts
55. plugins/python/mistty-memory/_shared/vibe_hook.py. 56. plugins/javascript/mistty-memory/constants/recall.ts
59. plugins/javascript/mistty-memory/constants/store.ts. 60. plugins/javascript/mistty-memory/constants/record.ts
61. plugins/javascript/mistty-memory/_shared/node-floor.ts. 62. plugins/javascript/mistty-memory/README.md
