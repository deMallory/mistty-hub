#!/bin/sh
# Runs the OpenWiki MCP server with its state under the hub's state root.
# AGENTS.md: state that outlives a session goes in ~/.vibe/mistty-hub/<plugin>/,
# and mcp.json env can only expand PLUGIN_ROOT/PLUGIN_DATA, so the redirect
# happens here. VIBE_HOME matches scripts/install.py's plugin home override.
vibe_home="${VIBE_HOME:-$HOME/.vibe}"
state="$vibe_home/mistty-hub/openwiki"
export OPENWIKI_CONFIG_DIR="$state"
# npm's default cache under ~/.npm can be unwritable (root-owned files), which
# kills npx inside Vibe's 10s MCP startup timeout. Keep a hub-owned cache.
export npm_config_cache="$state/npm-cache"
mkdir -p "$npm_config_cache"
# Vibe spawns MCP servers with a minimal PATH, so npx may be missing.
# Add the newest Node install from the usual locations; OpenWiki needs 22.22+.
if ! command -v npx >/dev/null 2>&1; then
  node_bin="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -rV | head -n 1)"
  if [ -n "$node_bin" ] && [ -x "$node_bin/npx" ]; then
    PATH="$node_bin:$PATH"
  else
    for dir in "$HOME"/.volta/bin "$HOME"/.local/share/mise/shims /opt/homebrew/bin; do
      if [ -x "$dir/npx" ]; then
        PATH="$dir:$PATH"
        break
      fi
    done
  fi
fi
export PATH
# Fast path: the pinned install that bin/warm.sh (run once by install.py via
# bin/post-install.sh) puts in the state root starts well inside the timeout.
# It runs after the PATH fix: its shebang is `env node`.
pinned="$state/pkg/node_modules/.bin/openwiki"
if [ -x "$pinned" ]; then
  exec "$pinned" mcp --host vibe "$@"
fi
# A killed cold install leaves _npx folders without package.json, and npm then
# fails every start with ENOENT. Remove those folders before the npx fallback.
for npx_dir in "$npm_config_cache/_npx"/*/; do
  [ -d "$npx_dir" ] || continue
  if [ ! -f "$npx_dir/package.json" ]; then
    rm -rf "$npx_dir"
  fi
done
echo "openwiki: npm cache is cold; run bin/warm.sh once to pin openwiki@0.9.0 under $state" >&2
exec npx -y openwiki@0.9.0 mcp --host vibe "$@"
