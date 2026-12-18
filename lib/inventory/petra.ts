import { createHash } from "node:crypto";

import { parseCsv } from "./csv.ts";
import { CHECK_FLAGS, type CheckFlag, type NormalizedSourceRow } from "./types.ts";

/**
 * Tier 1 adapter — Petra dealer feed (plan §5). The Dec 10, 2026 prodlist.csv
 * is the reference fixture: line 1 is a title, line 2 the generation stamp,
 * line 3 the header, data from line 4. The file is Windows-1252 encoded;
 * callers reading it from disk should decode accordingly (the CLI does).
 */

export const PETRA_PROVIDER = "petra";
export const PETRA_NORMALIZATION_VERSION = "petra-csv-v1";
/** Tier 1 structured feed from the supplier of record. */
export const PETRA_CONFIDENCE = "high";
/**
 * The feed is supplied to authorized Petra dealers for dealer use. No
 * standalone rights document accompanies it, so this attribution is carried
 * on every record and into every downstream use (plan §3).
 */
export const PETRA_LICENSE_ATTRIBUTION =
  "Petra Industries dealer feed (prodlist.csv) — dealer use only. Product data and images are supplied by Petra Industries for authorized dealer use; brand names, product copy, and images remain the property of Petra Industries and the respective brands.";

const REQUIRED_COLUMNS = [
  "PETRA SKU",
  "DESCRIPTION",
  "AVAILABLE",
  "PRICE",
  "UPC",
  "MAP",
  "MSRP",
  "PO ETA DATE",
] as const;

/** Parse a money string ("1,299.99", "48.99", "0.00") to integer cents without float error. Returns null when unparseable. */
export function parseMoneyToCents(value: string): number | null {
  const cleaned = value.trim().replace(/[$,]/g, "");
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const dollars = Number.parseInt(match[1], 10);
  const cents = Number.parseInt((match[2] ?? "0").padEnd(2, "0"), 10);
  return dollars * 100 + cents;
}

/** A MAP or MSRP of exactly 0 in the Petra feed means "none published", not a price of $0. */
function moneyOrNull(value: string): number | null {
  const cents = parseMoneyToCents(value);
  return cents === null || cents === 0 ? null : cents;
}

/**
 * Normalize a raw UPC cell. Empty → null + upc_missing. Present but not a
 * sane 12/13-digit code (the feed's literal "NONE" is the common case) →
 * null + upc_invalid_format: a bogus value is never stored as a dedupe key.
 */
export function normalizeUpc(value: string): { upc: string | null; flag: CheckFlag | null } {
  const trimmed = value.trim();
  if (trimmed === "") return { upc: null, flag: CHECK_FLAGS.UPC_MISSING };
  if (!/^\d{12,13}$/.test(trimmed)) return { upc: null, flag: CHECK_FLAGS.UPC_INVALID_FORMAT };
  return { upc: trimmed, flag: null };
}

/** Petra PO ETA dates arrive as M/D/YY ("12/14/26"); normalize to ISO YYYY-MM-DD. Unparseable → null. */
export function normalizePoEtaDate(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(trimmed);
  if (!match) return null;
  const month = Number.parseInt(match[1], 10);
  const day = Number.parseInt(match[2], 10);
  let year = Number.parseInt(match[3], 10);
  if (year < 100) year += 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Reject impossible calendar dates (02/31, 04/31, 02/29 in a non-leap
  // year): Date.UTC silently rolls overflow days into the next month, so
  // round-trip the components instead of trusting the range check.
  const constructed = new Date(Date.UTC(year, month - 1, day));
  if (
    constructed.getUTCFullYear() !== year ||
    constructed.getUTCMonth() !== month - 1 ||
    constructed.getUTCDate() !== day
  ) {
    return null;
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}`;
}

export interface PetraFeed {
  /** The feed's own generation stamp text from line 2, when present. */
  generatedStamp: string | null;
  rows: NormalizedSourceRow[];
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Parse a whole Petra feed. Throws on a structurally malformed feed (missing
 * header or required columns) — a malformed feed blocks the import run
 * entirely rather than importing partial garbage (plan §2, fail closed).
 * Individual bad rows do not throw; the importer flags and skips them.
 */
export function parsePetraFeed(text: string, feedRef: string): PetraFeed {
  const records = parseCsv(text);
  if (records.length < 3) {
    throw new Error(`Petra feed ${feedRef}: expected title, generation, and header lines; got ${records.length} record(s)`);
  }
  const header = records[2].fields.map((f) => f.trim());
  const columnIndex = new Map<string, number>();
  header.forEach((name, idx) => columnIndex.set(name, idx));
  for (const column of REQUIRED_COLUMNS) {
    if (!columnIndex.has(column)) {
      throw new Error(`Petra feed ${feedRef}: header is missing required column "${column}"`);
    }
  }
  const generatedStamp = records[1].fields.join(" ").trim() || null;
  const get = (fields: string[], column: string): string => fields[columnIndex.get(column) ?? -1] ?? "";

  const rows: NormalizedSourceRow[] = [];
  for (const record of records.slice(3)) {
    // Skip blank trailing lines.
    if (record.fields.every((f) => f.trim() === "")) continue;
    const fields = record.fields;
    const { upc, flag: upcFlag } = normalizeUpc(get(fields, "UPC"));
    const normalizationFlags: CheckFlag[] = upcFlag ? [upcFlag] : [];
    const availableRaw = get(fields, "AVAILABLE").trim();
    const qtyReadable = /^-?\d+$/.test(availableRaw);
    const available = qtyReadable ? Number.parseInt(availableRaw, 10) : 0;
    if (!qtyReadable) normalizationFlags.push(CHECK_FLAGS.QTY_UNREADABLE);
    rows.push({
      sourceId: get(fields, "PETRA SKU").trim(),
      upc,
      sourceTitle: get(fields, "DESCRIPTION").trim(),
      sourceDescription: get(fields, "LONG DESC").trim() || null,
      sourceUrl: get(fields, "IMAGE URL").trim() || null,
      sourceEvidenceRef: `${feedRef}#line-${record.lineNumber}`,
      sourcePayloadHash: sha256Hex(record.raw),
      dealerCostCents: parseMoneyToCents(get(fields, "PRICE")),
      msrpCents: moneyOrNull(get(fields, "MSRP")),
      mapCents: moneyOrNull(get(fields, "MAP")),
      currency: "USD",
      qtyOnHand: available,
      poEtaDate: normalizePoEtaDate(get(fields, "PO ETA DATE")),
      normalizationFlags,
    });
  }
  return { generatedStamp, rows };
}
