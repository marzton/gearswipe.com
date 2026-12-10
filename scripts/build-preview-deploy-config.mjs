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
 * Output: dist/server/wrangler.preview.json (a build artifact; dist/ is
 * gitignored). Deploy with:
 *   npx wrangler deploy --config dist/server/wrangler.preview.json
 *
 * Safety: this script refuses to write the config if the resulting D1
 * binding is not literally named "gearswipe-preview", or if the
 * production database id appears anywhere in the output.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PRODUCTION_DB_ID = "f6a19265-b859-4573-8815-5e1907a519e3";
// The one canonical preview database. The preview config must point at
// exactly this id — a differently-named check is not enough, because the
// name in the toml can stay "gearswipe-preview" while the id is edited to
// some other database.
const PREVIEW_DB_ID = "813e176c-47df-4de7-a5e5-435f7069c851";

const previewToml = readFileSync(join(root, "wrangler.preview.toml"), "utf8");
const dbName = previewToml.match(/database_name\s*=\s*"([^"]+)"/)?.[1];
const dbId = previewToml.match(/database_id\s*=\s*"([^"]+)"/)?.[1];
if (dbName !== "gearswipe-preview" || !dbId) {
  throw new Error(
    `REFUSING: wrangler.preview.toml must bind database_name "gearswipe-preview" (found "${dbName}").`,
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

const built = JSON.parse(readFileSync(join(root, "dist/server/wrangler.json"), "utf8"));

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

const out = JSON.stringify(preview);
if (out.includes(PRODUCTION_DB_ID)) {
  throw new Error("REFUSING: production database id leaked into the preview deploy config.");
}
const outPath = join(root, "dist/server/wrangler.preview.json");
writeFileSync(outPath, out);
console.log(`Wrote ${outPath} (worker "gearswipe-preview", D1 "${dbName}" ${dbId}).`);
