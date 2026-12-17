#!/usr/bin/env node
/**
 * Refresh stock for LISTED dropship items from a new Petra prodlist.csv.
 *
 * Why this exists: checkout refuses a listed item once its stock check is
 * older than DROPSHIP_STOCK_MAX_AGE_DAYS (lib/dropship-checkout.ts). The
 * importer (lib/inventory/importer.ts) never mutates a listed record, so a
 * changed quantity is parked as a proposal and the stock check is not
 * refreshed. This script plans the one availability-only update a listed
 * dropship item needs, and nothing else:
 *
 *   qty_on_hand, po_eta_date, availability_checked_at
 *   (plus the new feed's evidence ref, payload hash, retrieval time and
 *   normalization version, so the new stock is traceable to this file)
 *
 * It never changes prices, titles, state or the approved selling price.
 * If Petra's dealer cost or MAP moved so the approved price no longer
 * clears both, that item is held (checkout keeps refusing it once stale)
 * and reported for the operator to re-price.
 *
 * Usage:
 *   node scripts/petra-stock-refresh.mjs --file <prodlist.csv> --listed <listed.json> [--now <epoch-ms>] [--out <file.sql>]
 *
 * The new stock check time is the file's own "Generated" stamp, not the
 * time the script runs; --now is used only for a file without a readable
 * stamp, and is ignored otherwise.
 *
 * <listed.json> holds the rows of:
 *   SELECT gs_id, source_provider, source_id, qty_on_hand, po_eta_date,
 *          dealer_cost_cents, map_cents, approved_selling_price_cents,
 *          availability_checked_at, source_payload_hash, source_missing_since
 *     FROM inventory_records WHERE state = 'listed'
 * as a plain array, or as a D1 response shaped [{ results: [...] }].
 *
 * Output: a report on stdout and SQL for the operator to review and run
 * against production D1. The script itself writes to no database.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

import {
  PETRA_NORMALIZATION_VERSION,
  parsePetraFeed,
} from "../lib/inventory/petra.ts";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2)
    args[argv[i].replace(/^--/, "")] = argv[i + 1];
  return args;
}

export function loadListed(raw) {
  const rows =
    Array.isArray(raw) && raw[0] && Array.isArray(raw[0].results)
      ? raw[0].results
      : raw;
  if (!Array.isArray(rows))
    throw new Error("expected an array of listed records");
  // A row without its provider could belong to anyone; refuse the export
  // rather than guess it is Petra's.
  const unnamed = rows.filter((r) => !r.source_provider);
  if (unnamed.length > 0) {
    throw new Error(
      `${unnamed.length} listed row(s) have no source_provider; re-export with that column`,
    );
  }
  const petra = rows.filter((r) => r.source_provider === "petra");
  // The stored evidence hash is the snapshot guard: if another import lands
  // between the export and the SQL, the UPDATE matches nothing.
  const unhashed = petra.filter((r) => !r.source_payload_hash);
  const unmarked = petra.filter((r) => !("source_missing_since" in r));
  if (unmarked.length > 0) {
    throw new Error(
      `${unmarked.length} listed row(s) have no source_missing_since column; re-export with that column`,
    );
  }
  if (unhashed.length > 0) {
    throw new Error(
      `${unhashed.length} listed row(s) have no source_payload_hash; re-export with that column`,
    );
  }
  return petra;
}

/** Minutes America/New_York is behind UTC at the instant `utcMs`. */
function newYorkOffsetMinutes(utcMs) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(utcMs))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return Math.round((utcMs - asUtc) / 60000);
}

/**
 * The feed's own "Generated MM-DD-YYYY at hh:mm:ssam" stamp as epoch ms,
 * read as New York local time (EST or EDT, whichever was in force). The
 * stock check time must be when Petra made the file, not when we run the
 * script, or an old file would look fresh.
 */
export function generatedStampToEpochMs(stamp) {
  const m =
    /^Generated\s+(\d{1,2})-(\d{1,2})-(\d{4})\s+at\s+(\d{1,2}):(\d{2}):(\d{2})\s*(am|pm)$/i.exec(
      (stamp ?? "").trim(),
    );
  if (!m) return null;
  const [month, day, year, hour12, minute, second] = m.slice(1, 7).map(Number);
  // A stamp that names no real calendar time is unreadable, never "fixed up".
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth ||
    hour12 < 1 ||
    hour12 > 12 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }
  let hour = hour12 % 12;
  if (m[7].toLowerCase() === "pm") hour += 12;
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  // Guess with the offset at that wall time, then correct once, which
  // settles on the right side of a daylight-saving change.
  let utc = wallAsUtc + newYorkOffsetMinutes(wallAsUtc) * 60000;
  utc = wallAsUtc + newYorkOffsetMinutes(utc) * 60000;
  return utc;
}

const sqlString = (value) =>
  value === null || value === undefined
    ? "NULL"
    : `'${String(value).replace(/'/g, "''")}'`;
const dollars = (cents) =>
  cents === null || cents === undefined
    ? "none"
    : `$${(cents / 100).toFixed(2)}`;

/**
 * Pure planner: which listed records get a stock refresh, which are held and
 * why, and the SQL for the refreshes. `now` is the new stock check time
 * (when Petra made the file); `retrievedAt` is when GearSwipe read it.
 */
export function planStockRefresh(feedRows, listed, now, retrievedAt = now) {
  if (!Number.isInteger(now) || now <= 0)
    throw new Error("now must be epoch milliseconds");
  if (!Number.isInteger(retrievedAt) || retrievedAt <= 0)
    throw new Error("retrievedAt must be epoch milliseconds");
  const bySku = new Map();
  for (const row of feedRows)
    if (!bySku.has(row.sourceId)) bySku.set(row.sourceId, row);

  const updates = [];
  const held = [];
  for (const record of listed) {
    const row = bySku.get(record.source_id);
    if (!row) {
      held.push({ record, reason: "not in this Petra file" });
      continue;
    }
    if (
      record.availability_checked_at != null &&
      Number(record.availability_checked_at) >= now
    ) {
      held.push({
        record,
        reason: "a stock check as new as this file is already stored",
      });
      continue;
    }
    const price = record.approved_selling_price_cents;
    if (
      row.dealerCostCents === null ||
      !Number.isFinite(row.dealerCostCents) ||
      row.dealerCostCents <= 0
    ) {
      // Same fail-closed rule as the importer: no usable cost, no refresh.
      held.push({
        record,
        reason: "Petra cost is blank, zero or unreadable in this file",
      });
      continue;
    }
    if (price <= row.dealerCostCents) {
      held.push({
        record,
        reason: `Petra cost is now ${dollars(row.dealerCostCents)}, at or above the ${dollars(price)} price`,
      });
      continue;
    }
    if (row.mapCents !== null && price < row.mapCents) {
      held.push({
        record,
        reason: `MAP is now ${dollars(row.mapCents)}, above the ${dollars(price)} price`,
      });
      continue;
    }
    const notes = [];
    if (row.dealerCostCents !== record.dealer_cost_cents)
      notes.push(
        `cost ${dollars(record.dealer_cost_cents)} -> ${dollars(row.dealerCostCents)}`,
      );
    if (row.mapCents !== record.map_cents)
      notes.push(
        `MAP ${dollars(record.map_cents)} -> ${dollars(row.mapCents)}`,
      );
    if (row.qtyOnHand <= 0) notes.push("out of stock: drops off the shop");
    updates.push({
      record,
      row,
      qty: Math.max(0, row.qtyOnHand),
      poEtaDate: row.poEtaDate,
      notes,
    });
  }

  // The new stock values carry the new feed's evidence (the retrieval
  // metadata the importer refreshes on every sighting), so the record never
  // credits this file's stock to an older file. The price guard makes a stale
  // --listed export fail closed: if the approved price changed since, the
  // UPDATE matches nothing.
  const sql = updates.map(
    (u) =>
      `UPDATE inventory_records SET qty_on_hand = ${u.qty}, po_eta_date = ${sqlString(u.poEtaDate)}, ` +
      `availability_checked_at = ${now}, retrieved_at = ${retrievedAt}, ` +
      `source_evidence_ref = ${sqlString(u.row.sourceEvidenceRef)}, source_payload_hash = ${sqlString(u.row.sourcePayloadHash)}, ` +
      `normalization_version = ${sqlString(PETRA_NORMALIZATION_VERSION)}, source_missing_since = NULL ` +
      `WHERE gs_id = ${sqlString(u.record.gs_id)} AND source_provider = 'petra' ` +
      `AND source_id = ${sqlString(u.record.source_id)} AND state = 'listed' ` +
      `AND approved_selling_price_cents = ${Number(u.record.approved_selling_price_cents)} ` +
      `AND source_payload_hash = ${sqlString(u.record.source_payload_hash)} ` +
      // A newer import that found the item missing changes this marker, so
      // the older refresh then matches nothing.
      `AND source_missing_since IS ${u.record.source_missing_since == null ? "NULL" : Number(u.record.source_missing_since)} ` +
      // Never let an older file replace a newer stock check.
      `AND (availability_checked_at IS NULL OR availability_checked_at < ${now});`,
  );
  return { updates, held, sql };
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
    // Petra files are Windows-1252, decoded as the importer decodes them, so
    // payload hashes match the importer's for the same file.
    new TextDecoder("windows-1252").decode(readFileSync(args.file)),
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
