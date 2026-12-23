#!/bin/sh
# Starts the launcher with the newest Node found: the one in PATH or any that
# nvm installed. Nothing to change here when Node is updated.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
min=24

major() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

best="" best_v=0
for node in "$(command -v node || true)" $(ls -d "${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin/node 2>/dev/null | sort -Vr); do
  [ -x "$node" ] || continue
  v="$(major "$node")"
  if [ "$v" -gt "$best_v" ]; then best="$node" best_v="$v"; fi
done
if [ "$best_v" -lt "$min" ]; then
  echo "holonet launcher: Node $min or newer not found (PATH or nvm)" >&2
  exit 1
fi
[ "${1:-}" = --which ] && { echo "$best"; exit 0; }

# the sessions get the same Node, and claude's usual folder
PATH="$(dirname "$best"):$HOME/.local/bin:$PATH"
export PATH
exec "$best" "$here/main.ts"
