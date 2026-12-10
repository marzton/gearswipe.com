#!/usr/bin/env bash
# Seed the PREVIEW license pool with the labeled, non-redeemable test key
# (scripts/preview-seed.sql). Preview database only — see that file.
#
# Usage:
#   bash scripts/seed-preview-db.sh           # remote gearswipe-preview D1
#   bash scripts/seed-preview-db.sh --local   # local Miniflare D1
#
# Safety: this script refuses to run unless wrangler.preview.toml still
# binds the database named "gearswipe-preview" AND the canonical preview
# database id (813e176c-47df-4de7-a5e5-435f7069c851). The name check alone
# is not enough: the id could be edited to another database while the
# name stays "gearswipe-preview", and the seed would land in the wrong
# database while everything still looked like preview.
set -euo pipefail
cd "$(dirname "$0")/.."

CONFIG="wrangler.preview.toml"
PREVIEW_DB_ID="813e176c-47df-4de7-a5e5-435f7069c851"

if ! grep -q 'database_name = "gearswipe-preview"' "$CONFIG"; then
  echo "REFUSING: $CONFIG does not bind database_name \"gearswipe-preview\"." >&2
  exit 1
fi
if grep -q 'database_name = "gearswipe"' "$CONFIG"; then
  echo "REFUSING: $CONFIG appears to bind the production database." >&2
  exit 1
fi
if ! grep -q "database_id = \"$PREVIEW_DB_ID\"" "$CONFIG"; then
  echo "REFUSING: $CONFIG database_id is not the canonical preview database ($PREVIEW_DB_ID)." >&2
  exit 1
fi

MODE="--remote"
if [[ "${1:-}" == "--local" ]]; then
  MODE="--local"
fi

exec npx wrangler d1 execute gearswipe-preview \
  --config "$CONFIG" $MODE \
  --file scripts/preview-seed.sql
