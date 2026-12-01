#!/bin/sh
# Point git at this repo's hook shims and report the denylist status.
set -u
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd) || exit 1
git -C "$root" rev-parse --git-dir >/dev/null 2>&1 || {
  echo "setup-hooks: $root is not inside a git repo" >&2
  exit 1
}
git -C "$root" config core.hooksPath .githooks
echo "setup-hooks: core.hooksPath set to .githooks"
if [ -n "${MISTTY_DENYLIST_FILE:-}" ] && [ -f "${MISTTY_DENYLIST_FILE}" ]; then
  echo "setup-hooks: denylist found at $MISTTY_DENYLIST_FILE"
elif [ -f "$HOME/.config/mistty-hub/denylist.txt" ]; then
  echo "setup-hooks: denylist found at ~/.config/mistty-hub/denylist.txt"
else
  echo "setup-hooks: no denylist found; the guard warns and skips unless MISTTY_DENYLIST_STRICT=1"
fi
