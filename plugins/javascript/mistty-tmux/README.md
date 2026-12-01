# mistty-tmux (TypeScript twin)

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.

Shows what the Vibe session is doing in the tmux pane border: working while a turn runs, blocked on an approval or a question, idle when the turn ends. Same plugin name and toolNamespace as the Python twin, so installing one replaces the other. Needs tmux 3.1 or newer (pane options).

Install: `python3 scripts/install.py --lang javascript mistty-tmux`, then start a new session inside tmux. Node 26.13.1 or newer (types stripped at run time), Node builtins only. Tests, from the hub root: `node --test plugins/javascript/mistty-tmux/tests`

Show the state on the pane border in `~/.tmux.conf`:

    set -g pane-border-status top
    set -g pane-border-format ' #{?@mistty_state,#{@mistty_state},} '

Outside tmux every hook exits at once, and a subagent never writes the pane.
