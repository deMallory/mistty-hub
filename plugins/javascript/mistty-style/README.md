# mistty-style (TypeScript twin)

A plain, direct writing voice for Vibe: short replies that lead with the result. Same plugin name and toolNamespace as the Python twin, so installing one replaces the other.

Install: `python3 scripts/install.py --lang javascript mistty-style`, then start a new `vibe` session. Node builtins only. Tests, from the hub root: `node --test plugins/javascript/mistty-style/tests`

- A `pre_agent` hook (`node hooks/style-reminder.ts`) adds a short reminder of the rules to each user message, for the model only, in root sessions (`match = "main"`).
- The full rules ship as the `voice` knowledge page.

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.
