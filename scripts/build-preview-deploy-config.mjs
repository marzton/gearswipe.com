/**
 * Generate the PREVIEW deploy config from the production build output.
 *
 * Why this exists: the deployable unit for this app is the vinext build
 * output in dist/server (its generated wrangler.json, no_bundle). A plain
 * `wrangler deploy -c wrangler.preview.toml` cannot work — wrangler would
 * try to bundle worker/index.ts itself and fail on vinext's virtual
 * modules (virtual:vinext-rsc-entry etc.). So the preview deploy takes
 * the built config and rewrites only the environment-specific fields:
 *
 *   - name            -> gearswipe-preview (separate Worker)
 *   - d1_databases    -> the gearswipe-preview database ONLY, read from
 *                        wrangler.preview.toml so there is one source of
 *                        truth for the preview database id
 *   - workflows       -> removed (the named workflows belong to the
 *                        production Worker's resources)
 *   - services        -> removed (preview is payment-test scoped; the
 *                        newsletter route degrades without GS_API)
 *
 * Everything else — including compatibility_date and
 * compatibility_flags — is carried through from the built config
 * unchanged, and buildPreviewDeployConfig asserts that before anything
 * is written: a preview deploy must run under the same Worker
 * compatibility settings as the production build it was derived from.
 *
 * Output: dist/server/wrangler.preview.json (a build artifact; dist/ is
 * gitignored). Deploy with:
 *   npx wrangler deploy --config dist/server/wrangler.preview.json
 *
 * Safety: this script refuses to write the config unless the database
 * that will actually be deployed against is the canonical preview
 * database. That means all of: wrangler.preview.toml binds the name
 * "gearswipe-preview" with the canonical preview database id (never the
 * production id), AND the UUID Cloudflare actually holds for the
 * database named "gearswipe-preview" (resolved via
 * `wrangler d1 list --json`) equals that same id. A mismatch — or a
 * lookup that cannot be resolved at all — refuses. The config file
 * alone does not prove which database a deploy would bind.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

export const PRODUCTION_DB_ID = "f6a19265-b859-4573-8815-5e1907a519e3";
// The one canonical preview database. The preview config must point at
// exactly this id — a differently-named check is not enough, because the
// name in the toml can stay "gearswipe-preview" while the id is edited to
// some other database.
export const PREVIEW_DB_ID = "813e176c-47df-4de7-a5e5-435f7069c851";
export const PREVIEW_DB_NAME = "gearswipe-preview";

/** Extract and validate the preview database binding from the toml text. */
export function parsePreviewToml(previewToml) {
  const dbName = previewToml.match(/database_name\s*=\s*"([^"]+)"/)?.[1];
  const dbId = previewToml.match(/database_id\s*=\s*"([^"]+)"/)?.[1];
  if (dbName !== PREVIEW_DB_NAME || !dbId) {
    throw new Error(
      `REFUSING: wrangler.preview.toml must bind database_name "${PREVIEW_DB_NAME}" (found "${dbName}").`,
    );
  }
  if (dbId === PRODUCTION_DB_ID) {
    throw new Error("REFUSING: preview config points at the production database id.");
  }
  if (dbId !== PREVIEW_DB_ID) {
    throw new Error(
      `REFUSING: preview config database_id "${dbId}" is not the canonical preview database (${PREVIEW_DB_ID}).`,
    );
  }
  return { dbName, dbId };
}

/**
 * Resolve the UUID of the D1 database Cloudflare knows by the preview
 * name, from `wrangler d1 list --json` output. Throws (refuses) when the
 * output is unparseable or no database carries the preview name.
 */
export function resolveActivePreviewDatabaseId(listJson) {
  let list;
  try {
    list = JSON.parse(listJson);
  } catch {
    throw new Error(
      "REFUSING: could not parse `wrangler d1 list --json` output; the active preview database cannot be verified.",
    );
  }
  const entry = Array.isArray(list)
    ? list.find((x) => x && x.name === PREVIEW_DB_NAME)
    : undefined;
  if (!entry || typeof entry.uuid !== "string" || !entry.uuid) {
    throw new Error(
      `REFUSING: no D1 database named "${PREVIEW_DB_NAME}" was returned by \`wrangler d1 list\`; the active preview database cannot be verified.`,
    );
  }
  return entry.uuid;
}

/**
 * Build the preview deploy config from the built config. Pure: performs
 * every validation and returns the config object without writing it.
 *
 * `activeDbId` is the UUID resolved from Cloudflare for the preview
 * database name (see resolveActivePreviewDatabaseId); it must equal both
 * the canonical preview id and the config's database_id.
 */
export function buildPreviewDeployConfig({ built, dbName, dbId, activeDbId }) {
  if (dbName !== PREVIEW_DB_NAME || dbId !== PREVIEW_DB_ID) {
    throw new Error(
      `REFUSING: preview binding must be "${PREVIEW_DB_NAME}" (${PREVIEW_DB_ID}); got "${dbName}" (${dbId}).`,
    );
  }
  if (activeDbId !== PREVIEW_DB_ID) {
    throw new Error(
      `REFUSING: the active D1 database named "${PREVIEW_DB_NAME}" is ${activeDbId}, not the canonical preview database (${PREVIEW_DB_ID}).`,
    );
  }
  if (activeDbId !== dbId) {
    throw new Error(
      `REFUSING: the active D1 database (${activeDbId}) does not match the database_id in wrangler.preview.toml (${dbId}).`,
    );
  }

  const preview = {
    ...built,
    name: "gearswipe-preview",
    topLevelName: "gearswipe-preview",
    configPath: "wrangler.preview.json",
    userConfigPath: "wrangler.preview.json",
    d1_databases: [
      {
        binding: "DB",
        database_name: dbName,
        database_id: dbId,
        migrations_dir: "../../migrations",
      },
    ],
    workflows: [],
    services: [],
  };

  // The preview Worker must run under exactly the compatibility settings
  // of the build it was derived from. The spread above carries them
  // through; assert it so a future edit to this generator cannot
  // silently drop or alter them.
  if (preview.compatibility_date !== built.compatibility_date) {
    throw new Error(
      `REFUSING: preview compatibility_date "${preview.compatibility_date}" differs from the built config's "${built.compatibility_date}".`,
    );
  }
  if (
    JSON.stringify(preview.compatibility_flags ?? null) !==
    JSON.stringify(built.compatibility_flags ?? null)
  ) {
    throw new Error(
      "REFUSING: preview compatibility_flags differ from the built config's compatibility_flags.",
    );
  }

  const out = JSON.stringify(preview);
  if (out.includes(PRODUCTION_DB_ID)) {
    throw new Error("REFUSING: production database id leaked into the preview deploy config.");
  }
  return preview;
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const previewToml = readFileSync(join(root, "wrangler.preview.toml"), "utf8");
  const { dbName, dbId } = parsePreviewToml(previewToml);

  let listJson;
  try {
    listJson = execFileSync("npx", ["wrangler", "d1", "list", "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    throw new Error(
      "REFUSING: `wrangler d1 list --json` failed; the active preview database cannot be verified. Run with Cloudflare access (dashboard login or API token) configured.",
    );
  }
  const activeDbId = resolveActivePreviewDatabaseId(listJson);

  const built = JSON.parse(readFileSync(join(root, "dist/server/wrangler.json"), "utf8"));
  const preview = buildPreviewDeployConfig({ built, dbName, dbId, activeDbId });

  const outPath = join(root, "dist/server/wrangler.preview.json");
  writeFileSync(outPath, JSON.stringify(preview));
  console.log(`Wrote ${outPath} (worker "gearswipe-preview", D1 "${dbName}" ${dbId}).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
