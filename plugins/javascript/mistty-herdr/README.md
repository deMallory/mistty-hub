# mistty-herdr (TypeScript twin)

Tells your herdr pane what the Vibe session is doing: working while a turn runs, blocked on an approval or a question, idle when the turn ends, with `vibe --resume <id>` attached and the pane released on quit. Same plugin name and toolNamespace as the Python twin, so installing one replaces the other.

Install: `python3 scripts/install.py --lang javascript mistty-herdr`, then start a new session. Node builtins only. Tests, from the hub root: `node --test plugins/javascript/mistty-herdr/tests`

Outside a herdr pane (no `HERDR_ENV=1`) every hook exits at once, and every failure exits 0 with empty stdout, so a report never disturbs a turn. The pane state file under `$VIBE_HOME/mistty-hub/herdr/` is byte-identical to the Python twin's. Known pane gaps on Vibe 3.1.4: [GAPS.md](../../python/mistty-herdr/GAPS.md).

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.
