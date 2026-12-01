#!/usr/bin/env bash
#
# install.sh: install mistty-hub plugins into Vibe's plugin folder.
# Flag form: ./install.sh <plugin|all> [--lang python|javascript]
# No-arg form: a numbered menu of every plugin, then a language menu.
# Both forms run scripts/install.py, which copies the named plugin folders
# into $VIBE_HOME/plugins (default ~/.vibe/plugins) and checks every manifest.
# Run it from a clone of the hub; a bare copy has no scripts/install.py.
# Start a new Vibe session afterwards: Vibe binds plugin hooks at session start.
# Future path: a Node installer will offer `npx mistty-hub`; until it ships,
# this script and scripts/install.py are the supported entry points.

set -u

root=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd) || exit 1

die() {
  echo "install.sh: $1" >&2
  exit 1
}

[ -f "$root/scripts/install.py" ] || die "no scripts/install.py under $root; clone the hub repo first, do not run a bare copy of this script"
command -v python3 >/dev/null 2>&1 || die "python3 not found on PATH"

had_args=$#
name=""
lang=""

while [ $# -gt 0 ]; do
  case "$1" in
    --lang)
      [ $# -ge 2 ] || die "--lang needs a value: python or javascript"
      lang=$2
      shift 2
      ;;
    *)
      name=$1
      shift
      ;;
  esac
done

case "$lang" in
  "" | python | javascript) ;;
  *) die "unknown language '$lang': use python or javascript" ;;
esac

if [ "$had_args" -eq 0 ]; then
  set --
  for dir in "$root"/plugins/python/*/; do
    [ -d "$dir" ] || die "no plugins under $root/plugins/python"
    set -- "$@" "${dir%/}"
  done

  echo "Which plugin do you want to install?"
  i=1
  for dir; do
    echo "  $i) ${dir##*/}"
    i=$((i + 1))
  done
  echo "  $i) all (every plugin)"

  while :; do
    printf 'Plugin number (Ctrl-D to quit): '
    if ! read -r choice; then
      echo
      echo "No selection; nothing installed."
      exit 0
    fi
    case "$choice" in
      *[!0-9]* | '') echo "Enter a number between 1 and $i." >&2 ;;
      *)
        if [ "$choice" -ge 1 ] && [ "$choice" -le "$i" ]; then
          break
        fi
        echo "Enter a number between 1 and $i." >&2
        ;;
    esac
  done

  if [ "$choice" -eq "$i" ]; then
    name=""
  else
    n=1
    for dir; do
      if [ "$n" -eq "$choice" ]; then
        name=${dir##*/}
        break
      fi
      n=$((n + 1))
    done
  fi

  echo "Which language twin?"
  echo "  1) python (default)"
  echo "  2) javascript"
  while :; do
    printf 'Language number (Ctrl-D to quit): '
    if ! read -r choice; then
      echo
      echo "No selection; nothing installed."
      exit 0
    fi
    case "$choice" in
      1) break ;;
      2) lang=javascript; break ;;
      *) echo "Enter 1 or 2." >&2 ;;
    esac
  done
fi

case "$name" in
  all) name="" ;;
esac

cd -- "$root" || exit 1
set --
[ -n "$name" ] && set -- "$name"
[ -n "$lang" ] && set -- "$@" --lang "$lang"
exec python3 scripts/install.py "$@"
