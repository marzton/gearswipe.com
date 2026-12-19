/**
 * Derive the Wrangler deploy config for the built Worker from the
 * @cloudflare/vite-plugin 2.x Build Output, and point Wrangler's deploy
 * redirect (`.wrangler/deploy/config.json`) at it.
 *
 * Why this exists: the 1.x plugin wrote both a Wrangler-format config
 * (`dist/server/wrangler.json`, main = the prebuilt bundle) and the deploy
 * redirect during `vite build`, so a plain `wrangler deploy` never bundled
 * from source. The 2.x plugin emits only the Build Output tree
 * (`.cloudflare/output/v1/workers/default/` with `bundle/`, `assets/`, and
 * `worker.config.json`) and writes no redirect. Without one, `wrangler
 * deploy` falls back to `wrangler.toml`, whose `main = "worker/index.ts"`
 * makes esbuild bundle from source — and the vinext virtual modules
 * (`virtual:vinext-image-adapters`, `virtual:vinext-cache-adapters`,
 * `virtual:vinext-rsc-entry`) that `vinext/server/app-router-entry`
 * imports are only resolvable by the vinext Vite plugin during the build,
 * so the dry-run fails. This script restores the 1.x contract on top of
 * the 2.x Build Output: the deploy config is generated from
 * `worker.config.json` (itself generated from `cloudflare.config.ts`),
 * keeping `cloudflare.config.ts` the single source of truth.
 *
 * The translation fails closed: a binding type this script does not know
 * how to express in Wrangler format is a refusal, never a silent drop.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const BUILD_OUTPUT_WORKER_DIR =
  ".cloudflare/output/v1/workers/default";
export const DEPLOY_CONFIG_DIR = ".wrangler/deploy";

// Module rules for the prebuilt bundle. With `no_bundle` +
// `find_additional_modules`, Wrangler walks the entry module's imports
// and uploads the files they resolve to; rule globs are matched against
// paths relative to the entry module's directory (`bundle/`). The JS
// chunks and the Wasm modules the Build Output manifest lists are all
// reached this way.
export const BUNDLE_MODULE_RULES = [
  { type: "ESModule", globs: ["**/*.js", "**/*.mjs"], fallthrough: true },
  { type: "CompiledWasm", globs: ["**/*.wasm"], fallthrough: true },
];

const toPosix = (path) => path.split(sep).join("/");

/**
 * Translate a Build Output `worker.config.json` into a Wrangler-format
 * deploy config. Pure: performs every validation and returns the config
 * object without writing it.
 *
 * `migrationsDir` is the D1 migrations directory expressed relative to
 * the directory the generated config will live in (the Build Output
 * worker directory); Wrangler resolves it relative to the config file.
 * `hasAssets` records whether the Build Output carries an `assets/`
 * directory for this Worker.
 */
export function buildDeployConfig({ built, migrationsDir, hasAssets }) {
  if (typeof built?.name !== "string" || !built.name) {
    throw new Error("REFUSING: the built worker config has no name.");
  }
  const mainModule = built?.manifest?.mainModule;
  if (typeof mainModule !== "string" || !mainModule) {
    throw new Error(
      "REFUSING: the built worker config has no manifest.mainModule; cannot derive a deploy config from it.",
    );
  }
  if (!built.compatibilityDate) {
    throw new Error(
      "REFUSING: the built worker config has no compatibilityDate; the deploy config must carry the built Worker's pinned compatibility date.",
    );
  }

  const deploy = {
    name: built.name,
    main: `bundle/${mainModule}`,
    compatibility_date: built.compatibilityDate,
    compatibility_flags: built.compatibilityFlags ?? [],
    no_bundle: true,
    find_additional_modules: true,
    rules: BUNDLE_MODULE_RULES,
  };
  if (hasAssets) {
    // worker/index.ts reads env.ASSETS; the Build Output assets directory
    // is served through that binding.
    deploy.assets = { directory: "assets", binding: "ASSETS" };
  }

  const d1Databases = [];
  const r2Buckets = [];
  const services = [];
  const workflows = [];
  for (const [binding, value] of Object.entries(built.env ?? {})) {
    switch (value?.type) {
      case "d1":
        d1Databases.push({
          binding,
          database_name: value.name,
          database_id: value.id,
          migrations_dir: migrationsDir,
        });
        break;
      case "r2":
        r2Buckets.push({ binding, bucket_name: value.name });
        break;
      case "worker":
        services.push({ binding, service: value.worker });
        break;
      case "workflow": {
        const workflow = { name: value.name, binding, class_name: value.exportName };
        if (value.worker !== built.name) workflow.script_name = value.worker;
        workflows.push(workflow);
        break;
      }
      default:
        throw new Error(
          `REFUSING: binding "${binding}" has type "${value?.type}", which this generator does not know how to express in Wrangler format; refusing to drop it silently.`,
        );
    }
  }
  if (d1Databases.length) deploy.d1_databases = d1Databases;
  if (r2Buckets.length) deploy.r2_buckets = r2Buckets;
  if (services.length) deploy.services = services;
  if (workflows.length) deploy.workflows = workflows;

  return deploy;
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const workerDir = join(root, BUILD_OUTPUT_WORKER_DIR);
  const builtPath = join(workerDir, "worker.config.json");
  if (!existsSync(builtPath)) {
    throw new Error(
      `REFUSING: ${BUILD_OUTPUT_WORKER_DIR}/worker.config.json does not exist; run the build first.`,
    );
  }
  const built = JSON.parse(readFileSync(builtPath, "utf8"));

  const deploy = buildDeployConfig({
    built,
    migrationsDir: toPosix(relative(workerDir, join(root, "migrations"))),
    hasAssets: existsSync(join(workerDir, "assets")),
  });

  const deployConfigPath = join(workerDir, "wrangler.json");
  writeFileSync(deployConfigPath, `${JSON.stringify(deploy, null, 2)}\n`);

  const redirectDir = join(root, DEPLOY_CONFIG_DIR);
  mkdirSync(redirectDir, { recursive: true });
  const redirect = {
    configPath: toPosix(relative(redirectDir, deployConfigPath)),
    auxiliaryWorkers: [],
  };
  writeFileSync(
    join(redirectDir, "config.json"),
    `${JSON.stringify(redirect)}\n`,
  );

  console.log(
    `Wrote ${BUILD_OUTPUT_WORKER_DIR}/wrangler.json (worker "${deploy.name}") and ${DEPLOY_CONFIG_DIR}/config.json redirect.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
