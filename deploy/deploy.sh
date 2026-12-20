#!/usr/bin/env bash
# Builds holonet, tags the image with the git commit and restarts the container
# of the compose project in ~/docker/docker-compose/holonet. The image that was
# running before is kept as holonet:previous, so
#   docker tag holonet:previous holonet:local && docker compose up -d
# rolls back.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
compose_dir="${HOLONET_COMPOSE_DIR:-$HOME/docker/docker-compose/holonet}"
rev="$(git -C "$repo" rev-parse --short HEAD)"
dirty="$(git -C "$repo" status --porcelain | grep -q . && echo "-dirty" || true)"
tag="holonet:${rev}${dirty}"

(cd "$repo" && npm run typecheck && npm test)

if docker image inspect holonet:local >/dev/null 2>&1; then
  docker tag holonet:local holonet:previous
fi
docker build -t "$tag" "$repo"
docker tag "$tag" holonet:local
(cd "$compose_dir" && docker compose up -d)
echo "deployed $tag (previous: holonet:previous)"
