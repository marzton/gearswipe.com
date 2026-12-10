#!/usr/bin/env bash
# Seed the PREVIEW license pool with the labeled, non-redeemable test key
# (scripts/preview-seed.sql). Preview database only — see that file.
#
# Usage:
#   bash scripts/seed-preview-db.sh           # remote gearswipe-preview D1
#   bash scripts/seed-preview-db.sh --local   # local Miniflare D1
#
# Safety: this script refuses to run unless wrangler.preview.toml still
# binds the database literally named "gearswipe-preview", so it can never
# be pointed at production by editing a database id alone.
set -euo pipefail
cd "$(dirname "$0")/.."

CONFIG="wrangler.preview.toml"

if ! grep -q 'database_name = "gearswipe-preview"' "$CONFIG"; then
  echo "REFUSING: $CONFIG does not bind database_name \"gearswipe-preview\"." >&2
  exit 1
fi
if grep -q 'database_name = "gearswipe"' "$CONFIG"; then
  echo "REFUSING: $CONFIG appears to bind the production database." >&2
  exit 1
fi

MODE="--remote"
if [[ "${1:-}" == "--local" ]]; then
  MODE="--local"
fi

exec npx wrangler d1 execute gearswipe-preview \
  --config "$CONFIG" $MODE \
  --file scripts/preview-seed.sql
