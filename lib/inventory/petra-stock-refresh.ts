/**
 * Stock-only refresh of LISTED Petra items from a new prodlist.csv.
 *
 * Why this exists: checkout refuses a listed item once its stock check is
 * older than DROPSHIP_STOCK_MAX_AGE_DAYS (lib/dropship-checkout.ts). The
 * importer (lib/inventory/importer.ts) never mutates a listed record, so a
 * changed quantity is parked as a proposal and the stock check is not
 * refreshed. This module plans, and can apply, the one availability-only
 * update a listed dropship item needs, and nothing else:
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
 * Used by scripts/petra-stock-refresh.mjs (prints SQL for review) and by
 * the /admin/stock page (plans, then applies on the operator's click).
 */
import { DROPSHIP_STOCK_MAX_AGE_DAYS } from "../dropship-checkout.ts";
import { PETRA_NORMALIZATION_VERSION } from "./petra.ts";
import type { NormalizedSourceRow } from "./types.ts";

/** A Generated stamp further ahead than this is refused as misdated. */
export const FUTURE_STAMP_TOLERANCE_MS = 60 * 60 * 1000;

/** The limit checkout enforces, shared so the two can't drift. */
export const STOCK_CHECK_MAX_AGE_DAYS = DROPSHIP_STOCK_MAX_AGE_DAYS;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ListedRecord = {
  gs_id: string;
  source_provider: string;
  source_id: string;
  qty_on_hand: number | null;
  po_eta_date: string | null;
  dealer_cost_cents: number | null;
  map_cents: number | null;
  approved_selling_price_cents: number;
  availability_checked_at: number | null;
  source_payload_hash: string;
  source_missing_since: number | null;
  /** created_at of the newest pending import proposal for this record. */
  newest_pending_proposal_at: number | null;
  /** Feed time of the newest completed full import for this provider. */
  newest_import_at: number | null;
};

/** The export the plan needs; every column feeds a guard. */
export const LISTED_FOR_REFRESH_SQL =
  "SELECT gs_id, source_provider, source_id, qty_on_hand, po_eta_date, " +
  "dealer_cost_cents, map_cents, approved_selling_price_cents, " +
  "availability_checked_at, source_payload_hash, source_missing_since, " +
  // A proposal is dated by its feed's own time (the run's sourceCheckedAt),
  // falling back to when it was filed for runs that predate that field.
  "(SELECT MAX(COALESCE(json_extract(r.detail_json, '$.sourceCheckedAt'), p.created_at)) " +
  "FROM inventory_diff_proposals p LEFT JOIN inventory_import_runs r ON r.id = p.run_id " +
  "WHERE p.gs_id = inventory_records.gs_id AND p.status = 'pending') " +
  "AS newest_pending_proposal_at, " +
  // The newest full import of this provider, by its feed's own time (or its
  // start for runs that predate that field). A refresh file older than it
  // could undo anything that import found: a missing row, a deduped change.
  "(SELECT MAX(COALESCE(json_extract(r2.detail_json, '$.sourceCheckedAt'), r2.started_at)) " +
  "FROM inventory_import_runs r2 WHERE r2.source_provider = inventory_records.source_provider " +
  "AND r2.status = 'completed') AS newest_import_at " +
  "FROM inventory_records WHERE state = 'listed' AND source_provider = 'petra'";

export function loadListed(raw: unknown): ListedRecord[] {
  const rows = (
    Array.isArray(raw) &&
    raw[0] &&
    Array.isArray((raw[0] as { results?: unknown }).results)
      ? (raw[0] as { results: unknown[] }).results
      : raw
  ) as Record<string, unknown>[];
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
  // between the export and the update, the UPDATE matches nothing.
  const unmarked = petra.filter((r) => !("source_missing_since" in r));
  if (unmarked.length > 0) {
    throw new Error(
      `${unmarked.length} listed row(s) have no source_missing_since column; re-export with that column`,
    );
  }
  const unproposed = petra.filter((r) => !("newest_pending_proposal_at" in r));
  if (unproposed.length > 0) {
    throw new Error(
      `${unproposed.length} listed row(s) have no newest_pending_proposal_at column; re-export with LISTED_FOR_REFRESH_SQL`,
    );
  }
  const unimported = petra.filter((r) => !("newest_import_at" in r));
  if (unimported.length > 0) {
    throw new Error(
      `${unimported.length} listed row(s) have no newest_import_at column; re-export with LISTED_FOR_REFRESH_SQL`,
    );
  }
  const unhashed = petra.filter((r) => !r.source_payload_hash);
  if (unhashed.length > 0) {
    throw new Error(
      `${unhashed.length} listed row(s) have no source_payload_hash; re-export with that column`,
    );
  }
  return petra as unknown as ListedRecord[];
}

/** Minutes America/New_York is behind UTC at the instant `utcMs`. */
function newYorkOffsetMinutes(utcMs: number): number {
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
 * stock check time must be when Petra made the file, not when we read it,
 * or an old file would look fresh.
 */
export function generatedStampToEpochMs(
  stamp: string | null | undefined,
): number | null {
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

const dollars = (cents: number | null | undefined) =>
  cents === null || cents === undefined
    ? "none"
    : `$${(cents / 100).toFixed(2)}`;

export type RefreshUpdate = {
  record: ListedRecord;
  row: NormalizedSourceRow;
  qty: number;
  poEtaDate: string | null;
  notes: string[];
};
export type RefreshHold = { record: ListedRecord; reason: string };

/** One guarded UPDATE, parameterized. Every guard is a snapshot of the export. */
export const REFRESH_UPDATE_SQL =
  "UPDATE inventory_records SET qty_on_hand = ?, po_eta_date = ?, " +
  "availability_checked_at = ?, retrieved_at = ?, source_evidence_ref = ?, " +
  "source_payload_hash = ?, normalization_version = ?, source_missing_since = NULL " +
  "WHERE gs_id = ? AND source_provider = 'petra' AND source_id = ? AND state = 'listed' " +
  "AND approved_selling_price_cents = ? AND source_payload_hash = ? " +
  // A newer import that found the item missing changes this marker.
  "AND source_missing_since IS ? " +
  // Never let an older file replace a newer stock check.
  "AND (availability_checked_at IS NULL OR availability_checked_at < ?) " +
  // Checked again when the UPDATE runs, not only when it was planned: SQL made
  // before a newer full import and run after it must change nothing.
  "AND NOT EXISTS (SELECT 1 FROM inventory_import_runs r WHERE r.source_provider = 'petra' " +
  "AND r.status = 'completed' " +
  "AND COALESCE(json_extract(r.detail_json, '$.sourceCheckedAt'), r.started_at) > ?)";

export function refreshParams(
  u: RefreshUpdate,
  now: number,
  retrievedAt: number,
): (string | number | null)[] {
  return [
    u.qty,
    u.poEtaDate,
    now,
    retrievedAt,
    u.row.sourceEvidenceRef,
    u.row.sourcePayloadHash,
    PETRA_NORMALIZATION_VERSION,
    u.record.gs_id,
    u.record.source_id,
    Number(u.record.approved_selling_price_cents),
    u.record.source_payload_hash,
    u.record.source_missing_since == null
      ? null
      : Number(u.record.source_missing_since),
    now,
    now,
  ];
}

const sqlLiteral = (value: string | number | null) =>
  value === null
    ? "NULL"
    : typeof value === "number"
      ? String(value)
      : `'${value.replace(/'/g, "''")}'`;

/**
 * Records that a Petra file of this time was applied as a stock refresh,
 * held items included. The newest-import guards read this table, so a later
 * refresh with an older file can't undo what this one saw, such as a cost rise
 * that held an item.
 */
export const RECORD_REFRESH_RUN_SQL =
  "INSERT OR IGNORE INTO inventory_import_runs (id, source_provider, source_ref, status, started_at, " +
  "finished_at, rows_seen, rows_changed, detail_json) VALUES (?, 'petra', 'stock-refresh', 'completed', ?, ?, ?, ?, ?)";

export function refreshRunParams(
  now: number,
  retrievedAt: number,
  updateCount: number,
  heldCount: number,
): (string | number | null)[] {
  return [
    `stock_refresh_${now}_${retrievedAt}`,
    retrievedAt,
    retrievedAt,
    updateCount + heldCount,
    updateCount,
    JSON.stringify({ kind: "stock-refresh", sourceCheckedAt: now, held: heldCount }),
  ];
}

/** The same UPDATE with values inlined, for an operator to read and run by hand. */
export function inlineSql(params: (string | number | null)[]): string {
  let i = 0;
  return `${REFRESH_UPDATE_SQL.replace(/\?/g, () => sqlLiteral(params[i++]))};`;
}

/**
 * Pure planner: which listed records get a stock refresh, which are held and
 * why, and the SQL for the refreshes. `now` is the new stock check time
 * (when Petra made the file); `retrievedAt` is when GearSwipe read it.
 */
export function planStockRefresh(
  feedRows: NormalizedSourceRow[],
  listed: ListedRecord[],
  now: number,
  retrievedAt: number = now,
) {
  if (!Number.isInteger(now) || now <= 0)
    throw new Error("now must be epoch milliseconds");
  if (!Number.isInteger(retrievedAt) || retrievedAt <= 0)
    throw new Error("retrievedAt must be epoch milliseconds");
  const bySku = new Map<string, NormalizedSourceRow>();
  for (const row of feedRows)
    if (!bySku.has(row.sourceId)) bySku.set(row.sourceId, row);

  const updates: RefreshUpdate[] = [];
  const held: RefreshHold[] = [];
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
    // A full import of a newer Petra file already ran. Whatever it found
    // (a row missing again, a change it didn't file twice) is newer than
    // this file, so this file can't renew the stock check.
    if (record.newest_import_at != null && Number(record.newest_import_at) > now) {
      held.push({
        record,
        reason: "a newer Petra file was already imported",
      });
      continue;
    }
    // A later import found the item missing from Petra's list. The UPDATE's
    // marker guard only matches this same snapshot, so holding here is what
    // keeps an older file from clearing a newer "missing" finding.
    if (
      record.source_missing_since != null &&
      Number(record.source_missing_since) >= now
    ) {
      held.push({
        record,
        reason: "an import as new as this file found it missing from Petra's list",
      });
      continue;
    }
    // A later import parked a cost or stock change for review on this record
    // (importer.ts leaves the stock check alone when it does). Renewing the
    // stock check from this file would sell on superseded data.
    if (
      record.newest_pending_proposal_at != null &&
      Number(record.newest_pending_proposal_at) > now
    ) {
      held.push({
        record,
        reason:
          "a newer Petra import left a change waiting for review",
      });
      continue;
    }
    // An unreadable quantity is not a sold-out reading: refreshing it would
    // mark the item out of stock with a newer check that blocks good files.
    if (row.normalizationFlags?.includes("qty_unreadable")) {
      held.push({ record, reason: "Petra's quantity for it is unreadable in this file" });
      continue;
    }
    const price = record.approved_selling_price_cents;
    const cost = row.dealerCostCents;
    if (cost === null || !Number.isFinite(cost) || cost <= 0) {
      // Same fail-closed rule as the importer: no usable cost, no refresh.
      held.push({
        record,
        reason: "Petra cost is blank, zero or unreadable in this file",
      });
      continue;
    }
    if (price <= cost) {
      held.push({
        record,
        reason: `Petra cost is now ${dollars(cost)}, at or above the ${dollars(price)} price`,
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
    // A stock refresh changes stock only. When Petra's cost or MAP moved, the
    // stored commercial values would no longer match the file, so the item is
    // held for review (the importer files the change as a proposal).
    if (cost !== record.dealer_cost_cents || row.mapCents !== record.map_cents) {
      const changes: string[] = [];
      if (cost !== record.dealer_cost_cents)
        changes.push(`cost ${dollars(record.dealer_cost_cents)} -> ${dollars(cost)}`);
      if (row.mapCents !== record.map_cents)
        changes.push(`MAP ${dollars(record.map_cents)} -> ${dollars(row.mapCents)}`);
      held.push({
        record,
        reason: `Petra changed ${changes.join(" and ")}; review the price before stock can refresh`,
      });
      continue;
    }
    const notes: string[] = [];
    if (row.qtyOnHand <= 0) notes.push("out of stock: drops off the shop");
    updates.push({
      record,
      row,
      qty: Math.max(0, row.qtyOnHand),
      poEtaDate: row.poEtaDate,
      notes,
    });
  }

  const sql = updates.map((u) => inlineSql(refreshParams(u, now, retrievedAt)));
  // Ran last, so it never blocks this file's own updates.
  {
    const params = refreshRunParams(now, retrievedAt, updates.length, held.length);
    let i = 0;
    sql.push(`${RECORD_REFRESH_RUN_SQL.replace(/\?/g, () => sqlLiteral(params[i++]))};`);
  }
  return { updates, held, sql };
}

type StatementLike = {
  bind(...values: (string | number | null)[]): StatementLike;
  run(): Promise<{ meta?: { changes?: number } }>;
};
export type RefreshDb = {
  prepare(sql: string): StatementLike;
  batch?(
    statements: StatementLike[],
  ): Promise<{ meta?: { changes?: number } }[]>;
};

/** Reads the listed export straight from D1, with every guard column. */
export async function loadListedFromDb(db: {
  prepare(sql: string): { all<T>(): Promise<{ results: T[] }> };
}): Promise<ListedRecord[]> {
  const { results } = await db
    .prepare(LISTED_FOR_REFRESH_SQL)
    .all<Record<string, unknown>>();
  return loadListed(results);
}

/**
 * Applies a plan's updates in one D1 batch (all or nothing). Each UPDATE
 * still carries its guards, so a record that changed since the plan was
 * made is skipped (0 changes) rather than overwritten.
 */
export async function applyStockRefresh(
  db: RefreshDb,
  updates: RefreshUpdate[],
  now: number,
  retrievedAt: number,
  heldCount = 0,
): Promise<{ applied: string[]; skipped: string[] }> {
  const statements = updates.map((u) =>
    db.prepare(REFRESH_UPDATE_SQL).bind(...refreshParams(u, now, retrievedAt)),
  );
  // Recorded even when every item was held: the file's time is what stops an
  // older file from undoing what this one saw. Last, so it can't block the
  // updates above (D1 runs a batch in order, all or nothing).
  statements.push(
    db.prepare(RECORD_REFRESH_RUN_SQL).bind(...refreshRunParams(now, retrievedAt, updates.length, heldCount)),
  );
  const results = db.batch
    ? await db.batch(statements)
    : await (async () => {
        const out = [];
        for (const s of statements) out.push(await s.run());
        return out;
      })();
  const applied: string[] = [];
  const skipped: string[] = [];
  results.slice(0, updates.length).forEach((result, i) => {
    ((result.meta?.changes ?? 0) > 0 ? applied : skipped).push(
      updates[i].record.source_id,
    );
  });
  return { applied, skipped };
}

/** Decodes and parses an uploaded Petra file the way the importer does. */
export function decodePetraBytes(bytes: ArrayBuffer | Uint8Array): string {
  return new TextDecoder("windows-1252").decode(bytes);
}

export type StockFreshness = {
  listedCount: number;
  /** Items checkout refuses right now (stock check over the limit, or none). */
  staleCount: number;
  oldestCheckedAt: number | null;
  /** When checkout starts refusing the oldest item. */
  expiresAt: number | null;
  level: "ok" | "soon" | "expired" | "none";
};

/** How close the listed items are to the checkout stock-check limit. */
export function stockFreshness(
  rows: { availability_checked_at: number | null }[],
  nowMs: number,
  warnDays = 2,
): StockFreshness {
  if (rows.length === 0)
    return {
      listedCount: 0,
      staleCount: 0,
      oldestCheckedAt: null,
      expiresAt: null,
      level: "none",
    };
  const checks = rows.map((r) => r.availability_checked_at);
  const limitMs = STOCK_CHECK_MAX_AGE_DAYS * DAY_MS;
  // Checkout judges each item on its own: refused once its check is over the
  // limit, or when it has none.
  const staleCount = checks.filter(
    (c) => c == null || nowMs - Number(c) > limitMs,
  ).length;
  // An item with no stock check at all can't be bought; treat it as expired.
  if (checks.some((c) => c == null))
    return {
      listedCount: rows.length,
      staleCount,
      oldestCheckedAt: null,
      expiresAt: null,
      level: "expired",
    };
  const oldest = Math.min(...(checks as number[]));
  const expiresAt = oldest + STOCK_CHECK_MAX_AGE_DAYS * DAY_MS;
  const level =
    // Checkout refuses only once the age is greater than the limit.
    nowMs > expiresAt
      ? "expired"
      : expiresAt - nowMs <= warnDays * DAY_MS
        ? "soon"
        : "ok";
  return {
    listedCount: rows.length,
    staleCount,
    oldestCheckedAt: oldest,
    expiresAt,
    level,
  };
}
