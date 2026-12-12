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
# Safety: this script refuses to run unless the PARSED DB binding in
# wrangler.preview.toml — the actual [[d1_databases]] entry with
# binding = "DB" — is the database named "gearswipe-preview" with the
# canonical preview database id (813e176c-47df-4de7-a5e5-435f7069c851).
# The check is structural, not a text scan: the canonical id appearing in
# a comment, in another binding, or anywhere else in the file does not
# satisfy it. The name check alone would not be enough either: the id
# could be edited to another database while the name stays
# "gearswipe-preview", and the seed would land in the wrong database
# while everything still looked like preview. The parse is shared with
# the deploy-config generator (scripts/build-preview-deploy-config.mjs,
# parsePreviewToml) so both scripts enforce the same rule.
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

# Structural validation of the config's DB binding: parse the preview
# toml with the generator's parser and validate the actual
# [[d1_databases]] entry with binding "DB". parsePreviewToml prints its
# REFUSING reason to stderr and this exits before anything runs; on
# success CONFIG_DB_ID is the binding's own database_id.
if ! CONFIG_DB_ID="$(node --input-type=module -e '
  import { readFileSync } from "node:fs";
  import { pathToFileURL } from "node:url";
  const mod = await import(pathToFileURL("scripts/build-preview-deploy-config.mjs").href);
  try {
    const { dbId } = mod.parsePreviewToml(readFileSync("wrangler.preview.toml", "utf8"));
    process.stdout.write(dbId);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
')"; then
  echo "REFUSING: $CONFIG failed DB-binding validation (see above); not seeding." >&2
  exit 1
fi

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
