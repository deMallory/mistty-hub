# mistty-memory: port from 2.x

| 2.x part | 3.1.4 | Kept or lost |
| --- | --- | --- |
| Record: `type/scope/subject` key, statement, why, how to apply, status, hashes, count | JSON line in `lib/memory_store.py` | Kept, without pydantic |
| Append-only JSONL per repo hash; worktrees share the main checkout's | CLI and hook | Kept; global records get their own folder |
| Dedup tiers 1 and 2: same key, same normalised words | `add` | Kept |
| Dedup tier 3: word Jaccard, 0.9 same, 0.7 contested, negation and number flips | `add` | Kept; exact over every live record, MinHash shortlist dropped |
| Contested records held for the user | `add`, `list` | Kept; never recalled |
| `memory_forget.py`: close with no successor, refuse it again | `forget` | Kept |
| Session-start recall of `rule` records, most seen first | `pre_agent`, main only | Changed: per message, every type, BM25, 8 records, 6000 chars |
| `recalled.jsonl`: no second copy on resume | per-session sent list | Kept per session id; untested on fork |
| Post-turn capture scorer and `candidates.jsonl` | pre_agent hook, `candidates`, `accept` | Changed: candidates are logged to candidates.jsonl and accepted through the CLI, never stored on their own |
| Checked records: reply regex, command pattern, path glob | `check` on a rule, `add --check-reply|--check-tool|--check-path`, rule-check-call and rule-check-reply hooks | Kept: a match denies the call or sends the reply back; a subagent reply is allowed at once |

Both twins enforce the same checks. A regex construct that means different things in Python and JavaScript, such as `\A`, a named group or an inline flag, is refused at add time. Two differences remain: `\d`, `\s`, `\w` and `\b` match Unicode in Python and ASCII only in JavaScript, and a tool input float like `1000.0` reads as `1000` in JavaScript.

The one-shot MEMORY.md import is kept as `import`, for any markdown index. Also lost: `measures.jsonl`, and the report and eval scripts.
