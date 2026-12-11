#!/usr/bin/env bash
# <xbar.title>Hextrail</xbar.title>
# <xbar.version>v1.0</xbar.version>
# <xbar.author>Hextrail</xbar.author>
# <xbar.desc>Today's local AI spend and tokens from a running Hextrail server.</xbar.desc>
# <xbar.dependencies>node</xbar.dependencies>
# <xbar.var>string(HEXTRAIL_BASE_URL="http://127.0.0.1:3000"): Hextrail server URL.</xbar.var>
# <xbar.var>string(HEXTRAIL_WINDOW="24h"): Usage window shown in the menu.</xbar.var>
# <swiftbar.hideAbout>true</swiftbar.hideAbout>
# <swiftbar.hideRunInTerminal>true</swiftbar.hideRunInTerminal>
# <swiftbar.hideDisablePlugin>true</swiftbar.hideDisablePlugin>
#
# SwiftBar / xbar plugin entry. The filename sets the refresh interval (10s).
# Rendering lives in hextrail-menu.mjs; this wrapper only finds Node, because
# apps launched from the macOS GUI get a minimal PATH.
# `hextrail.10s.sh --copy` copies the raw widget JSON to the clipboard.

# Follow symlinks so the renderer is found next to the real file in the repo.
src="${BASH_SOURCE[0]}"
while [ -L "$src" ]; do
  dir="$(cd -P "$(dirname "$src")" >/dev/null 2>&1 && pwd)"
  src="$(readlink "$src")"
  case "$src" in /*) ;; *) src="$dir/$src" ;; esac
done
SCRIPT_DIR="$(cd -P "$(dirname "$src")" >/dev/null 2>&1 && pwd)"
SCRIPT_PATH="$SCRIPT_DIR/$(basename "$src")"

node_ok() {
  [ -x "$1" ] || return 1
  major="$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null)" || return 1
  [ -n "$major" ] && [ "$major" -ge 18 ] 2>/dev/null
}

NODE=""
for candidate in \
  "$(command -v node 2>/dev/null)" \
  /opt/homebrew/bin/node \
  /usr/local/bin/node \
  "$HOME/.volta/bin/node" \
  $(ls -1d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -r); do
  if [ -n "$candidate" ] && node_ok "$candidate"; then
    NODE="$candidate"
    break
  fi
done

if [ -z "$NODE" ]; then
  if [ "${1:-}" = "--copy" ]; then exit 1; fi
  echo "◆ needs node | color=#e5484d"
  echo "---"
  echo "Hextrail widget needs Node.js 22+"
  echo "Looked in PATH, /opt/homebrew/bin, /usr/local/bin, ~/.volta, ~/.nvm"
  echo "Install Node.js | href=https://nodejs.org/en/download"
  echo "Retry | refresh=true"
  exit 0
fi

export NODE_NO_WARNINGS=1
export HEXTRAIL_PLUGIN_PATH="$SCRIPT_PATH"

if [ "${1:-}" = "--copy" ]; then
  "$NODE" "$SCRIPT_DIR/hextrail-menu.mjs" --copy | /usr/bin/pbcopy
  exit 0
fi

exec "$NODE" "$SCRIPT_DIR/hextrail-menu.mjs"
