#!/bin/sh
# fetch the latest inkspire and restart it; rooms are kept
set -e
cd "$(dirname "$0")"
git pull --ff-only
docker compose up -d --build
docker image prune -f >/dev/null
docker compose ps
