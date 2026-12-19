#!/usr/bin/env node
/**
 * Inventory manager Phase 0 CLI (docs/INVENTORY-MANAGER-PLAN.md).
 *
 * Operates on a local SQLite inventory DB (created on first use). The same
 * importer and lifecycle code runs against production D1 through
 * createD1InventoryStore in lib/inventory/store.ts.
 *
 * Usage:
 *   node scripts/inventory-import.mjs import --db <path> --file <petra-prodlist.csv> [--feed-ref <name>] [--now <epoch-ms>]
 *   node scripts/inventory-import.mjs approve --db <path> --gs-id <id> --price-cents <n> --by <operator> [--title <gs title>] [--category <name>]
 *   node scripts/inventory-import.mjs reject  --db <path> --gs-id <id> --reason <text>
 *   node scripts/inventory-import.mjs set-state --db <path> --gs-id <id> --state <needs_review|listed>
 *   node scripts/inventory-import.mjs set-eligibility --db <path> --gs-id <id> --value <unknown|confirmed|no> [--note <text>]
 *   node scripts/inventory-import.mjs show --db <path> --gs-id <id>
 *   node scripts/inventory-import.mjs list --db <path> [--state <state>] [--provider <name>]
 *   node scripts/inventory-import.mjs proposals --db <path> [--gs-id <id>]
 *
 * There is deliberately no bulk-approve command: bulk import is fine, bulk
 * approval is not (plan §8).
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";

import { importFeed } from "../lib/inventory/importer.ts";
import {
  approveRecord,
  rejectRecord,
  setDropshipEligibility,
  transitionRecord,
} from "../lib/inventory/lifecycle.ts";
import {
  PETRA_CONFIDENCE,
  PETRA_LICENSE_ATTRIBUTION,
  PETRA_NORMALIZATION_VERSION,
  PETRA_PROVIDER,
  parsePetraFeed,
} from "../lib/inventory/petra.ts";
import { createLocalInventoryDb } from "../lib/inventory/store.ts";
import { FUTURE_STAMP_TOLERANCE_MS, generatedStampToEpochMs } from "../lib/inventory/petra-stock-refresh.ts";

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      args[token.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      args._.push(token);
    }
  }
  return args;
}

function requireArg(args, name) {
  if (!args[name]) throw new Error(`Missing required --${name}`);
  return args[name];
}

const args = parseArgs(process.argv.slice(2));
const command = args._[0];
const dbPath = requireArg(args, "db");
const now = args.now ? Number.parseInt(args.now, 10) : Date.now();
const { store, close } = createLocalInventoryDb(dbPath);

try {
  if (command === "import") {
    const file = requireArg(args, "file");
    const feedRef = args["feed-ref"] ?? basename(file);
    // The Petra dealer feed is Windows-1252 encoded.
    const text = new TextDecoder("windows-1252").decode(readFileSync(file));
    const feed = parsePetraFeed(text, feedRef);
    // The stock check time is when Petra made the file, not when it is
    // imported, so an import can never extend checkout past the file's own
    // 7-day window. Retrieval and audit times stay the real clock.
    const stampMs = generatedStampToEpochMs(feed.generatedStamp);
    // An undated file can't be trusted to date stock: require the stamp,
    // or an explicit --now from the operator for when Petra made it.
    if (!stampMs && !args.now) {
      throw new Error("The file has no readable 'Generated' stamp; pass --now <epoch-ms> for when Petra made it.");
    }
    const checkedAt = stampMs ?? now;
    if (checkedAt > Date.now() + FUTURE_STAMP_TOLERANCE_MS) {
      throw new Error(`Refusing: the file's stock check time ${new Date(checkedAt).toISOString()} is in the future.`);
    }
    const run = await importFeed(store, {
      sourceProvider: PETRA_PROVIDER,
      sourceRef: feedRef,
      rows: feed.rows,
      licenseAttribution: PETRA_LICENSE_ATTRIBUTION,
      normalizationVersion: PETRA_NORMALIZATION_VERSION,
      confidence: PETRA_CONFIDENCE,
      now,
      checkedAt,
    });
    console.log(JSON.stringify({ feedGeneratedStamp: feed.generatedStamp, run }, null, 2));
  } else if (command === "approve") {
    const record = await approveRecord(store, requireArg(args, "gs-id"), {
      by: requireArg(args, "by"),
      approvedSellingPriceCents: Number.parseInt(requireArg(args, "price-cents"), 10),
      gsTitle: args.title,
      category: args.category,
      now,
    });
    console.log(JSON.stringify(record, null, 2));
  } else if (command === "reject") {
    const record = await rejectRecord(store, requireArg(args, "gs-id"), {
      reason: requireArg(args, "reason"),
      now,
    });
    console.log(JSON.stringify(record, null, 2));
  } else if (command === "set-state") {
    const record = await transitionRecord(store, requireArg(args, "gs-id"), requireArg(args, "state"), now);
    console.log(JSON.stringify(record, null, 2));
  } else if (command === "set-eligibility") {
    const record = await setDropshipEligibility(store, requireArg(args, "gs-id"), {
      value: requireArg(args, "value"),
      note: args.note,
      now,
    });
    console.log(JSON.stringify(record, null, 2));
  } else if (command === "show") {
    const record = await store.getRecord(requireArg(args, "gs-id"));
    if (!record) throw new Error("Record not found");
    console.log(JSON.stringify(record, null, 2));
  } else if (command === "list") {
    const records = await store.listRecordsByProvider(args.provider ?? PETRA_PROVIDER);
    const filtered = args.state ? records.filter((r) => r.state === args.state) : records;
    console.log(JSON.stringify({ count: filtered.length, records: filtered }, null, 2));
  } else if (command === "proposals") {
    const proposals = await store.listProposals(args["gs-id"]);
    console.log(JSON.stringify({ count: proposals.length, proposals }, null, 2));
  } else {
    console.error("Unknown command. See the usage comment at the top of this file.");
    process.exitCode = 2;
  }
} finally {
  close();
}
