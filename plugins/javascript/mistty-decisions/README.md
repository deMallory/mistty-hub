# mistty-decisions (TypeScript twin)

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.

A decision log: before it acts on a call no human answered, the model writes one line through the `mcp_decisions.decision_log` tool; you ratify or reverse each line from your terminal. Same plugin name and toolNamespace as the Python twin, so installing one replaces the other.

Install: `python3 scripts/install.py --lang javascript mistty-decisions`, then start a new session. Settle lines with `node ~/.vibe/plugins/mistty-decisions/bin/decisions.ts list|ratify|reverse`. Node builtins only, Node 26 or newer. It also ships the `decisions` skill, which says when to log a line and to name open lines in the final report.

Tests, from the hub root: `node --test plugins/javascript/mistty-decisions/tests` and `python3 -m unittest discover -s plugins/python/mistty-decisions/tests`; the 32 shared fixtures in `plugins/fixtures/mistty-decisions/` run through both twins and pin the state bytes, so the two stores stay byte-identical.
