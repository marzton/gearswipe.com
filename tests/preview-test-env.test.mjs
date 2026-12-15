import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  PREVIEW_DB_ID,
  PRODUCTION_DB_ID,
  REQUIRED_COMPATIBILITY_FLAGS,
  buildPreviewDeployConfig,
  parsePreviewToml,
  resolveActivePreviewDatabaseId,
  validateBuiltDbBinding,
} from "../scripts/build-preview-deploy-config.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const CANONICAL = "813e176c-47df-4de7-a5e5-435f7069c851";
const OTHER_DB_ID = "11111111-2222-3333-4444-555555555555";

assert.equal(PREVIEW_DB_ID, CANONICAL);

const builtFixture = {
  name: "gearswipe",
  compatibility_date: "2025-08-08",
  compatibility_flags: ["nodejs_compat", "enable_nodejs_process_v2"],
  main: "index.js",
  d1_databases: [
    { binding: "DB", database_name: "gearswipe", database_id: PRODUCTION_DB_ID },
  ],
  workflows: [{ name: "research", binding: "RESEARCH" }],
  services: [{ binding: "GS_API", service: "gs-api" }],
};

// ---------- parsePreviewToml ----------

test("parsePreviewToml accepts the repo's preview config", () => {
  const toml = readFileSync(join(root, "wrangler.preview.toml"), "utf8");
  assert.deepEqual(parsePreviewToml(toml), {
    dbName: "gearswipe-preview",
    dbId: CANONICAL,
  });
});

const previewTomlWith = (dbId, dbName = "gearswipe-preview") =>
  [
    'name = "gearswipe-preview"',
    "",
    "[[d1_databases]]",
    'binding = "DB"',
    `database_name = "${dbName}"`,
    `database_id = "${dbId}"`,
    "",
  ].join("\n");

test("parsePreviewToml refuses the production id and any non-canonical id", () => {
  assert.throws(() => parsePreviewToml(previewTomlWith(PRODUCTION_DB_ID)), /production database id/);
  assert.throws(() => parsePreviewToml(previewTomlWith(OTHER_DB_ID)), /not the canonical preview database/);
});

test("parsePreviewToml refuses when the DB binding points at the production database", () => {
  assert.throws(
    () => parsePreviewToml(previewTomlWith(PRODUCTION_DB_ID, "gearswipe")),
    /REFUSING/,
  );
});

test("parsePreviewToml is not satisfied by the canonical UUID appearing only in a comment", () => {
  // The old text scan would have found the canonical id in this comment
  // and passed. The structural parse discards comments, so the DB
  // binding's own (non-canonical) id is what gets judged.
  const toml = [
    `# preview database: ${CANONICAL}`,
    'name = "gearswipe-preview"',
    "",
    "[[d1_databases]]",
    'binding = "DB"',
    'database_name = "gearswipe-preview"',
    `database_id = "${OTHER_DB_ID}"`,
    "",
  ].join("\n");
  assert.throws(() => parsePreviewToml(toml), /not the canonical preview database/);
});

test("parsePreviewToml is not satisfied by a second, non-DB binding carrying the canonical UUID", () => {
  const toml = [
    'name = "gearswipe-preview"',
    "",
    "[[d1_databases]]",
    'binding = "DB"',
    'database_name = "gearswipe-preview"',
    `database_id = "${OTHER_DB_ID}"`,
    "",
    "[[d1_databases]]",
    'binding = "OTHER"',
    'database_name = "gearswipe-preview"',
    `database_id = "${CANONICAL}"`,
    "",
  ].join("\n");
  assert.throws(() => parsePreviewToml(toml), /not the canonical preview database/);
});

test("parsePreviewToml refuses when there is no DB binding at all", () => {
  const toml = ['name = "gearswipe-preview"', ""].join("\n");
  assert.throws(() => parsePreviewToml(toml), /no \[\[d1_databases\]\] entry with binding "DB"/);
});

// ---------- resolveActivePreviewDatabaseId ----------

test("resolveActivePreviewDatabaseId returns the UUID registered under the preview name", () => {
  const list = JSON.stringify([
    { name: "gearswipe", uuid: PRODUCTION_DB_ID },
    { name: "gearswipe-preview", uuid: CANONICAL },
  ]);
  assert.equal(resolveActivePreviewDatabaseId(list), CANONICAL);
});

test("resolveActivePreviewDatabaseId refuses unparseable output and a missing preview database", () => {
  assert.throws(() => resolveActivePreviewDatabaseId("not json"), /cannot be verified/);
  assert.throws(
    () => resolveActivePreviewDatabaseId(JSON.stringify([{ name: "gearswipe", uuid: PRODUCTION_DB_ID }])),
    /cannot be verified/,
  );
});

// ---------- buildPreviewDeployConfig ----------

test("buildPreviewDeployConfig rewrites identity and binding but preserves compatibility settings", () => {
  const preview = buildPreviewDeployConfig({
    built: builtFixture,
    dbName: "gearswipe-preview",
    dbId: CANONICAL,
    activeDbId: CANONICAL,
  });
  assert.equal(preview.name, "gearswipe-preview");
  assert.deepEqual(preview.d1_databases, [
    {
      binding: "DB",
      database_name: "gearswipe-preview",
      database_id: CANONICAL,
      migrations_dir: "../../migrations",
    },
  ]);
  assert.equal(preview.workflows, undefined);
  assert.equal(preview.services, undefined);
  // The point of the guard: compatibility settings are the built config's,
  // byte for byte — same date, same flags, same order.
  assert.equal(preview.compatibility_date, builtFixture.compatibility_date);
  assert.deepEqual(preview.compatibility_flags, builtFixture.compatibility_flags);
  assert.equal(preview.main, builtFixture.main);
});

test("buildPreviewDeployConfig refuses a built config missing nodejs_compat", () => {
  const built = { ...builtFixture, compatibility_flags: ["enable_nodejs_process_v2"] };
  assert.throws(
    () =>
      buildPreviewDeployConfig({
        built,
        dbName: "gearswipe-preview",
        dbId: CANONICAL,
        activeDbId: CANONICAL,
      }),
    /missing the required compatibility flag "nodejs_compat"/,
  );
});

test("buildPreviewDeployConfig refuses a built config missing enable_nodejs_process_v2", () => {
  const built = { ...builtFixture, compatibility_flags: ["nodejs_compat"] };
  assert.throws(
    () =>
      buildPreviewDeployConfig({
        built,
        dbName: "gearswipe-preview",
        dbId: CANONICAL,
        activeDbId: CANONICAL,
      }),
    /missing the required compatibility flag "enable_nodejs_process_v2"/,
  );
});

test("buildPreviewDeployConfig refuses a built config with no compatibility flags at all", () => {
  // The old equality-only check accepted this: emitted == built, both
  // flagless. Presence of the required set is now a precondition.
  const built = { ...builtFixture };
  delete built.compatibility_flags;
  assert.throws(
    () =>
      buildPreviewDeployConfig({
        built,
        dbName: "gearswipe-preview",
        dbId: CANONICAL,
        activeDbId: CANONICAL,
      }),
    /missing the required compatibility flag "nodejs_compat"/,
  );
  assert.deepEqual(REQUIRED_COMPATIBILITY_FLAGS, [
    "nodejs_compat",
    "enable_nodejs_process_v2",
  ]);
});

test("buildPreviewDeployConfig refuses when the built config's DB binding is not the production database", () => {
  const built = {
    ...builtFixture,
    d1_databases: [
      { binding: "DB", database_name: "gearswipe-preview", database_id: CANONICAL },
    ],
  };
  assert.throws(
    () =>
      buildPreviewDeployConfig({
        built,
        dbName: "gearswipe-preview",
        dbId: CANONICAL,
        activeDbId: CANONICAL,
      }),
    /built config's DB binding/,
  );
  assert.throws(() => validateBuiltDbBinding({ d1_databases: [] }), /no d1_databases entry/);
});

test("buildPreviewDeployConfig refuses when the active database is not the canonical preview database", () => {
  assert.throws(
    () =>
      buildPreviewDeployConfig({
        built: builtFixture,
        dbName: "gearswipe-preview",
        dbId: CANONICAL,
        activeDbId: OTHER_DB_ID,
      }),
    /not the canonical preview database/,
  );
});

test("buildPreviewDeployConfig refuses a non-canonical config binding", () => {
  assert.throws(
    () =>
      buildPreviewDeployConfig({
        built: builtFixture,
        dbName: "gearswipe-preview",
        dbId: OTHER_DB_ID,
        activeDbId: OTHER_DB_ID,
      }),
    /must be "gearswipe-preview"/,
  );
});

// ---------- scripts/seed-preview-db.sh ----------

function makeNpxStub({ listJson = null, listExit = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "preview-seed-stub-"));
  const logPath = join(dir, "npx.log");
  const listPath = join(dir, "d1-list.json");
  if (listJson !== null) writeFileSync(listPath, listJson);
  const stub = [
    "#!/usr/bin/env bash",
    `echo "$*" >> "${logPath}"`,
    'if [[ "$*" == *"d1 list"* ]]; then',
    listJson !== null ? `  cat "${listPath}"` : "  :",
    `  exit ${listExit}`,
    "fi",
    "exit 0",
    "",
  ].join("\n");
  writeFileSync(join(dir, "npx"), stub, { mode: 0o755 });
  return { dir, logPath };
}

function runSeed(args, stub) {
  const result = spawnSync("bash", [join(root, "scripts/seed-preview-db.sh"), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PATH: `${stub.dir}:${process.env.PATH}` },
  });
  let npxLog = "";
  try {
    npxLog = readFileSync(stub.logPath, "utf8");
  } catch {
    // No log file means npx was never invoked.
  }
  return { ...result, npxLog };
}

const listWith = (uuid) =>
  JSON.stringify([
    { name: "gearswipe", uuid: PRODUCTION_DB_ID },
    { name: "gearswipe-preview", uuid },
  ]);

test("seed script refuses with usage when no mode is given, before running anything", () => {
  const stub = makeNpxStub();
  const result = runSeed([], stub);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Usage: bash scripts\/seed-preview-db\.sh --local\|--remote/);
  assert.equal(result.npxLog, "");
});

test("seed script refuses when both modes or an unknown argument is given", () => {
  for (const args of [["--local", "--remote"], ["--bogus"]]) {
    const stub = makeNpxStub();
    const result = runSeed(args, stub);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Usage:/);
    assert.equal(result.npxLog, "");
  }
});

test("seed script --local seeds the local database without resolving the remote binding", () => {
  const stub = makeNpxStub();
  const result = runSeed(["--local"], stub);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.npxLog, /d1 execute/);
  assert.match(result.npxLog, /--local/);
  assert.doesNotMatch(result.npxLog, /d1 list/);
});

test("seed script --remote validates the active binding, then seeds remotely", () => {
  const stub = makeNpxStub({ listJson: listWith(CANONICAL) });
  const result = runSeed(["--remote"], stub);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.npxLog, /d1 list/);
  assert.match(result.npxLog, /d1 execute/);
  assert.match(result.npxLog, /--remote/);
});

test("seed script --remote refuses when the active database is not the canonical preview database", () => {
  const stub = makeNpxStub({ listJson: listWith(OTHER_DB_ID) });
  const result = runSeed(["--remote"], stub);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /REFUSING: the active D1 database/);
  assert.match(result.npxLog, /d1 list/);
  assert.doesNotMatch(result.npxLog, /d1 execute/);
});

test("seed script --remote refuses when the active binding cannot be resolved", () => {
  const stub = makeNpxStub({ listExit: 1 });
  const result = runSeed(["--remote"], stub);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /REFUSING: could not resolve the active D1 database/);
  assert.doesNotMatch(result.npxLog, /d1 execute/);
});

test("preview allowlists runtime and static assets without copying production resources", () => {
  const built = {
    ...builtFixture,
    d1_databases: [],
    assets: { directory: "../client", binding: "ASSETS", run_worker_first: true },
    no_bundle: true,
    routes: [{ pattern: "gearswipe.com/*" }],
    vars: { STRIPE_SECRET_KEY: "never-copy" },
    kv_namespaces: [{ binding: "LIVE", id: "live" }],
    images: { binding: "IMAGES" },
    triggers: { crons: ["* * * * *"] },
  };
  const preview = buildPreviewDeployConfig({
    built, dbName: "gearswipe-preview", dbId: CANONICAL, activeDbId: CANONICAL,
  });
  assert.deepEqual(Object.keys(preview).sort(), [
    "assets", "compatibility_date", "compatibility_flags", "d1_databases",
    "main", "name", "no_bundle", "preview_urls", "workers_dev",
  ]);
  assert.deepEqual(preview.assets, built.assets);
  assert.equal(preview.no_bundle, true);
  assert.equal(preview.workers_dev, true);
  assert.equal(preview.preview_urls, false);
  assert.equal(preview.d1_databases[0].database_id, CANONICAL);
});
