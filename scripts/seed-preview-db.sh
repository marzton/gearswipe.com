#!/usr/bin/env bash
# Seed the PREVIEW license pool with the labeled, non-redeemable test key
# (scripts/preview-seed.sql). Preview database only — see that file.
#
# Usage (exactly one mode is REQUIRED — there is no default):
#   bash scripts/seed-preview-db.sh --remote   # remote gearswipe-preview D1
#   bash scripts/seed-preview-db.sh --local    # local Miniflare D1
# Running with no mode, both modes, or an unknown argument refuses with a
# usage message before anything executes: a seed must never land in a
# database the operator did not explicitly choose.
#
# Safety: this script refuses to run unless wrangler.preview.toml still
# binds the database named "gearswipe-preview" AND the canonical preview
# database id (813e176c-47df-4de7-a5e5-435f7069c851). The name check alone
# is not enough: the id could be edited to another database while the
# name stays "gearswipe-preview", and the seed would land in the wrong
# database while everything still looked like preview.
#
# In --remote mode it additionally validates the ACTIVE binding: it
# resolves the UUID Cloudflare actually holds for the database named
# "gearswipe-preview" (`wrangler d1 list --json`) and requires it to
# equal both the canonical id and the config's database_id. A mismatch —
# or a lookup that cannot be resolved at all — refuses. The config file
# alone does not prove which database a remote seed would hit. (Local
# mode validates the config values only: Miniflare has no remote UUID.)
set -euo pipefail
cd "$(dirname "$0")/.."

CONFIG="wrangler.preview.toml"
PREVIEW_DB_NAME="gearswipe-preview"
PREVIEW_DB_ID="813e176c-47df-4de7-a5e5-435f7069c851"

usage() {
  echo "Usage: bash scripts/seed-preview-db.sh --local|--remote" >&2
  echo "  --local    seed the local Miniflare preview database" >&2
  echo "  --remote   seed the remote Cloudflare D1 preview database" >&2
  echo "Exactly one mode is required; there is no default." >&2
}

# Mode selection comes FIRST, before any check or command runs.
if [[ $# -ne 1 || ( "${1:-}" != "--local" && "${1:-}" != "--remote" ) ]]; then
  usage
  exit 2
fi
MODE="$1"

if ! grep -q "database_name = \"$PREVIEW_DB_NAME\"" "$CONFIG"; then
  echo "REFUSING: $CONFIG does not bind database_name \"$PREVIEW_DB_NAME\"." >&2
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
CONFIG_DB_ID="$(grep -o 'database_id = "[^"]*"' "$CONFIG" | head -n 1 | sed 's/^database_id = "//; s/"$//')"

if [[ "$MODE" == "--remote" ]]; then
  # Resolve the UUID of the database Cloudflare knows by the preview
  # name. Any failure — wrangler erroring, unparseable output, or no
  # database with that name — leaves ACTIVE_DB_ID empty and refuses.
  ACTIVE_DB_ID="$(npx wrangler d1 list --json 2>/dev/null | node -e '
    let s = "";
    process.stdin.on("data", (d) => { s += d; }).on("end", () => {
      try {
        const list = JSON.parse(s);
        const entry = Array.isArray(list)
          ? list.find((x) => x && x.name === "gearswipe-preview")
          : undefined;
        if (!entry || typeof entry.uuid !== "string" || !entry.uuid) process.exit(1);
        process.stdout.write(entry.uuid);
      } catch {
        process.exit(1);
      }
    });
  ')" || ACTIVE_DB_ID=""
  if [[ -z "$ACTIVE_DB_ID" ]]; then
    echo "REFUSING: could not resolve the active D1 database named \"$PREVIEW_DB_NAME\" via \`wrangler d1 list\`; not seeding an unverified database." >&2
    exit 1
  fi
  if [[ "$ACTIVE_DB_ID" != "$PREVIEW_DB_ID" ]]; then
    echo "REFUSING: the active D1 database named \"$PREVIEW_DB_NAME\" is $ACTIVE_DB_ID, not the canonical preview database ($PREVIEW_DB_ID)." >&2
    exit 1
  fi
  if [[ "$ACTIVE_DB_ID" != "$CONFIG_DB_ID" ]]; then
    echo "REFUSING: the active D1 database ($ACTIVE_DB_ID) does not match the database_id in $CONFIG ($CONFIG_DB_ID)." >&2
    exit 1
  fi
fi

exec npx wrangler d1 execute gearswipe-preview \
  --config "$CONFIG" "$MODE" \
  --file scripts/preview-seed.sql
