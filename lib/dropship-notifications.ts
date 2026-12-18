import type { DropshipOrderRow } from "./dropship-checkout.ts";
import type { D1Like } from "./license-pool.ts";
import { resolveMailRoute } from "./mail-routing.ts";

/**
 * Emails for dropship orders (migrations 0014-0015):
 * - the operator notice that a paid order needs placing with the supplier,
 * - the buyer's receipt, shipped notice, delay notice and cancellation notice,
 * - the owner's dispute (chargeback) alerts.
 *
 * Every send is exactly-once: the matching timestamp column is claimed with
 * a conditional UPDATE before the mail goes out, and released again if the
 * send fails. Nothing retries a failed send on its own: the webhook answers
 * Stripe 200 either way, so Stripe doesn't redeliver, and a replayed event
 * for an order that has moved on sends nothing. The operator's "resend"
 * action on /admin/orders clears the claim and sends again. Mail failures
 * never throw.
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
  tracking_carrier_label?: string | null;
  promised_ship_date?: string | null;
  delay_notified_at?: number | null;
  disputed_at?: number | null;
  dispute_status?: string | null;
  stripe_dispute_id?: string | null;
  dispute_opened_alerted_at?: number | null;
  dispute_closed_alerted_at?: number | null;
};

export type Carrier = "ups" | "usps" | "fedex" | "dhl" | "other";

export type NotificationResult = "sent" | "already_sent" | "failed" | "no_recipient";

export type BuiltEmail = { subject: string; html: string; text: string };

export const DROPSHIP_BUYER_FROM = "no-reply@gearswipe.com";

const TEST_SUBJECT_PREFIX = "[TEST] ";
const BUYER_TEST_BANNER = "This is a test order. No money was charged.";
const OPERATOR_TEST_BANNER =
  "Test order: placed with a Stripe test card. Do not order from the supplier.";
const DISPUTE_TEST_BANNER = "Test order: this dispute came from Stripe test mode. No money moved.";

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

/**
 * The carrier name to show a person. Known carriers get their proper name;
 * for "other" it's the name the operator typed (tracking_carrier_label,
 * e.g. "OnTrac"), or null when none was recorded, so nobody reads "other".
 */
export function carrierLabelFor(order: {
  tracking_carrier?: string | null;
  tracking_carrier_label?: string | null;
}): string | null {
  const raw = (order.tracking_carrier ?? "").trim();
  const label = (order.tracking_carrier_label ?? "").trim();
  if (!raw && !label) return null;
  const carrier = normalizeCarrier(raw || label);
  if (carrier !== "other") return CARRIER_NAMES[carrier];
  if (label) return label;
  return raw && raw.toLowerCase() !== "other" ? raw : null;
}

/**
 * FCC consumer signal booster advisory, 47 CFR 20.21(f)(1)(iv)(A)(1).
 * Consumer boosters must carry this text; it goes in the buyer's receipt.
 */
export const FCC_SIGNAL_BOOSTER_ADVISORY =
  "This is a CONSUMER device. BEFORE USE, you MUST REGISTER THIS DEVICE with your wireless provider and have your provider's consent. Most wireless providers consent to the use of signal boosters. Some providers may not consent to the use of this device on their network. If you are unsure, contact your provider. You MUST operate this device with approved antennas and cables as specified by the manufacturer. Antennas MUST be installed at least 20 cm (8 inches) from any person. You MUST cease operating this device immediately if requested by the FCC or a licensed wireless service provider. WARNING. E911 location information may not be provided or may be inaccurate for calls served by using this device.";

export function isSignalBooster(productName: string | null | undefined): boolean {
  return /signal[\s-]*booster/i.test(String(productName ?? ""));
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
const NOTICE_STYLE =
  "margin:0 0 16px;padding:10px 12px;border:1px solid #c8c8c0;border-radius:4px;font-size:13px;line-height:1.45;";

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

/** What the buyer actually paid: price plus any sales tax. */
export function paidCents(order: { amount_cents: number; total_cents?: number | null }): number {
  return typeof order.total_cents === "number" ? order.total_cents : order.amount_cents;
}

/** "$21.75" when Stripe Tax added sales tax to the order, otherwise null. */
function taxLine(order: { tax_cents?: number | null; currency: string }): string | null {
  return typeof order.tax_cents === "number" && order.tax_cents > 0
    ? formatMoney(order.tax_cents, order.currency)
    : null;
}


/**
 * Totals for an order paid in one Stripe Checkout: every line's price, tax
 * and amount paid summed. A single-item order is its own one line.
 */
export function orderTotals(lines: Array<{ amount_cents: number; tax_cents?: number | null; total_cents?: number | null }>): {
  amount_cents: number;
  tax_cents: number | null;
  total_cents: number;
} {
  const amount = lines.reduce((sum, line) => sum + line.amount_cents, 0);
  const taxed = lines.some((line) => typeof line.tax_cents === "number");
  const tax = lines.reduce((sum, line) => sum + (typeof line.tax_cents === "number" ? line.tax_cents : 0), 0);
  return {
    amount_cents: amount,
    tax_cents: taxed ? tax : null,
    total_cents: lines.reduce((sum, line) => sum + paidCents(line), 0),
  };
}

/** The lines to list: the given lines of a cart order, or the order alone. */
function orderLines(
  order: DropshipNotificationOrder,
  lines: DropshipNotificationOrder[] | undefined,
): DropshipNotificationOrder[] {
  return lines && lines.length > 1 ? lines : [order];
}

function itemListText(lines: DropshipNotificationOrder[], withSku: boolean): string[] {
  return lines.map(
    (line) =>
      `- ${line.product_name}${withSku ? ` (supplier SKU ${line.source_sku})` : ""}: ${formatMoney(line.amount_cents, line.currency)}`,
  );
}

function itemListHtml(lines: DropshipNotificationOrder[], withSku: boolean): string {
  return lines
    .map(
      (line) =>
        `${escapeHtml(line.product_name)}${withSku ? ` (supplier SKU ${escapeHtml(line.source_sku)})` : ""}: ${escapeHtml(formatMoney(line.amount_cents, line.currency))}`,
    )
    .join("<br>");
}

export function buildOperatorOrderEmail(
  order: DropshipNotificationOrder,
  opts: { adminOrdersUrl: string; paymentWarning?: string | null; lines?: DropshipNotificationOrder[] },
): BuiltEmail {
  const lines = orderLines(order, opts.lines);
  if (lines.length > 1) return buildOperatorCartOrderEmail(order, lines, opts);
  const warning = opts.paymentWarning?.trim() || null;
  const num = orderNumber(order);
  const banner = isTestOrder(order) ? OPERATOR_TEST_BANNER : null;
  const provider = order.source_provider;
  const paid = formatMoney(paidCents(order), order.currency);
  const shipTo = shipToLines(order, true);
  const shipToOrNone = shipTo.length ? shipTo : ["(no shipping address recorded)"];
  const session = order.stripe_session_id ?? "unknown";

  const subject = subjectFor(order, `Paid order ${num}: place with ${provider}`);

  const text = textBlock(banner, [
    ...(warning ? [`CHECK BEFORE PLACING: ${warning}`, ""] : []),
    `Order ${num} is paid and needs to be placed with ${provider}.`,
    "",
    `Order number: ${num}`,
    `Order id: ${order.id}`,
    `Item: ${order.product_name}`,
    `Supplier SKU: ${order.source_sku}`,
    `Quantity: ${order.quantity}`,
    `Amount paid: ${paid}`,
    ...(taxLine(order) ? [`Sales tax collected (included above): ${taxLine(order)}`] : []),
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
      ...(warning ? [p(`<strong>Check before placing:</strong> ${escapeHtml(warning)}`)] : []),
      p(`Order <strong>${escapeHtml(num)}</strong> is paid and needs to be placed with ${escapeHtml(provider)}.`),
      table([
        ["Order number", escapeHtml(num)],
        ["Order id", escapeHtml(order.id)],
        ["Item", escapeHtml(order.product_name)],
        ["Supplier SKU", escapeHtml(order.source_sku)],
        ["Quantity", escapeHtml(order.quantity)],
        ["Amount paid", escapeHtml(paid)],
        ...(taxLine(order)
          ? ([["Sales tax collected (included above)", escapeHtml(taxLine(order) ?? "")]] as Array<[string, string]>)
          : []),
        ["Buyer email", escapeHtml(order.buyer_email ?? "(none)")],
        ["Stripe session", escapeHtml(session)],
        ["Ship to", linesHtml(shipToOrNone)],
      ]),
      p(`Record the supplier reference and tracking in ${link(opts.adminOrdersUrl, "the orders admin")}.`),
    ].join(""),
  );

  return { subject, html, text };
}

function buildOperatorCartOrderEmail(
  order: DropshipNotificationOrder,
  lines: DropshipNotificationOrder[],
  opts: { adminOrdersUrl: string; paymentWarning?: string | null },
): BuiltEmail {
  const warning = opts.paymentWarning?.trim() || null;
  const num = orderNumber(order);
  const banner = isTestOrder(order) ? OPERATOR_TEST_BANNER : null;
  const providers = [...new Set(lines.map((line) => line.source_provider))].join(", ");
  const totals = orderTotals(lines);
  const paid = formatMoney(totals.total_cents, order.currency);
  const tax = totals.tax_cents && totals.tax_cents > 0 ? formatMoney(totals.tax_cents, order.currency) : null;
  const shipTo = shipToLines(order, true);
  const shipToOrNone = shipTo.length ? shipTo : ["(no shipping address recorded)"];
  const session = order.stripe_session_id ?? "unknown";

  const subject = subjectFor(order, `Paid order ${num} (${lines.length} items): place with ${providers}`);

  const text = textBlock(banner, [
    ...(warning ? [`CHECK BEFORE PLACING: ${warning}`, ""] : []),
    `Order ${num} is paid and needs to be placed with ${providers}. It has ${lines.length} items, all shipping to one address.`,
    "",
    `Order number: ${num}`,
    "Items (one unit each):",
    ...itemListText(lines, true),
    `Amount paid: ${paid}`,
    ...(tax ? [`Sales tax collected (included above): ${tax}`] : []),
    `Buyer email: ${order.buyer_email ?? "(none)"}`,
    `Stripe session: ${session}`,
    "",
    "Ship to:",
    ...shipToOrNone,
    "",
    `Each item is its own line on the orders admin, so you can record its supplier reference and tracking: ${opts.adminOrdersUrl}`,
  ]);

  const html = htmlLayout(
    banner,
    [
      ...(warning ? [p(`<strong>Check before placing:</strong> ${escapeHtml(warning)}`)] : []),
      p(
        `Order <strong>${escapeHtml(num)}</strong> is paid and needs to be placed with ${escapeHtml(providers)}. It has ${lines.length} items, all shipping to one address.`,
      ),
      table([
        ["Order number", escapeHtml(num)],
        ["Items (one unit each)", itemListHtml(lines, true)],
        ["Amount paid", escapeHtml(paid)],
        ...(tax ? ([["Sales tax collected (included above)", escapeHtml(tax)]] as Array<[string, string]>) : []),
        ["Buyer email", escapeHtml(order.buyer_email ?? "(none)")],
        ["Stripe session", escapeHtml(session)],
        ["Ship to", linesHtml(shipToOrNone)],
      ]),
      p(
        `Each item is its own line in ${link(opts.adminOrdersUrl, "the orders admin")}, so you can record its supplier reference and tracking.`,
      ),
    ].join(""),
  );

  return { subject, html, text };
}

export function buildBuyerConfirmationEmail(
  order: DropshipNotificationOrder,
  opts: { siteOrigin: string; supportEmail: string; lines?: DropshipNotificationOrder[] },
): BuiltEmail {
  const lines = orderLines(order, opts.lines);
  if (lines.length > 1) return buildBuyerCartConfirmationEmail(order, lines, opts);
  const num = orderNumber(order);
  const banner = isTestOrder(order) ? BUYER_TEST_BANNER : null;
  const paid = formatMoney(paidCents(order), order.currency);
  const shipTo = shipToLines(order, false);
  const name = firstName(order);
  const greeting = name ? `Hi ${name},` : "Hi,";
  const receiptUrl = order.stripe_session_id
    ? `${trimOrigin(opts.siteOrigin)}/shop/checkout/success?session_id=${encodeURIComponent(order.stripe_session_id)}`
    : null;
  const shipsLine =
    "Your order ships directly from our supplier's warehouse. We'll email you tracking as soon as it's on its way.";

  const booster = isSignalBooster(order.product_name);
  const tax = taxLine(order);

  const subject = subjectFor(order, `Your GearSwipe order ${num}`);

  const text = textBlock(banner, [
    greeting,
    "",
    "Thanks for your order. Here's your receipt.",
    "",
    `Order number: ${num}`,
    `Item: ${order.product_name}`,
    `Quantity: ${order.quantity}`,
    ...(tax ? [`Item price: ${formatMoney(order.amount_cents, order.currency)}`, `Sales tax: ${tax}`] : []),
    `Amount paid: ${paid}`,
    ...(shipTo.length ? ["", "Shipping to:", ...shipTo] : []),
    "",
    shipsLine,
    ...(booster ? ["", "FCC notice for signal boosters:", FCC_SIGNAL_BOOSTER_ADVISORY] : []),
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
    ...(tax
      ? ([
          ["Item price", escapeHtml(formatMoney(order.amount_cents, order.currency))],
          ["Sales tax", escapeHtml(tax)],
        ] as Array<[string, string]>)
      : []),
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
      booster
        ? `<div style="${NOTICE_STYLE}"><p style="margin:0 0 6px;font-weight:bold;">FCC notice for signal boosters</p><p style="margin:0;">${escapeHtml(FCC_SIGNAL_BOOSTER_ADVISORY)}</p></div>`
        : "",
      receiptUrl ? p(link(receiptUrl, "View your order")) : "",
      supportLineHtml(opts.supportEmail),
      p("GearSwipe"),
    ].join(""),
  );

  return { subject, html, text };
}

function buildBuyerCartConfirmationEmail(
  order: DropshipNotificationOrder,
  lines: DropshipNotificationOrder[],
  opts: { siteOrigin: string; supportEmail: string },
): BuiltEmail {
  const num = orderNumber(order);
  const banner = isTestOrder(order) ? BUYER_TEST_BANNER : null;
  const totals = orderTotals(lines);
  const paid = formatMoney(totals.total_cents, order.currency);
  const tax = totals.tax_cents && totals.tax_cents > 0 ? formatMoney(totals.tax_cents, order.currency) : null;
  const shipTo = shipToLines(order, false);
  const name = firstName(order);
  const greeting = name ? `Hi ${name},` : "Hi,";
  const receiptUrl = order.stripe_session_id
    ? `${trimOrigin(opts.siteOrigin)}/shop/checkout/success?session_id=${encodeURIComponent(order.stripe_session_id)}`
    : null;
  const shipsLine =
    "Your items ship directly from our supplier's warehouse. We'll email you tracking as each one is on its way.";
  const booster = lines.some((line) => isSignalBooster(line.product_name));

  const subject = subjectFor(order, `Your GearSwipe order ${num}`);

  const text = textBlock(banner, [
    greeting,
    "",
    "Thanks for your order. Here's your receipt.",
    "",
    `Order number: ${num}`,
    "Items:",
    ...itemListText(lines, false),
    ...(tax ? [`Items total: ${formatMoney(totals.amount_cents, order.currency)}`, `Sales tax: ${tax}`] : []),
    `Amount paid: ${paid}`,
    ...(shipTo.length ? ["", "Shipping to:", ...shipTo] : []),
    "",
    shipsLine,
    ...(booster ? ["", "FCC notice for signal boosters:", FCC_SIGNAL_BOOSTER_ADVISORY] : []),
    ...(receiptUrl ? ["", `View your order: ${receiptUrl}`] : []),
    "",
    supportLineText(opts.supportEmail),
    "",
    "GearSwipe",
  ]);

  const rows: Array<[string, string]> = [
    ["Order number", escapeHtml(num)],
    ["Items", itemListHtml(lines, false)],
    ...(tax
      ? ([
          ["Items total", escapeHtml(formatMoney(totals.amount_cents, order.currency))],
          ["Sales tax", escapeHtml(tax)],
        ] as Array<[string, string]>)
      : []),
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
      booster
        ? `<div style="${NOTICE_STYLE}"><p style="margin:0 0 6px;font-weight:bold;">FCC notice for signal boosters</p><p style="margin:0;">${escapeHtml(FCC_SIGNAL_BOOSTER_ADVISORY)}</p></div>`
        : "",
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
  const carrierName = carrierLabelFor(order);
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
  opts: {
    refunded: boolean;
    siteOrigin: string;
    supportEmail: string;
    /** Lines cancelled together from one cart order; one email covers them all. */
    lines?: DropshipNotificationOrder[];
  },
): BuiltEmail {
  const lines = orderLines(order, opts.lines);
  const num = orderNumber(order);
  const banner = isTestOrder(order) ? BUYER_TEST_BANNER : null;
  const name = firstName(order);
  const greeting = name ? `Hi ${name},` : "Hi,";
  const paid = formatMoney(orderTotals(lines).total_cents, order.currency);

  const subject = subjectFor(order, `Your GearSwipe order ${num} has been cancelled`);

  const itemNames = lines.map((line) => line.product_name);
  const items =
    itemNames.length === 1
      ? itemNames[0]
      : `${itemNames.slice(0, -1).join(", ")} and ${itemNames[itemNames.length - 1]}`;
  const intro =
    lines.length > 1 || !order.checkout_id
      ? `We're sorry: your order ${num} for ${items} has been cancelled.`
      : `We're sorry: ${items} from your order ${num} has been cancelled.`;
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

/** "2027-01-05" -> "Tuesday, January 5, 2027". Falls back to the raw text. */
export function formatShipDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate ?? "").trim());
  if (!match) return String(isoDate ?? "");
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/**
 * FTC Mail Order Rule (16 CFR 435.2(b)) delay notice: the new expected
 * ship date and the buyer's right to cancel for a full, prompt refund.
 * Replies go to the support address (replyTo on the message).
 */
export function buildDelayEmail(
  order: DropshipNotificationOrder,
  opts: { siteOrigin: string; supportEmail: string },
): BuiltEmail {
  const num = orderNumber(order);
  const banner = isTestOrder(order) ? BUYER_TEST_BANNER : null;
  const name = firstName(order);
  const greeting = name ? `Hi ${name},` : "Hi,";
  const paid = formatMoney(paidCents(order), order.currency);
  const newDate = formatShipDate(order.promised_ship_date ?? "");

  const subject = subjectFor(order, `Your GearSwipe order ${num} is delayed`);

  const intro = `We're sorry: your order ${num} for ${order.product_name} is delayed and hasn't shipped yet.`;
  const dateLine = `We now expect it to ship by ${newDate}.`;
  const consentLine = "If that works for you, you don't need to do anything. We'll email you tracking as soon as it ships.";
  const cancelLine = `If you'd rather not wait, reply to this email and ask us to cancel. We'll cancel the order and refund the full ${paid} to your original payment method.`;

  const text = textBlock(banner, [
    greeting,
    "",
    intro,
    "",
    `Order number: ${num}`,
    `Item: ${order.product_name}`,
    `New expected ship date: ${newDate}`,
    "",
    dateLine,
    consentLine,
    "",
    cancelLine,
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
      table([
        ["Order number", escapeHtml(num)],
        ["Item", escapeHtml(order.product_name)],
        ["New expected ship date", escapeHtml(newDate)],
      ]),
      p(`${escapeHtml(dateLine)} ${escapeHtml(consentLine)}`),
      p(`<strong>${escapeHtml(cancelLine)}</strong>`),
      supportLineHtml(opts.supportEmail),
      p("GearSwipe"),
    ].join(""),
  );

  return { subject, html, text };
}

/** The parts of a Stripe dispute the owner alert needs. */
export type DisputeAlertInfo = {
  id: string;
  amount: number;
  currency: string;
  reason: string | null;
  status: string | null;
  /** evidence_details.due_by, Unix seconds. */
  dueBy: number | null;
};

function humanize(value: string | null | undefined): string {
  const text = String(value ?? "").trim();
  return text ? text.replace(/_/g, " ") : "not given";
}

/** Unix seconds -> "Dec 30, 2026, 7:59 PM EST" (owner is on US Eastern time). */
export function formatDueBy(dueBySeconds: number | null | undefined): string | null {
  if (!dueBySeconds || !Number.isFinite(dueBySeconds)) return null;
  return new Date(dueBySeconds * 1000).toLocaleString("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

function stripeDisputeUrl(order: { livemode?: number | null }, disputeId: string): string {
  const mode = isTestOrder(order) ? "test/" : "";
  return `https://dashboard.stripe.com/${mode}disputes/${encodeURIComponent(disputeId)}`;
}

export function buildDisputeOpenedEmail(
  order: DropshipNotificationOrder,
  dispute: DisputeAlertInfo,
): BuiltEmail {
  const num = orderNumber(order);
  const banner = isTestOrder(order) ? DISPUTE_TEST_BANNER : null;
  const amount = formatMoney(dispute.amount, dispute.currency || order.currency);
  const reason = humanize(dispute.reason);
  const due = formatDueBy(dispute.dueBy) ?? "see Stripe";
  const carrier = carrierLabelFor(order);
  const tracking = (order.tracking_ref ?? "").trim();
  const trackingOnFile = tracking ? `${carrier ? `${carrier} ` : ""}${tracking}` : "not recorded yet";
  const supplierRef = (order.supplier_order_ref ?? "").trim() || "not recorded yet";
  const url = stripeDisputeUrl(order, dispute.id);

  const subject = subjectFor(order, `Dispute opened on order ${num}: respond by ${due}`);

  const supplier = order.source_provider.trim().toLowerCase() === "petra" ? "Petra" : order.source_provider;
  const gather = [
    `Tracking number and carrier (on file: ${trackingOnFile}).`,
    `Proof of delivery from ${supplier} for that tracking number: delivery confirmation, delivery date and the address it was delivered to.`,
    `The ${supplier} order reference (on file: ${supplierRef}).`,
    "The receipt and shipped emails sent to the buyer, and any messages with them.",
    "That the delivery address matches the shipping address the buyer entered at checkout.",
  ];

  const text = textBlock(banner, [
    `The buyer disputed the payment for order ${num}. Submit evidence in Stripe before ${due}, or the dispute is lost by default.`,
    "",
    `Order number: ${num}`,
    `Order id: ${order.id}`,
    `Item: ${order.product_name}`,
    `Order status: ${order.status.replace(/_/g, " ")}`,
    `Amount disputed: ${amount}`,
    `Reason: ${reason}`,
    `Evidence due by: ${due}`,
    `Stripe dispute: ${dispute.id}`,
    "",
    "What to gather:",
    ...gather.map((line) => `- ${line}`),
    "",
    `Respond in Stripe: ${url}`,
  ]);

  const html = htmlLayout(
    banner,
    [
      p(
        `The buyer disputed the payment for order <strong>${escapeHtml(num)}</strong>. Submit evidence in Stripe before <strong>${escapeHtml(due)}</strong>, or the dispute is lost by default.`,
      ),
      table([
        ["Order number", escapeHtml(num)],
        ["Order id", escapeHtml(order.id)],
        ["Item", escapeHtml(order.product_name)],
        ["Order status", escapeHtml(order.status.replace(/_/g, " "))],
        ["Amount disputed", escapeHtml(amount)],
        ["Reason", escapeHtml(reason)],
        ["Evidence due by", escapeHtml(due)],
        ["Stripe dispute", escapeHtml(dispute.id)],
      ]),
      p("<strong>What to gather</strong>"),
      `<ul style="margin:0 0 12px;padding-left:20px;">${gather.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`,
      p(link(url, "Respond in Stripe")),
    ].join(""),
  );

  return { subject, html, text };
}

export function buildDisputeClosedEmail(
  order: DropshipNotificationOrder,
  dispute: DisputeAlertInfo,
): BuiltEmail {
  const num = orderNumber(order);
  const banner = isTestOrder(order) ? DISPUTE_TEST_BANNER : null;
  const amount = formatMoney(dispute.amount, dispute.currency || order.currency);
  const status = (dispute.status ?? "").trim();
  const outcome =
    status === "won"
      ? `You won the dispute: the ${amount} is returned to your Stripe balance.`
      : status === "lost"
        ? `You lost the dispute: the buyer keeps the ${amount}.`
        : status === "warning_closed"
          ? "The inquiry closed without becoming a chargeback. No money moved."
          : `The dispute closed with status: ${humanize(status)}.`;
  const url = stripeDisputeUrl(order, dispute.id);

  const subject = subjectFor(order, `Dispute closed on order ${num}: ${humanize(status)}`);

  const text = textBlock(banner, [
    outcome,
    "",
    `Order number: ${num}`,
    `Order id: ${order.id}`,
    `Item: ${order.product_name}`,
    `Amount disputed: ${amount}`,
    `Reason: ${humanize(dispute.reason)}`,
    `Stripe dispute: ${dispute.id}`,
    "",
    `Details in Stripe: ${url}`,
  ]);

  const html = htmlLayout(
    banner,
    [
      p(escapeHtml(outcome)),
      table([
        ["Order number", escapeHtml(num)],
        ["Order id", escapeHtml(order.id)],
        ["Item", escapeHtml(order.product_name)],
        ["Amount disputed", escapeHtml(amount)],
        ["Reason", escapeHtml(humanize(dispute.reason))],
        ["Stripe dispute", escapeHtml(dispute.id)],
      ]),
      p(link(url, "Details in Stripe")),
    ].join(""),
  );

  return { subject, html, text };
}

// ---------------------------------------------------------------------------
// Exactly-once senders
// ---------------------------------------------------------------------------

export type NotifyColumn =
  | "operator_notified_at"
  | "buyer_confirmed_at"
  | "buyer_shipped_notified_at"
  | "buyer_cancelled_notified_at"
  | "delay_notified_at"
  | "dispute_opened_alerted_at"
  | "dispute_closed_alerted_at";

const NOTIFY_COLUMNS: readonly NotifyColumn[] = [
  "operator_notified_at",
  "buyer_confirmed_at",
  "buyer_shipped_notified_at",
  "buyer_cancelled_notified_at",
  "delay_notified_at",
  "dispute_opened_alerted_at",
  "dispute_closed_alerted_at",
];

// Built from a fixed list of column names; nothing from a request reaches the SQL text.
const CLAIM_SQL = Object.fromEntries(
  NOTIFY_COLUMNS.map((c) => [
    c,
    `UPDATE gearswipe_dropship_orders SET ${c} = ? WHERE id = ? AND ${c} IS NULL`,
  ]),
) as Record<NotifyColumn, string>;

const RELEASE_SQL = Object.fromEntries(
  NOTIFY_COLUMNS.map((c) => [
    c,
    `UPDATE gearswipe_dropship_orders SET ${c} = NULL WHERE id = ? AND ${c} = ?`,
  ]),
) as Record<NotifyColumn, string>;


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
  opts: {
    adminOrdersUrl: string;
    paymentWarning?: string | null;
    /** Every line of a cart order, lead first; the email lists them all. */
    lines?: DropshipNotificationOrder[];
    now?: number;
  },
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
  opts: {
    siteOrigin: string;
    supportEmail: string;
    /** Every line of a cart order, lead first; the receipt lists them all. */
    lines?: DropshipNotificationOrder[];
    now?: number;
  },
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
  opts: {
    refunded: boolean;
    siteOrigin: string;
    supportEmail: string;
    lines?: DropshipNotificationOrder[];
    now?: number;
  },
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

/**
 * FTC delay notice for the order's current promised_ship_date. Once per
 * date: recordDelay clears delay_notified_at when the date changes.
 */
export async function sendBuyerDelayNotice(
  db: D1Like,
  order: DropshipNotificationOrder,
  send: MailSender,
  opts: { siteOrigin: string; supportEmail: string; now?: number },
): Promise<NotificationResult> {
  const to = buyerAddress(order);
  if (!to) return "no_recipient";
  if (!order.promised_ship_date) return "failed";
  const message: MailMessage = {
    to,
    from: DROPSHIP_BUYER_FROM,
    replyTo: opts.supportEmail,
    ...buildDelayEmail(order, opts),
  };
  return sendOnce(db, order.id, "delay_notified_at", message, send, opts.now ?? Date.now());
}

/** Owner alert for a dispute, once per event type (opened / closed) per dispute. */
export async function sendDisputeAlert(
  db: D1Like,
  order: DropshipNotificationOrder,
  dispute: DisputeAlertInfo,
  kind: "opened" | "closed",
  send: MailSender,
  opts: { now?: number } = {},
): Promise<NotificationResult> {
  const route = resolveMailRoute("Gearswipe", "support");
  if (!route.to.length) return "no_recipient";
  const built = kind === "opened" ? buildDisputeOpenedEmail(order, dispute) : buildDisputeClosedEmail(order, dispute);
  const message: MailMessage = {
    to: [...route.to],
    cc: [...route.cc],
    from: route.from,
    ...built,
  };
  const column: NotifyColumn = kind === "opened" ? "dispute_opened_alerted_at" : "dispute_closed_alerted_at";
  return sendOnce(db, order.id, column, message, send, opts.now ?? Date.now());
}
