#!/usr/bin/env node
/**
 * Command-line form of the Petra stock refresh (lib/inventory/petra-stock-refresh.ts).
 * The /admin/stock page does the same thing from the browser; this prints
 * the plan and SQL for an operator who wants to review and run it by hand.
 *
 * Usage:
 *   node scripts/petra-stock-refresh.mjs --file <prodlist.csv> --listed <listed.json> [--now <epoch-ms>] [--out <file.sql>]
 *
 * The new stock check time is the file's own "Generated" stamp, not the
 * time the script runs; --now is used only for a file without a readable
 * stamp, and is ignored otherwise.
 *
 * <listed.json> holds the rows of LISTED_FOR_REFRESH_SQL as a plain array,
 * or as a D1 response shaped [{ results: [...] }].
 *
 * The script writes to no database.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

import { parsePetraFeed } from "../lib/inventory/petra.ts";
import {
  FUTURE_STAMP_TOLERANCE_MS,
  decodePetraBytes,
  generatedStampToEpochMs,
  loadListed,
  planStockRefresh,
} from "../lib/inventory/petra-stock-refresh.ts";

export { generatedStampToEpochMs, loadListed, planStockRefresh };

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2)
    args[argv[i].replace(/^--/, "")] = argv[i + 1];
  return args;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file || !args.listed) {
    console.error(
      "Usage: --file <prodlist.csv> --listed <listed.json> [--now <epoch-ms>] [--out <file.sql>]",
    );
    process.exit(2);
  }
  const feed = parsePetraFeed(
    decodePetraBytes(readFileSync(args.file)),
    basename(args.file),
  );
  // The file's own stamp always wins, so --now can never make an old file
  // look fresh; it is only for a file whose stamp can't be read.
  const stampMs = generatedStampToEpochMs(feed.generatedStamp);
  if (stampMs && args.now && Number(args.now) !== stampMs) {
    console.error(
      `Ignoring --now: the file says it was generated at ${new Date(stampMs).toISOString()}.`,
    );
  }
  const now = stampMs ?? (args.now ? Number(args.now) : null);
  if (!now) {
    console.error(
      "The file has no readable 'Generated' stamp; pass --now <epoch-ms> for when Petra made it.",
    );
    process.exit(2);
  }
  // Same rule as the admin upload and the automatic import: a time in the
  // future would keep checkout selling this snapshot past its time.
  if (now > Date.now() + FUTURE_STAMP_TOLERANCE_MS) {
    console.error(
      `Refusing: the stock check time ${new Date(now).toISOString()} is in the future.`,
    );
    process.exit(2);
  }
  const listed = loadListed(JSON.parse(readFileSync(args.listed, "utf8")));
  // availability_checked_at is when Petra made the file; retrieved_at is
  // when GearSwipe read it, which is now.
  const { updates, held, sql } = planStockRefresh(
    feed.rows,
    listed,
    now,
    Date.now(),
  );

  console.log(
    `Petra file: ${basename(args.file)}${feed.generatedStamp ? ` (${feed.generatedStamp})` : ""}`,
  );
  console.log(`New stock check time: ${new Date(now).toISOString()}\n`);
  for (const u of updates) {
    const notes = u.notes.length ? ` (${u.notes.join("; ")})` : "";
    console.log(
      `REFRESH ${u.record.source_id}: qty ${u.record.qty_on_hand} -> ${u.qty}${notes}`,
    );
  }
  for (const h of held)
    console.log(`HOLD    ${h.record.source_id}: ${h.reason}`);
  console.log(`\n${updates.length} to refresh, ${held.length} held.`);

  if (args.out) {
    writeFileSync(args.out, `${sql.join("\n")}\n`);
    console.log(`SQL written to ${args.out}`);
  } else {
    console.log(`\n${sql.join("\n")}`);
  }
}
