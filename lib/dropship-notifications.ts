import type { DropshipOrderRow } from "./dropship-checkout.ts";
import type { D1Like } from "./license-pool.ts";
import { resolveMailRoute } from "./mail-routing.ts";

/**
 * Emails for dropship orders (migration 0014):
 * - the operator notice that a paid order needs placing with the supplier,
 * - the buyer's receipt, shipped notice and cancellation notice.
 *
 * Every send is exactly-once: the matching timestamp column is claimed with
 * a conditional UPDATE before the mail goes out, and released again if the
 * send fails so a retry can try once more. Mail failures never throw.
 *
 * No card data ever reaches these emails (GearSwipe never has it). The
 * buyer's phone goes only to the operator, who needs it for the supplier.
 */

export type MailMessage = {
  to: string | string[];
  cc?: string[];
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  from?: string;
};

export type MailSender = (
  message: MailMessage,
) => Promise<{ success: boolean; reason?: string; error?: string }>;

export type DropshipNotificationOrder = DropshipOrderRow & {
  livemode?: number | null;
  tracking_carrier?: string | null;
  tracking_ref?: string | null;
  supplier_order_ref?: string | null;
  operator_notified_at?: number | null;
  buyer_confirmed_at?: number | null;
  buyer_shipped_notified_at?: number | null;
  buyer_cancelled_notified_at?: number | null;
  stripe_refund_id?: string | null;
};

export type Carrier = "ups" | "usps" | "fedex" | "dhl" | "other";

export type NotificationResult = "sent" | "already_sent" | "failed" | "no_recipient";

export type BuiltEmail = { subject: string; html: string; text: string };

export const DROPSHIP_BUYER_FROM = "no-reply@gearswipe.com";

const TEST_SUBJECT_PREFIX = "[TEST] ";
const BUYER_TEST_BANNER = "This is a test order. No money was charged.";
const OPERATOR_TEST_BANNER =
  "Test order: placed with a Stripe test card. Do not order from the supplier.";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isTestOrder(order: { livemode?: number | null }): boolean {
  return order.livemode !== 1;
}

function subjectFor(order: { livemode?: number | null }, subject: string): string {
  return isTestOrder(order) ? `${TEST_SUBJECT_PREFIX}${subject}` : subject;
}

function trimOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

export function formatMoney(amountCents: number, currency: string): string {
  const code = (currency || "usd").toUpperCase();
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: code }).format(
      amountCents / 100,
    );
  } catch {
    return `${(amountCents / 100).toFixed(2)} ${code}`;
  }
}

export function normalizeCarrier(input: string): Carrier {
  const key = String(input ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (!key) return "other";
  if (key === "ups" || key.startsWith("unitedparcel")) return "ups";
  if (
    key === "usps" ||
    key.startsWith("unitedstatespostal") ||
    key.startsWith("uspostal") ||
    key === "postalservice"
  ) {
    return "usps";
  }
  if (key.startsWith("fedex") || key.startsWith("federalexpress")) return "fedex";
  if (key.startsWith("dhl")) return "dhl";
  return "other";
}

/** Official carrier tracking pages. Null for "other" or a blank number. */
export function trackingUrlFor(carrier: Carrier, trackingNumber: string): string | null {
  const number = String(trackingNumber ?? "").trim();
  if (!number) return null;
  const n = encodeURIComponent(number);
  switch (carrier) {
    case "ups":
      return `https://www.ups.com/track?tracknum=${n}`;
    case "usps":
      return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`;
    case "fedex":
      return `https://www.fedex.com/fedextrack/?trknbr=${n}`;
    case "dhl":
      return `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${n}&submit=1`;
    default:
      return null;
  }
}

const CARRIER_NAMES: Record<Exclude<Carrier, "other">, string> = {
  ups: "UPS",
  usps: "USPS",
  fedex: "FedEx",
  dhl: "DHL",
};

function carrierDisplayName(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const carrier = normalizeCarrier(trimmed);
  return carrier === "other" ? trimmed : CARRIER_NAMES[carrier];
}

/** Short customer-facing order number. */
export function orderNumber(order: { id: string }): string {
  return `GS-${order.id.slice(-8).toUpperCase()}`;
}

type ParsedShipping = {
  name: string | null;
  addressLines: string[];
  phone: string | null;
  unreadable: boolean;
};

function parseShipping(order: { shipping_json: string | null; buyer_name: string | null }): ParsedShipping | null {
  if (!order.shipping_json) return null;
  try {
    const parsed = JSON.parse(order.shipping_json) as {
      name?: string | null;
      phone?: string | null;
      address?: {
        line1?: string | null;
        line2?: string | null;
        city?: string | null;
        state?: string | null;
        postal_code?: string | null;
        country?: string | null;
      } | null;
    };
    const a = parsed?.address ?? {};
    const cityLine = [
      [a.city, a.state].filter((v) => v && String(v).trim()).join(", "),
      a.postal_code ?? "",
    ]
      .filter((v) => v && String(v).trim())
      .join(" ");
    const addressLines = [a.line1 ?? "", a.line2 ?? "", cityLine, a.country ?? ""]
      .map((line) => String(line).trim())
      .filter((line) => line !== "");
    const name = (parsed?.name ?? order.buyer_name ?? "").trim() || null;
    const phone = (parsed?.phone ?? "").trim() || null;
    return { name, addressLines, phone, unreadable: false };
  } catch {
    return { name: null, addressLines: [], phone: null, unreadable: true };
  }
}

/** Ship-to lines; phone only when asked (operator email). */
function shipToLines(order: DropshipNotificationOrder, includePhone: boolean): string[] {
  const shipping = parseShipping(order);
  if (!shipping) return [];
  if (shipping.unreadable) return ["(shipping address could not be read; see the Stripe session)"];
  const lines = [shipping.name ?? "", ...shipping.addressLines].filter((l) => l !== "");
  if (includePhone && shipping.phone) lines.push(`Phone: ${shipping.phone}`);
  return lines;
}

function firstName(order: DropshipNotificationOrder): string | null {
  const shipping = parseShipping(order);
  const full = (order.buyer_name ?? shipping?.name ?? "").trim();
  if (!full) return null;
  return full.split(/\s+/)[0] ?? null;
}

// ---------------------------------------------------------------------------
// HTML building blocks (inline styles only, no images or scripts)
// ---------------------------------------------------------------------------

const WRAP_STYLE =
  "font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;max-width:560px;margin:0 auto;padding:16px;";
const BANNER_STYLE =
  "margin:0 0 16px;padding:10px 12px;background:#fff4e5;border:1px solid #f0b75e;border-radius:4px;font-weight:bold;color:#7a4a00;";
const LABEL_STYLE = "padding:4px 12px 4px 0;color:#555;vertical-align:top;white-space:nowrap;";
const VALUE_STYLE = "padding:4px 0;vertical-align:top;";
const LINK_STYLE = "color:#0b5cad;";

function htmlLayout(bannerText: string | null, bodyHtml: string): string {
  const banner = bannerText ? `<p style="${BANNER_STYLE}">${escapeHtml(bannerText)}</p>` : "";
  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#ffffff;"><div style="${WRAP_STYLE}">${banner}${bodyHtml}</div></body></html>`;
}

function p(html: string): string {
  return `<p style="margin:0 0 12px;">${html}</p>`;
}

function link(href: string, label: string): string {
  return `<a href="${escapeHtml(href)}" style="${LINK_STYLE}">${escapeHtml(label)}</a>`;
}

/** rows: [label, already-escaped HTML value] */
function table(rows: Array<[string, string]>): string {
  const body = rows
    .map(
      ([label, value]) =>
        `<tr><td style="${LABEL_STYLE}">${escapeHtml(label)}</td><td style="${VALUE_STYLE}">${value}</td></tr>`,
    )
    .join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 16px;">${body}</table>`;
}

function linesHtml(lines: string[]): string {
  return lines.map((line) => escapeHtml(line)).join("<br>");
}

function textBlock(bannerText: string | null, lines: string[]): string {
  return [...(bannerText ? [bannerText, ""] : []), ...lines].join("\n");
}

function supportLineText(supportEmail: string): string {
  return `Questions? Just reply to this email or write to ${supportEmail}.`;
}

function supportLineHtml(supportEmail: string): string {
  return p(
    `Questions? Just reply to this email or write to ${link(`mailto:${supportEmail}`, supportEmail)}.`,
  );
}

// ---------------------------------------------------------------------------
// Email builders
// ---------------------------------------------------------------------------

export function buildOperatorOrderEmail(
  order: DropshipNotificationOrder,
  opts: { adminOrdersUrl: string },
): BuiltEmail {
  const num = orderNumber(order);
  const banner = isTestOrder(order) ? OPERATOR_TEST_BANNER : null;
  const provider = order.source_provider;
  const paid = formatMoney(order.amount_cents, order.currency);
  const shipTo = shipToLines(order, true);
  const shipToOrNone = shipTo.length ? shipTo : ["(no shipping address recorded)"];
  const session = order.stripe_session_id ?? "unknown";

  const subject = subjectFor(order, `Paid order ${num}: place with ${provider}`);

  const text = textBlock(banner, [
    `Order ${num} is paid and needs to be placed with ${provider}.`,
    "",
    `Order number: ${num}`,
    `Order id: ${order.id}`,
    `Item: ${order.product_name}`,
    `Supplier SKU: ${order.source_sku}`,
    `Quantity: ${order.quantity}`,
    `Amount paid: ${paid}`,
    `Buyer email: ${order.buyer_email ?? "(none)"}`,
    `Stripe session: ${session}`,
    "",
    "Ship to:",
    ...shipToOrNone,
    "",
    `Record the supplier reference and tracking here: ${opts.adminOrdersUrl}`,
  ]);

  const html = htmlLayout(
    banner,
    [
      p(`Order <strong>${escapeHtml(num)}</strong> is paid and needs to be placed with ${escapeHtml(provider)}.`),
      table([
        ["Order number", escapeHtml(num)],
        ["Order id", escapeHtml(order.id)],
        ["Item", escapeHtml(order.product_name)],
        ["Supplier SKU", escapeHtml(order.source_sku)],
        ["Quantity", escapeHtml(order.quantity)],
        ["Amount paid", escapeHtml(paid)],
        ["Buyer email", escapeHtml(order.buyer_email ?? "(none)")],
        ["Stripe session", escapeHtml(session)],
        ["Ship to", linesHtml(shipToOrNone)],
      ]),
      p(`Record the supplier reference and tracking in ${link(opts.adminOrdersUrl, "the orders admin")}.`),
    ].join(""),
  );

  return { subject, html, text };
}

export function buildBuyerConfirmationEmail(
  order: DropshipNotificationOrder,
  opts: { siteOrigin: string; supportEmail: string },
): BuiltEmail {
  const num = orderNumber(order);
  const banner = isTestOrder(order) ? BUYER_TEST_BANNER : null;
  const paid = formatMoney(order.amount_cents, order.currency);
  const shipTo = shipToLines(order, false);
  const name = firstName(order);
  const greeting = name ? `Hi ${name},` : "Hi,";
  const receiptUrl = order.stripe_session_id
    ? `${trimOrigin(opts.siteOrigin)}/shop/checkout/success?session_id=${encodeURIComponent(order.stripe_session_id)}`
    : null;
  const shipsLine =
    "Your order ships directly from our supplier's warehouse. We'll email you tracking as soon as it's on its way.";

  const subject = subjectFor(order, `Your GearSwipe order ${num}`);

  const text = textBlock(banner, [
    greeting,
    "",
    "Thanks for your order. Here's your receipt.",
    "",
    `Order number: ${num}`,
    `Item: ${order.product_name}`,
    `Quantity: ${order.quantity}`,
    `Amount paid: ${paid}`,
    ...(shipTo.length ? ["", "Shipping to:", ...shipTo] : []),
    "",
    shipsLine,
    ...(receiptUrl ? ["", `View your order: ${receiptUrl}`] : []),
    "",
    supportLineText(opts.supportEmail),
    "",
    "GearSwipe",
  ]);

  const rows: Array<[string, string]> = [
    ["Order number", escapeHtml(num)],
    ["Item", escapeHtml(order.product_name)],
    ["Quantity", escapeHtml(order.quantity)],
    ["Amount paid", escapeHtml(paid)],
  ];
  if (shipTo.length) rows.push(["Shipping to", linesHtml(shipTo)]);

  const html = htmlLayout(
    banner,
    [
      p(escapeHtml(greeting)),
      p("Thanks for your order. Here's your receipt."),
      table(rows),
      p(escapeHtml(shipsLine)),
      receiptUrl ? p(link(receiptUrl, "View your order")) : "",
      supportLineHtml(opts.supportEmail),
      p("GearSwipe"),
    ].join(""),
  );

  return { subject, html, text };
}

export function buildShippedEmail(
  order: DropshipNotificationOrder,
  opts: { siteOrigin: string; supportEmail: string },
): BuiltEmail {
  const num = orderNumber(order);
  const banner = isTestOrder(order) ? BUYER_TEST_BANNER : null;
  const name = firstName(order);
  const greeting = name ? `Hi ${name},` : "Hi,";
  const carrierName = carrierDisplayName(order.tracking_carrier);
  const trackingNumber = (order.tracking_ref ?? "").trim() || null;
  const trackingUrl =
    trackingNumber && order.tracking_carrier
      ? trackingUrlFor(normalizeCarrier(order.tracking_carrier), trackingNumber)
      : null;
  const shipTo = shipToLines(order, false);

  const subject = subjectFor(order, `Your GearSwipe order ${num} has shipped`);

  const intro = `Good news: your ${order.product_name} is on its way.`;

  const text = textBlock(banner, [
    greeting,
    "",
    intro,
    "",
    `Order number: ${num}`,
    ...(carrierName ? [`Carrier: ${carrierName}`] : []),
    ...(trackingNumber ? [`Tracking number: ${trackingNumber}`] : []),
    ...(trackingUrl ? [`Track your package: ${trackingUrl}`] : []),
    ...(shipTo.length ? ["", "Shipping to:", ...shipTo] : []),
    "",
    supportLineText(opts.supportEmail),
    "",
    "GearSwipe",
  ]);

  const rows: Array<[string, string]> = [["Order number", escapeHtml(num)]];
  if (carrierName) rows.push(["Carrier", escapeHtml(carrierName)]);
  if (trackingNumber) rows.push(["Tracking number", escapeHtml(trackingNumber)]);
  if (shipTo.length) rows.push(["Shipping to", linesHtml(shipTo)]);

  const html = htmlLayout(
    banner,
    [
      p(escapeHtml(greeting)),
      p(escapeHtml(intro)),
      table(rows),
      trackingUrl ? p(link(trackingUrl, "Track your package")) : "",
      supportLineHtml(opts.supportEmail),
      p("GearSwipe"),
    ].join(""),
  );

  return { subject, html, text };
}

export function buildCancelledEmail(
  order: DropshipNotificationOrder,
  opts: { refunded: boolean; siteOrigin: string; supportEmail: string },
): BuiltEmail {
  const num = orderNumber(order);
  const banner = isTestOrder(order) ? BUYER_TEST_BANNER : null;
  const name = firstName(order);
  const greeting = name ? `Hi ${name},` : "Hi,";
  const paid = formatMoney(order.amount_cents, order.currency);

  const subject = subjectFor(order, `Your GearSwipe order ${num} has been cancelled`);

  const intro = `We're sorry: your order ${num} for ${order.product_name} has been cancelled.`;
  const moneyLines = opts.refunded
    ? [
        `We've refunded ${paid} to your original payment method.`,
        "Banks can take 5–10 business days to show it on your statement.",
      ]
    : [];

  const text = textBlock(banner, [
    greeting,
    "",
    intro,
    ...(moneyLines.length ? ["", ...moneyLines] : []),
    "",
    supportLineText(opts.supportEmail),
    "",
    "GearSwipe",
  ]);

  const html = htmlLayout(
    banner,
    [
      p(escapeHtml(greeting)),
      p(escapeHtml(intro)),
      moneyLines.length ? p(moneyLines.map((l) => escapeHtml(l)).join(" ")) : "",
      supportLineHtml(opts.supportEmail),
      p("GearSwipe"),
    ].join(""),
  );

  return { subject, html, text };
}

// ---------------------------------------------------------------------------
// Exactly-once senders
// ---------------------------------------------------------------------------

type NotifyColumn =
  | "operator_notified_at"
  | "buyer_confirmed_at"
  | "buyer_shipped_notified_at"
  | "buyer_cancelled_notified_at";

const CLAIM_SQL: Record<NotifyColumn, string> = {
  operator_notified_at:
    "UPDATE gearswipe_dropship_orders SET operator_notified_at = ? WHERE id = ? AND operator_notified_at IS NULL",
  buyer_confirmed_at:
    "UPDATE gearswipe_dropship_orders SET buyer_confirmed_at = ? WHERE id = ? AND buyer_confirmed_at IS NULL",
  buyer_shipped_notified_at:
    "UPDATE gearswipe_dropship_orders SET buyer_shipped_notified_at = ? WHERE id = ? AND buyer_shipped_notified_at IS NULL",
  buyer_cancelled_notified_at:
    "UPDATE gearswipe_dropship_orders SET buyer_cancelled_notified_at = ? WHERE id = ? AND buyer_cancelled_notified_at IS NULL",
};

const RELEASE_SQL: Record<NotifyColumn, string> = {
  operator_notified_at:
    "UPDATE gearswipe_dropship_orders SET operator_notified_at = NULL WHERE id = ? AND operator_notified_at = ?",
  buyer_confirmed_at:
    "UPDATE gearswipe_dropship_orders SET buyer_confirmed_at = NULL WHERE id = ? AND buyer_confirmed_at = ?",
  buyer_shipped_notified_at:
    "UPDATE gearswipe_dropship_orders SET buyer_shipped_notified_at = NULL WHERE id = ? AND buyer_shipped_notified_at = ?",
  buyer_cancelled_notified_at:
    "UPDATE gearswipe_dropship_orders SET buyer_cancelled_notified_at = NULL WHERE id = ? AND buyer_cancelled_notified_at = ?",
};

async function sendOnce(
  db: D1Like,
  orderId: string,
  column: NotifyColumn,
  message: MailMessage,
  send: MailSender,
  now: number,
): Promise<NotificationResult> {
  const claim = await db.prepare(CLAIM_SQL[column]).bind(now, orderId).run();
  if (!claim.meta?.changes) return "already_sent";

  let ok = false;
  let detail = "";
  try {
    const result = await send(message);
    ok = Boolean(result?.success);
    if (!ok) detail = result?.reason ?? result?.error ?? "send rejected";
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
  }
  if (ok) return "sent";

  console.error(`Dropship ${column} email for ${orderId} failed: ${detail}`);
  try {
    await db.prepare(RELEASE_SQL[column]).bind(orderId, now).run();
  } catch (error) {
    console.error(
      `Dropship ${column} claim for ${orderId} could not be released: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return "failed";
}

function buyerAddress(order: DropshipNotificationOrder): string | null {
  const email = (order.buyer_email ?? "").trim();
  return email ? email : null;
}

export async function sendOperatorOrderNotice(
  db: D1Like,
  order: DropshipNotificationOrder,
  send: MailSender,
  opts: { adminOrdersUrl: string; now?: number },
): Promise<NotificationResult> {
  const route = resolveMailRoute("Gearswipe", "support");
  if (!route.to.length) return "no_recipient";
  const built = buildOperatorOrderEmail(order, opts);
  const message: MailMessage = {
    to: [...route.to],
    cc: [...route.cc],
    from: route.from,
    ...built,
  };
  return sendOnce(db, order.id, "operator_notified_at", message, send, opts.now ?? Date.now());
}

export async function sendBuyerConfirmation(
  db: D1Like,
  order: DropshipNotificationOrder,
  send: MailSender,
  opts: { siteOrigin: string; supportEmail: string; now?: number },
): Promise<NotificationResult> {
  const to = buyerAddress(order);
  if (!to) return "no_recipient";
  const message: MailMessage = {
    to,
    from: DROPSHIP_BUYER_FROM,
    replyTo: opts.supportEmail,
    ...buildBuyerConfirmationEmail(order, opts),
  };
  return sendOnce(db, order.id, "buyer_confirmed_at", message, send, opts.now ?? Date.now());
}

export async function sendBuyerShipped(
  db: D1Like,
  order: DropshipNotificationOrder,
  send: MailSender,
  opts: { siteOrigin: string; supportEmail: string; now?: number },
): Promise<NotificationResult> {
  const to = buyerAddress(order);
  if (!to) return "no_recipient";
  const message: MailMessage = {
    to,
    from: DROPSHIP_BUYER_FROM,
    replyTo: opts.supportEmail,
    ...buildShippedEmail(order, opts),
  };
  return sendOnce(db, order.id, "buyer_shipped_notified_at", message, send, opts.now ?? Date.now());
}

export async function sendBuyerCancelled(
  db: D1Like,
  order: DropshipNotificationOrder,
  send: MailSender,
  opts: { refunded: boolean; siteOrigin: string; supportEmail: string; now?: number },
): Promise<NotificationResult> {
  const to = buyerAddress(order);
  if (!to) return "no_recipient";
  const message: MailMessage = {
    to,
    from: DROPSHIP_BUYER_FROM,
    replyTo: opts.supportEmail,
    ...buildCancelledEmail(order, opts),
  };
  return sendOnce(db, order.id, "buyer_cancelled_notified_at", message, send, opts.now ?? Date.now());
}
