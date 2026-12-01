# mistty-hub

The hub front door. `/hub` opens one menu over the mistty plugins: browse them, install one, check status. `/hub-tooling` opens the back office when that skill is installed.

Install from the hub root: `python3 scripts/install.py mistty-hub`, then start a new session and type `/hub`.

It works alone as a catalog: it reads each sibling plugin's README when present and says "not installed" when it is not.

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.
