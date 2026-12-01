#!/bin/sh
# Runs once after scripts/install.py lands this plugin. install.py prints the
# result; a failure only warns there, and mcp/run.sh falls back to npx.
set -eu
plugin_root="$(CDPATH= cd "$(dirname "$0")/.." && pwd)"
exec "$plugin_root/bin/warm.sh"
