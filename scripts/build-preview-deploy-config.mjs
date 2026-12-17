/**
 * Derive the isolated payment-test Worker from the vinext build artifact.
 * Only runtime packaging metadata is copied. Routes, environment variables,
 * schedules, and production resources never carry over from the built Worker.
 * The preview D1 binding is reconstructed after checking its canonical UUID
 * against Cloudflare; it does not depend on the build having a D1 binding.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

export const PRODUCTION_DB_ID = "f6a19265-b859-4573-8815-5e1907a519e3";
export const PRODUCTION_DB_NAME = "gearswipe";
// The one canonical preview database. The preview config must point at
// exactly this id — a differently-named check is not enough, because the
// name in the toml can stay "gearswipe-preview" while the id is edited to
// some other database.
export const PREVIEW_DB_ID = "813e176c-47df-4de7-a5e5-435f7069c851";
export const PREVIEW_DB_NAME = "gearswipe-preview";
// Compatibility flags the app's SSR runtime needs (see wrangler.toml:
// without enable_nodejs_process_v2 on the pinned compatibility_date,
// every server-rendered route throws). The preview deploy config must
// carry all of them; preservation of an incomplete set is a refusal.
export const REQUIRED_COMPATIBILITY_FLAGS = [
  "nodejs_compat",
  "enable_nodejs_process_v2",
];

/**
 * Minimal structural TOML reader for wrangler configs — the subset
 * wrangler configs use: top-level key/value pairs, [table] and
 * [[array-of-tables]] headers, string / number / boolean values, and
 * arrays of scalars (single- or multi-line). Comments are discarded
 * during the parse, so a value that appears only inside a comment never
 * becomes data. The binding checks below depend on exactly that
 * property: they validate the parsed DB binding entry, never the file's
 * raw text.
 */
export function parseTomlConfig(text) {
  // Remove a trailing comment while respecting quoted strings, so a "#"
  // inside a string survives and one outside a string ends the content.
  const stripComment = (line) => {
    let quote = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote === '"') {
        if (ch === "\\") i++;
        else if (ch === '"') quote = null;
      } else if (quote === "'") {
        if (ch === "'") quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "#") {
        return line.slice(0, i);
      }
    }
    return line;
  };

  const parseValue = (raw) => {
    const v = raw.trim();
    if (v.startsWith('"')) {
      let out = "";
      for (let i = 1; i < v.length; i++) {
        const ch = v[i];
        if (ch === "\\" && i + 1 < v.length) {
          out += v[i + 1];
          i++;
        } else if (ch === '"') {
          return out;
        } else {
          out += ch;
        }
      }
      throw new Error(`Unterminated string in config value: ${raw}`);
    }
    if (v.startsWith("'")) {
      const end = v.indexOf("'", 1);
      if (end === -1) throw new Error(`Unterminated string in config value: ${raw}`);
      return v.slice(1, end);
    }
    if (v.startsWith("[")) {
      const inner = v.slice(1, v.lastIndexOf("]")).trim();
      if (!inner) return [];
      const items = [];
      let quote = null;
      let start = 0;
      for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (quote === '"') {
          if (ch === "\\") i++;
          else if (ch === '"') quote = null;
        } else if (quote === "'") {
          if (ch === "'") quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === ",") {
          items.push(inner.slice(start, i));
          start = i + 1;
        }
      }
      items.push(inner.slice(start));
      return items.map((item) => parseValue(item));
    }
    if (v === "true") return true;
    if (v === "false") return false;
    const num = Number(v);
    if (v !== "" && !Number.isNaN(num)) return num;
    return v;
  };

  const root = {};
  let current = root;
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]).trim();
    if (!line) continue;

    const arrayHeader = line.match(/^\[\[\s*([^\]]+?)\s*\]\]$/);
    if (arrayHeader) {
      const key = arrayHeader[1];
      if (!Array.isArray(root[key])) root[key] = [];
      const entry = {};
      root[key].push(entry);
      current = entry;
      continue;
    }
    const tableHeader = line.match(/^\[\s*([^\]]+?)\s*\]$/);
    if (tableHeader) {
      const key = tableHeader[1];
      if (typeof root[key] !== "object" || root[key] === null || Array.isArray(root[key])) {
        root[key] = {};
      }
      current = root[key];
      continue;
    }

    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let rawValue = line.slice(eq + 1).trim();
    // A value may span lines (a multi-line array); accumulate until the
    // brackets balance.
    while (
      rawValue.startsWith("[") &&
      (rawValue.match(/\[/g) || []).length > (rawValue.match(/\]/g) || []).length &&
      i + 1 < lines.length
    ) {
      i++;
      rawValue += ` ${stripComment(lines[i]).trim()}`;
    }
    current[key] = parseValue(rawValue);
  }
  return root;
}

/** The `d1_databases` entry carrying the "DB" binding, or undefined. */
function findDbBinding(d1Databases) {
  return Array.isArray(d1Databases)
    ? d1Databases.find((x) => x && x.binding === "DB")
    : undefined;
}

/**
 * Extract and validate the preview database's DB binding from the toml.
 * Structural: only the parsed [[d1_databases]] entry with binding "DB"
 * counts — the canonical id appearing in a comment, in another binding,
 * or anywhere else in the file does not satisfy this check.
 */
export function parsePreviewToml(previewToml) {
  const config = parseTomlConfig(previewToml);
  const db = findDbBinding(config.d1_databases);
  if (!db) {
    throw new Error(
      'REFUSING: wrangler.preview.toml has no [[d1_databases]] entry with binding "DB".',
    );
  }
  const dbName = db.database_name;
  const dbId = db.database_id;
  if (dbName !== PREVIEW_DB_NAME || !dbId) {
    throw new Error(
      `REFUSING: wrangler.preview.toml's DB binding must be database_name "${PREVIEW_DB_NAME}" (found "${dbName}").`,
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
 * Validate the built config's DB binding. The generator exists to
 * rewrite the production build output, so the built config's parsed
 * [[d1_databases]] "DB" entry must be the production database. Anything
 * else means the derivation has no sound basis and refuses.
 */
export function validateBuiltDbBinding(built) {
  const db = findDbBinding(built?.d1_databases);
  if (!db) {
    throw new Error(
      'REFUSING: the built config has no d1_databases entry with binding "DB"; cannot derive a preview config from it.',
    );
  }
  if (db.database_name !== PRODUCTION_DB_NAME || db.database_id !== PRODUCTION_DB_ID) {
    throw new Error(
      `REFUSING: the built config's DB binding is "${db.database_name}" (${db.database_id}), not the production database "${PRODUCTION_DB_NAME}" (${PRODUCTION_DB_ID}); refusing to derive a preview config from an unexpected build.`,
    );
  }
  return db;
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
  // The Sites build can have no D1 binding. If it does carry the app's DB,
  // it must be the expected source binding, and is never copied.
  if (findDbBinding(built?.d1_databases)) validateBuiltDbBinding(built);
  if (typeof built?.main !== "string" || !built.main) {
    throw new Error("REFUSING: missing built Worker entry point.");
  }

  const preview = {
    name: "gearswipe-preview",
    main: built.main,
    compatibility_date: built.compatibility_date,
    compatibility_flags: built.compatibility_flags,
    no_bundle: built.no_bundle ?? true,
    workers_dev: true,
    preview_urls: false,
    d1_databases: [
      {
        binding: "DB",
        database_name: dbName,
        database_id: dbId,
        migrations_dir: "../../migrations",
      },
    ],
  };
  if (built.rules?.length) {
    preview.rules = built.rules.map(({ type, globs, fallthrough }) => ({
      type, globs, ...(fallthrough === undefined ? {} : { fallthrough }),
    }));
  }
  if (built.assets?.directory) {
    const { directory, binding, run_worker_first, html_handling, not_found_handling } = built.assets;
    preview.assets = {
      directory,
      ...(binding === undefined ? {} : { binding }),
      ...(run_worker_first === undefined ? {} : { run_worker_first }),
      ...(html_handling === undefined ? {} : { html_handling }),
      ...(not_found_handling === undefined ? {} : { not_found_handling }),
    };
  }

  // Compatibility is a precondition, not just preservation. The SSR
  // runtime needs a pinned compatibility_date and the full required flag
  // set (see wrangler.toml); a built config missing any of them would
  // otherwise pass the equality assertions below while producing a
  // preview Worker that cannot render. Refuse, naming what is missing.
  if (!built.compatibility_date) {
    throw new Error(
      "REFUSING: the built config has no compatibility_date; the preview Worker must run under the built config's pinned compatibility date.",
    );
  }
  const builtFlags = Array.isArray(built.compatibility_flags)
    ? built.compatibility_flags
    : [];
  for (const flag of REQUIRED_COMPATIBILITY_FLAGS) {
    if (!builtFlags.includes(flag)) {
      throw new Error(
        `REFUSING: the built config is missing the required compatibility flag "${flag}" (the app's SSR runtime needs it — see wrangler.toml); refusing to emit a preview config without it.`,
      );
    }
  }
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
