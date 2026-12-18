import PostalMime from "postal-mime";

import type { MailSender } from "../dropship-notifications.ts";
import { resolveMailRoute } from "../mail-routing.ts";
import { parsePetraFeed } from "./petra.ts";
import {
  applyStockRefresh,
  decodePetraBytes,
  generatedStampToEpochMs,
  loadListedFromDb,
  planStockRefresh,
  FUTURE_STAMP_TOLERANCE_MS,
  STOCK_CHECK_MAX_AGE_DAYS,
  stockFreshness,
  type RefreshDb,
} from "./petra-stock-refresh.ts";

/**
 * Automatic Petra stock import. A Petra product list (prodlist.csv) reaches
 * the gearswipe Worker one of two ways, and both end in the same guarded,
 * stock-only refresh that the admin Petra stock page applies by hand:
 *
 *   1. Email: a message to PETRA_FEED_ADDRESS with the CSV attached, from an
 *      allowed sender whose mail passed SPF or DKIM (worker email handler).
 *   2. Feed link: the daily cron fetches PETRA_FEED_URL, when that secret is
 *      set (for a feed link or file Petra hosts for the dealer account).
 *
 * Only quantity, PO date and the stock-check time change. Prices, costs and
 * listings never change here; an item whose cost or MAP no longer fits its
 * price is held and named in the summary email instead.
 */

export const PETRA_FEED_ADDRESS = "petra-feed@gearswipe.com";
/** Used when PETRA_FEED_SENDERS is not set: only mail from petra.com. */
export const DEFAULT_PETRA_FEED_SENDERS = "@petra.com";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Largest raw message read from the feed address: a 20 MB file, base64-encoded, plus room. */
export const MAX_FEED_MAIL_BYTES = 30 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

type Db = RefreshDb & Parameters<typeof loadListedFromDb>[0];

export type PetraImportResult = {
  ok: boolean;
  /**
   * Set when mail was refused before its sender was trusted. Anyone can mail
   * the feed address, so such refusals are only logged, never emailed on.
   */
  untrustedSender?: boolean;
  source: string;
  file: string;
  generated: string | null;
  reason?: string;
  applied: string[];
  skipped: string[];
  held: { sku: string; reason: string }[];
  changes: { sku: string; qtyBefore: number | null; qtyAfter: number; notes: string[] }[];
  expiresAt: number | null;
};

function refused(source: string, file: string, reason: string, generated: string | null = null): PetraImportResult {
  return { ok: false, source, file, generated, reason, applied: [], skipped: [], held: [], changes: [], expiresAt: null };
}

/**
 * Plans and applies one Petra file. Refuses a file with no readable
 * Generated stamp, one stamped in the future, or one already older than the
 * checkout limit, so a stale or misdated file never touches the shop.
 */
export async function importPetraFile(
  db: Db,
  bytes: Uint8Array | ArrayBuffer,
  fileName: string,
  opts: { source: string; now?: number },
): Promise<PetraImportResult> {
  const now = opts.now ?? Date.now();
  const file = fileName.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 120) || "prodlist.csv";
  const size = bytes instanceof Uint8Array ? bytes.byteLength : bytes.byteLength;
  if (size <= 0 || size > MAX_FILE_BYTES) {
    return refused(opts.source, file, "The file is empty or larger than 20 MB.");
  }
  let feed;
  try {
    feed = parsePetraFeed(decodePetraBytes(bytes), file);
  } catch (error) {
    return refused(opts.source, file, error instanceof Error ? error.message : "Not a Petra product list.");
  }
  const checkedAt = generatedStampToEpochMs(feed.generatedStamp);
  if (!checkedAt) {
    return refused(opts.source, file, "The file has no readable 'Generated' date.", feed.generatedStamp);
  }
  if (checkedAt > now + FUTURE_STAMP_TOLERANCE_MS) {
    return refused(opts.source, file, "The file's 'Generated' date is in the future.", feed.generatedStamp);
  }
  if (now - checkedAt > STOCK_CHECK_MAX_AGE_DAYS * DAY_MS) {
    return refused(
      opts.source,
      file,
      `The file is more than ${STOCK_CHECK_MAX_AGE_DAYS} days old, so checkout would still refuse it.`,
      feed.generatedStamp,
    );
  }

  const listed = await loadListedFromDb(db);
  const plan = planStockRefresh(feed.rows, listed, checkedAt, now);
  const { applied, skipped } = await applyStockRefresh(db, plan.updates, checkedAt, now, plan.held.length);
  const after = stockFreshness(await loadListedFromDb(db), now);
  return {
    ok: true,
    source: opts.source,
    file,
    generated: feed.generatedStamp,
    applied,
    skipped,
    held: plan.held.map((h) => ({ sku: h.record.source_id, reason: h.reason })),
    changes: plan.updates.map((u) => ({
      sku: u.record.source_id,
      qtyBefore: u.record.qty_on_hand,
      qtyAfter: u.qty,
      notes: u.notes,
    })),
    expiresAt: after.expiresAt,
  };
}

/** Bare address from a header value like `Name <a@b.com>`. */
export function bareAddress(value: string): string {
  const angle = value.match(/<([^>]+)>/);
  return (angle ? angle[1] : value).trim().toLowerCase();
}

/**
 * Whether a sender may feed stock. The list holds full addresses and
 * `@domain` entries, comma separated. An empty list allows no one.
 */
export function isAllowedPetraSender(from: string, allowList: string): boolean {
  const address = bareAddress(from);
  const at = address.lastIndexOf("@");
  if (at < 1) return false;
  const domain = address.slice(at);
  return allowList
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) => (entry.startsWith("@") ? domain === entry : address === entry));
}

/** The authserv-id Cloudflare Email Routing writes; only its result is trusted. */
const TRUSTED_AUTHSERV = "mx.cloudflare.net";

/**
 * Whether Cloudflare's own authentication results vouch for the message's
 * From address: a DKIM signature from that address's domain (or its parent)
 * passed, or DMARC passed for that domain. SPF alone does not count, since it
 * covers only the envelope sender and not the From address that the sender
 * list is checked against. A pass for some other domain does not count, and
 * only the topmost results header from Cloudflare is read, since a sender can
 * put look-alike headers lower in its own message.
 *
 * Mail providers sign only mail their user actually sent from that address,
 * so for a full-address entry on a shared provider (a gmail.com address, say)
 * the signed From address is what ties the message to that mailbox.
 *
 * `headers` are the message's headers in order, top first.
 */
export function senderAuthenticated(
  headers: { key: string; value: string }[],
  from: string,
): boolean {
  const address = bareAddress(from);
  const domain = address.slice(address.lastIndexOf("@") + 1);
  if (!domain) return false;
  // The topmost results header is the one our own mail server added; any
  // lower one may come from the sender. Take the first, whoever it names,
  // and trust it only if it is Cloudflare's.
  // ARC headers are not read: Cloudflare documents its result in the first
  // Authentication-Results field only.
  const trusted = headers.find((h) => h.key.toLowerCase() === "authentication-results");
  if (!trusted) return false;
  const authserv = (trusted.value.split(";")[0] ?? "").trim().split(/\s+/)[0] ?? "";
  if (authserv.toLowerCase() !== TRUSTED_AUTHSERV) return false;
  const sameDomain = (value: string | undefined) => {
    if (!value) return false;
    const d = bareAddress(value).replace(/^.*@/, "").toLowerCase();
    return domain === d || domain.endsWith(`.${d}`);
  };
  for (const clause of trusted.value.split(";").map((p) => p.trim())) {
    const result = clause.match(/^(spf|dkim|dmarc)\s*=\s*(\w+)/i);
    if (!result || result[2].toLowerCase() !== "pass") continue;
    const props = Object.fromEntries(
      [...clause.matchAll(/([a-z]+\.[a-z-]+)\s*=\s*("[^"]*"|[^\s;]+)/gi)].map((m) => [
        m[1].toLowerCase(),
        m[2].replace(/^"|"$/g, ""),
      ]),
    );
    const method = result[1].toLowerCase();
    if (method === "dkim" && sameDomain(props["header.d"] ?? props["header.i"])) return true;
    if (method === "dmarc" && sameDomain(props["header.from"])) return true;
  }
  return false;
}

/** Most redirects the feed link may take before the pull gives up. */
export const MAX_FEED_REDIRECTS = 5;

/** Most MIME parts a feed message may have; more is refused unparsed. */
export const MAX_FEED_MAIL_PARTS = 50;

/**
 * Counts lines that could be MIME boundaries ("--" at a line start) without
 * decoding the message, so a flat tree of thousands of parts is refused
 * before the parser builds them.
 */
export function boundaryLineCount(raw: Uint8Array, stopAfter: number): number {
  let count = 0;
  for (let i = 0; i + 2 < raw.length; i += 1) {
    if (raw[i] === 0x0a && raw[i + 1] === 0x2d && raw[i + 2] === 0x2d) {
      count += 1;
      if (count > stopAfter) break;
    }
  }
  return count;
}

/** Parses a raw message: its headers in order and its first CSV attachment. */
export async function parsePetraMail(
  raw: ArrayBuffer | Uint8Array | string,
): Promise<{
  headers: { key: string; value: string }[];
  /** The message's From address (the header, not the envelope sender). */
  from: string;
  csv: { name: string; bytes: Uint8Array } | null;
}> {
  const email = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
  const headers = (email.headers ?? []).map((h) => ({ key: h.key, value: h.value }));
  const from = (email.from && "address" in email.from ? email.from.address : "") ?? "";
  for (const attachment of email.attachments ?? []) {
    const name = attachment.filename ?? "";
    const type = (attachment.mimeType ?? "").toLowerCase();
    if (!/\.csv$/i.test(name) && type !== "text/csv") continue;
    const content = attachment.content;
    const bytes =
      typeof content === "string"
        ? new TextEncoder().encode(content)
        : new Uint8Array(content as ArrayBuffer);
    return { headers, from, csv: { name: name || "prodlist.csv", bytes } };
  }
  return { headers, from, csv: null };
}

/** The first CSV attachment in a raw message, if any. */
export async function findCsvAttachment(
  raw: ArrayBuffer | Uint8Array | string,
): Promise<{ name: string; bytes: Uint8Array } | null> {
  return (await parsePetraMail(raw)).csv;
}

export type IncomingPetraMail = {
  /** Envelope sender, as Email Routing reports it. */
  from: string;
  to: string;
  raw: ArrayBuffer | Uint8Array;
};

/**
 * Email path: the message's From address must be on the sender list and be
 * vouched for by Cloudflare's DKIM or DMARC result for that address's domain.
 */
export async function importPetraMail(
  db: Db,
  message: IncomingPetraMail,
  opts: { allowedSenders?: string; now?: number },
): Promise<PetraImportResult> {
  const allowList = opts.allowedSenders ?? DEFAULT_PETRA_FEED_SENDERS;
  const rawBytes = message.raw instanceof Uint8Array ? message.raw : new Uint8Array(message.raw);
  if (boundaryLineCount(rawBytes, MAX_FEED_MAIL_PARTS * 2) > MAX_FEED_MAIL_PARTS * 2) {
    return {
      ...refused(`email from ${bareAddress(message.from)}`, "-", "The message has too many parts to read."),
      untrustedSender: true,
    };
  }
  const parsed = await parsePetraMail(rawBytes);
  const from = bareAddress(parsed.from || "");
  const source = `email from ${from || bareAddress(message.from)}`;
  if (!from || !isAllowedPetraSender(from, allowList)) {
    return {
      ...refused(source, "-", "The From address isn't on the Petra feed sender list (PETRA_FEED_SENDERS)."),
      untrustedSender: true,
    };
  }
  if (!senderAuthenticated(parsed.headers, from)) {
    return {
      ...refused(
        source,
        "-",
        "Cloudflare's checks didn't show a DKIM or DMARC pass for the From address's domain, so the sender can't be trusted.",
      ),
      untrustedSender: true,
    };
  }
  if (!parsed.csv) return refused(source, "-", "The message has no .csv attachment.");
  return importPetraFile(db, parsed.csv.bytes, parsed.csv.name, { source, now: opts.now });
}

/** Feed-link path: fetches the configured URL and imports it. */
export async function importPetraUrl(
  db: Db,
  url: string,
  opts: { fetcher?: typeof fetch; now?: number },
): Promise<PetraImportResult> {
  const fetcher = opts.fetcher ?? fetch;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return refused("feed link", "-", "PETRA_FEED_URL is not a valid address.");
  }
  if (parsed.protocol !== "https:") {
    return refused("feed link", "-", "PETRA_FEED_URL must be an https address.");
  }
  const source = `feed link on ${parsed.hostname}`;
  // Redirects are followed by hand so every hop is checked before it is
  // requested: one plain-http hop would expose the link's query and the file.
  let response: Response | null = null;
  let target = parsed;
  for (let hop = 0; hop <= MAX_FEED_REDIRECTS; hop += 1) {
    let answer: Response;
    try {
      answer = await fetcher(target.toString(), { redirect: "manual" });
    } catch (error) {
      return refused(source, "-", `The feed link couldn't be reached: ${error instanceof Error ? error.message : "network error"}.`);
    }
    if (answer.status >= 300 && answer.status < 400 && answer.headers.get("location")) {
      await answer.body?.cancel().catch(() => undefined);
      let next: URL;
      try {
        next = new URL(answer.headers.get("location") as string, target);
      } catch {
        return refused(source, "-", "The feed link redirected to an address that can't be read.");
      }
      if (next.protocol !== "https:") {
        return refused(source, "-", "The feed link redirected to an address that isn't https.");
      }
      target = next;
      continue;
    }
    // A fetcher that followed redirects itself must still have stayed on https.
    if (answer.url && new URL(answer.url).protocol !== "https:") {
      return refused(source, "-", "The feed link redirected to an address that isn't https.");
    }
    response = answer;
    break;
  }
  if (!response) return refused(source, "-", `The feed link redirected more than ${MAX_FEED_REDIRECTS} times.`);
  if (!response.ok) return refused(source, "-", `The feed link answered HTTP ${response.status}.`);
  const name = parsed.pathname.split("/").pop() || "prodlist.csv";
  const bytes = await readBounded(response, MAX_FILE_BYTES);
  if (!bytes) return refused(source, name, "The feed link returned more than 20 MB.");
  return importPetraFile(db, bytes, name, { source, now: opts.now });
}

/** Reads a response body, giving up (null) once it passes `limit` bytes. */
export async function readBounded(response: Response, limit: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function formatTime(ms: number | null): string {
  if (!ms) return "unknown";
  return new Date(ms).toLocaleString("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

export function buildImportSummaryEmail(
  result: PetraImportResult,
  stockPageUrl: string,
): { subject: string; text: string; html: string } {
  if (!result.ok) {
    const subject = "GearSwipe: Petra stock import refused a file";
    const lines = [
      `A Petra stock file was refused, so nothing changed.`,
      ``,
      `Source: ${result.source}`,
      `File: ${result.file}`,
      `Reason: ${result.reason}`,
      ``,
      `You can upload the file by hand at ${stockPageUrl}.`,
    ];
    return { subject, text: lines.join("\n"), html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("") };
  }
  const subject =
    result.held.length || result.skipped.length
      ? `GearSwipe: Petra stock updated for ${result.applied.length}, ${result.held.length + result.skipped.length} need a look`
      : `GearSwipe: Petra stock updated for ${result.applied.length} items`;
  const lines = [
    `Petra stock from ${result.file} (${result.generated}) was applied.`,
    `Checkout now sells these items until ${formatTime(result.expiresAt)}.`,
    ``,
    ...result.changes
      .filter((c) => result.applied.includes(c.sku))
      .map((c) => `Updated ${c.sku}: ${c.qtyBefore ?? "?"} → ${c.qtyAfter}${c.notes.length ? ` (${c.notes.join("; ")})` : ""}`),
    ...result.held.map((h) => `Held ${h.sku}: ${h.reason}`),
    ...result.skipped.map((s) => `Skipped ${s}: the record changed while the file was applied`),
    ``,
    `Source: ${result.source}. Details: ${stockPageUrl}`,
  ];
  return { subject, text: lines.join("\n"), html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("") };
}

/** Emails the import result to the GearSwipe support route. */
export async function sendImportSummary(
  result: PetraImportResult,
  send: MailSender,
  siteOrigin: string,
): Promise<boolean> {
  if (result.untrustedSender) return false;
  const route = resolveMailRoute("Gearswipe", "support");
  if (!route.to.length) return false;
  const built = buildImportSummaryEmail(result, `${siteOrigin}/admin/stock`);
  const sent = await send({ to: [...route.to], cc: [...route.cc], from: route.from, ...built });
  return sent.success;
}
