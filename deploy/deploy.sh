#!/usr/bin/env bash
# Tries this checkout before it is merged: checks it, builds holonet:local and
# starts the compose project in ~/docker/docker-compose/holonet with it. To go
# back to the published image, "docker compose up -d" in that folder.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
compose_dir="${HOLONET_COMPOSE_DIR:-$HOME/docker/docker-compose/holonet}"
rev="$(git -C "$repo" rev-parse --short HEAD)"
dirty="$(git -C "$repo" status --porcelain | grep -q . && echo "-dirty" || true)"

(cd "$repo" && npm run typecheck && npm test)

docker build -t holonet:local --label "org.opencontainers.image.revision=${rev}${dirty}" "$repo"
(cd "$compose_dir" && HOLONET_IMAGE=holonet:local docker compose up -d)
echo "running ${rev}${dirty} (back to the published image: cd $compose_dir && docker compose up -d)"
