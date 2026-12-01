#!/bin/sh
# Pins the OpenWiki CLI into the hub state root so the MCP server starts warm.
# State lives under $VIBE_HOME/mistty-hub/openwiki, the same root mcp/run.sh
# uses. Run by hand from a terminal, or once by scripts/install.py through
# bin/post-install.sh.
set -eu
vibe_home="${VIBE_HOME:-$HOME/.vibe}"
state="$vibe_home/mistty-hub/openwiki"
export npm_config_cache="$state/npm-cache"
mkdir -p "$npm_config_cache" "$state/pkg"
# Same Node lookup as mcp/run.sh: callers may run this with a minimal PATH.
if ! command -v npm >/dev/null 2>&1; then
  node_bin="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -rV | head -n 1)"
  if [ -n "$node_bin" ] && [ -x "$node_bin/npm" ]; then
    PATH="$node_bin:$PATH"
  else
    for dir in "$HOME"/.volta/bin "$HOME"/.local/share/mise/shims /opt/homebrew/bin; do
      if [ -x "$dir/npm" ]; then
        PATH="$dir:$PATH"
        break
      fi
    done
  fi
fi
export PATH
npm install --prefix "$state/pkg" --no-save openwiki@0.9.0
