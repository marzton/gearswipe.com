import type { DropshipOrderRow, DropshipOrderStatus } from "./dropship-checkout.ts";
import { normalizeCarrier } from "./dropship-notifications.ts";
import type { D1Like } from "./license-pool.ts";
import type { StripeClientLike } from "./stripe-checkout.ts";

/**
 * Operator order management for dropship orders (migrations 0013-0015).
 *
 * Every transition is one conditional UPDATE guarded by the statuses it
 * may start from, so two operators (or a retried request) can never move
 * an order twice or out of a state it shouldn't leave:
 *
 *   paid                  -> ordered_with_supplier  (markOrderedWithSupplier)
 *   paid | ordered_with_supplier -> shipped         (markShipped)
 *   shipped               -> shipped                (markShipped: tracking correction)
 *   paid | ordered_with_supplier -> cancelled       (cancelDropshipOrder, refund false)
 *   paid | ordered_with_supplier -> refunded        (cancelDropshipOrder, refund true)
 *
 * Steps that don't change status:
 *   paid | ordered_with_supplier: record a delay (recordDelay; FTC Mail
 *     Order Rule notice with the new ship date)
 *   resend an email (prepareResend: clears its claim when the status fits)
 *
 * Nothing here sends mail; the routes do that after a transition.
 */

export const DROPSHIP_ORDER_STATUSES: readonly DropshipOrderStatus[] = [
  "pending",
  "paid",
  "ordered_with_supplier",
  "shipped",
  "expired",
  "refunded",
  "cancelled",
];

export function isDropshipOrderStatus(value: unknown): value is DropshipOrderStatus {
  return typeof value === "string" && (DROPSHIP_ORDER_STATUSES as readonly string[]).includes(value);
}

/** The full row, including the 0013 operator columns and the 0014 follow-up columns. */
export type DropshipOrderAdminRow = DropshipOrderRow & {
  supplier_order_ref: string | null;
  tracking_ref: string | null;
  operator_note: string | null;
  livemode: number;
  tracking_carrier: string | null;
  ordered_at: number | null;
  shipped_at: number | null;
  cancelled_at: number | null;
  stripe_refund_id: string | null;
  refund_started_at: number | null;
  operator_notified_at: number | null;
  buyer_confirmed_at: number | null;
  buyer_shipped_notified_at: number | null;
  buyer_cancelled_notified_at: number | null;
  tracking_carrier_label: string | null;
  promised_ship_date: string | null;
  delay_notified_at: number | null;
  disputed_at: number | null;
  dispute_status: string | null;
  stripe_dispute_id: string | null;
  dispute_opened_alerted_at: number | null;
  dispute_closed_alerted_at: number | null;
};

export type DropshipAdminFailureCode = "not_found" | "invalid_transition" | "invalid_input" | "refund_pending" | "refund_unconfirmed";

export type DropshipAdminResult =
  | { ok: true; order: DropshipOrderAdminRow }
  | { ok: false; code: DropshipAdminFailureCode; message: string };

/** The write is idempotent; subsequent checks read the persisted refund. */
export type StripeRefundClient = StripeClientLike & {
  refunds: {
    create(
      params: { payment_intent: string; amount?: number; metadata?: Record<string, string> },
      options?: { idempotencyKey?: string },
    ): Promise<{ id: string; status?: string | null }>;
    retrieve(id: string): Promise<{ id: string; status?: string | null }>;
  };
};

export const DEFAULT_ORDER_LIST_LIMIT = 50;
export const MAX_ORDER_LIST_LIMIT = 200;
export const MAX_FIELD_LENGTH = 100;
export const MAX_REASON_LENGTH = 500;
export const TRACKING_NUMBER_PATTERN = /^[A-Za-z0-9 -]{4,40}$/;
const ORDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const SHIPPABLE_FROM = ["paid", "ordered_with_supplier", "shipped"] as const;
const CANCELLABLE_FROM = ["paid", "ordered_with_supplier"] as const;
const DELAYABLE_FROM = ["paid", "ordered_with_supplier"] as const;
export const MAX_DELAY_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

function fail(code: DropshipAdminFailureCode, message: string): DropshipAdminResult {
  return { ok: false, code, message };
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  // Control characters have no place in a reference or a note.
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

async function getOrder(db: D1Like, id: string): Promise<DropshipOrderAdminRow | null> {
  if (!ORDER_ID_PATTERN.test(id)) return null;
  return db
    .prepare("SELECT * FROM gearswipe_dropship_orders WHERE id = ?")
    .bind(id)
    .first<DropshipOrderAdminRow>();
}

export async function getDropshipOrderForAdmin(
  db: D1Like,
  id: string,
): Promise<DropshipOrderAdminRow | null> {
  return getOrder(db, id);
}

/** After a guarded UPDATE changed nothing: say whether the order is missing or in the wrong state. */
async function explainNoChange(db: D1Like, id: string): Promise<DropshipAdminResult> {
  const order = await getOrder(db, id);
  if (!order) return fail("not_found", "Order not found.");
  if ((order.refund_started_at != null || order.stripe_refund_id !== null) && order.status !== "refunded") {
    return fail("refund_unconfirmed", "Refund review is open. Check Stripe before taking any other order action.");
  }
  return fail("invalid_transition", `This order is ${order.status.replace(/_/g, " ")} and can't take that step.`);
}

async function afterChange(db: D1Like, id: string, changes: number): Promise<DropshipAdminResult> {
  if (changes === 0) return explainNoChange(db, id);
  const order = await getOrder(db, id);
  return order ? { ok: true, order } : fail("not_found", "Order not found.");
}

function placeholders(values: readonly string[]): string {
  return values.map(() => "?").join(", ");
}

export async function listDropshipOrders(
  db: D1Like,
  options: { status?: string; limit?: number } = {},
): Promise<DropshipOrderAdminRow[]> {
  const requested = Number.isFinite(options.limit) ? Math.floor(options.limit as number) : DEFAULT_ORDER_LIST_LIMIT;
  const limit = Math.min(Math.max(requested, 1), MAX_ORDER_LIST_LIMIT);
  if (options.status !== undefined && options.status !== "") {
    if (!isDropshipOrderStatus(options.status)) return [];
    const { results } = await db
      .prepare(
        "SELECT * FROM gearswipe_dropship_orders WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT ?",
      )
      .bind(options.status, limit)
      .all<DropshipOrderAdminRow>();
    return results;
  }
  const { results } = await db
    .prepare("SELECT * FROM gearswipe_dropship_orders ORDER BY created_at DESC, id DESC LIMIT ?")
    .bind(limit)
    .all<DropshipOrderAdminRow>();
  return results;
}

/** paid -> ordered_with_supplier, recording the supplier's order reference. */
export async function markOrderedWithSupplier(
  db: D1Like,
  id: string,
  input: { supplierOrderRef: string; now?: number },
): Promise<DropshipAdminResult> {
  const ref = cleanText(input.supplierOrderRef, MAX_FIELD_LENGTH);
  if (!ref) {
    return fail("invalid_input", `Enter the supplier order reference (up to ${MAX_FIELD_LENGTH} characters).`);
  }
  if (!ORDER_ID_PATTERN.test(id)) return fail("not_found", "Order not found.");
  const now = input.now ?? Date.now();
  const result = await db
    .prepare(
      `UPDATE gearswipe_dropship_orders
          SET status = 'ordered_with_supplier', supplier_order_ref = ?,
              ordered_at = ?, updated_at = ?
        WHERE id = ? AND status = 'paid' AND refund_started_at IS NULL AND stripe_refund_id IS NULL`,
    )
    .bind(ref, now, now, id)
    .run();
  return afterChange(db, id, result.meta?.changes ?? 0);
}

/**
 * paid | ordered_with_supplier -> shipped with carrier and tracking.
 * On an order that is already shipped this corrects the tracking and
 * keeps the original shipped_at.
 */
export async function markShipped(
  db: D1Like,
  id: string,
  input: { carrier: string; trackingNumber: string; carrierName?: string; now?: number },
): Promise<DropshipAdminResult> {
  const carrierText = cleanText(input.carrier, MAX_FIELD_LENGTH);
  if (!carrierText) return fail("invalid_input", "Choose a carrier.");
  let typedName: string | null = null;
  if (input.carrierName !== undefined && input.carrierName !== null && String(input.carrierName).trim() !== "") {
    typedName = cleanText(input.carrierName, MAX_FIELD_LENGTH);
    if (!typedName) return fail("invalid_input", `Carrier name must be up to ${MAX_FIELD_LENGTH} characters.`);
  }
  const tracking = typeof input.trackingNumber === "string" ? input.trackingNumber.trim() : "";
  if (!TRACKING_NUMBER_PATTERN.test(tracking)) {
    return fail(
      "invalid_input",
      "Tracking number must be 4 to 40 letters, digits, spaces or hyphens.",
    );
  }
  if (!ORDER_ID_PATTERN.test(id)) return fail("not_found", "Order not found.");
  const carrier = normalizeCarrier(carrierText);
  // For "other", keep the name the operator typed (e.g. "OnTrac") so the
  // buyer sees it; the normalized carrier still drives tracking links.
  const label =
    carrier === "other"
      ? typedName ?? (carrierText.toLowerCase() !== "other" ? carrierText : null)
      : null;
  const now = input.now ?? Date.now();
  const result = await db
    .prepare(
      `UPDATE gearswipe_dropship_orders
          SET buyer_shipped_notified_at = CASE
                WHEN status = 'shipped' AND (tracking_carrier IS NOT ? OR tracking_ref IS NOT ?
                                             OR tracking_carrier_label IS NOT ?)
                  THEN NULL
                ELSE buyer_shipped_notified_at END,
              status = 'shipped', tracking_carrier = ?, tracking_ref = ?, tracking_carrier_label = ?,
              shipped_at = COALESCE(shipped_at, ?), updated_at = ?
        WHERE id = ? AND status IN (${placeholders(SHIPPABLE_FROM)}) AND refund_started_at IS NULL AND stripe_refund_id IS NULL`,
    )
    .bind(carrier, tracking, label, carrier, tracking, label, now, now, id, ...SHIPPABLE_FROM)
    .run();
  return afterChange(db, id, result.meta?.changes ?? 0);
}

/** Today's date (YYYY-MM-DD) in US Eastern time, where the owner works. */
function easternToday(now: number): string {
  return new Date(now).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

function parseShipDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return value.trim();
}

/**
 * FTC Mail Order Rule delay: paid | ordered_with_supplier stay as they are
 * and get a new promised ship date. delay_notified_at (the buyer email's
 * claim) is cleared only when the date changes, so each new date is
 * announced once and re-posting the same date sends nothing new.
 */
export async function recordDelay(
  db: D1Like,
  id: string,
  input: { newShipDate: string; note?: string; now?: number },
): Promise<DropshipAdminResult> {
  const now = input.now ?? Date.now();
  const date = parseShipDate(input.newShipDate);
  if (!date) return fail("invalid_input", "Enter the new ship date as YYYY-MM-DD.");
  const today = easternToday(now);
  const latest = easternToday(now + MAX_DELAY_DAYS * DAY_MS);
  if (date < today) return fail("invalid_input", "The new ship date can't be in the past.");
  if (date > latest) return fail("invalid_input", `The new ship date must be within ${MAX_DELAY_DAYS} days.`);
  let note: string | null = null;
  if (input.note !== undefined && input.note !== null && String(input.note).trim() !== "") {
    note = cleanText(input.note, MAX_REASON_LENGTH);
    if (!note) return fail("invalid_input", `Note must be up to ${MAX_REASON_LENGTH} characters.`);
  }
  if (!ORDER_ID_PATTERN.test(id)) return fail("not_found", "Order not found.");

  const stamp = new Date(now).toISOString().slice(0, 16).replace("T", " ");
  const line = `[${stamp} UTC] Delayed to ${date}${note ? `: ${note}` : ""}`;
  const result = await db
    .prepare(
      `UPDATE gearswipe_dropship_orders
          SET delay_notified_at = CASE WHEN promised_ship_date IS ? THEN delay_notified_at ELSE NULL END,
              operator_note = CASE
                WHEN promised_ship_date IS ? AND ? IS NULL THEN operator_note
                WHEN operator_note IS NULL OR operator_note = '' THEN ?
                ELSE operator_note || char(10) || ? END,
              promised_ship_date = ?, updated_at = ?
        WHERE id = ? AND status IN (${placeholders(DELAYABLE_FROM)}) AND refund_started_at IS NULL AND stripe_refund_id IS NULL`,
    )
    .bind(date, date, note, line, line, date, now, id, ...DELAYABLE_FROM)
    .run();
  return afterChange(db, id, result.meta?.changes ?? 0);
}

export type ResendableEmail = "receipt" | "owner" | "shipped" | "cancelled";

export const RESENDABLE_EMAILS: Record<
  ResendableEmail,
  { column: "buyer_confirmed_at" | "operator_notified_at" | "buyer_shipped_notified_at" | "buyer_cancelled_notified_at"; statuses: readonly DropshipOrderStatus[] }
> = {
  receipt: {
    column: "buyer_confirmed_at",
    statuses: ["paid", "ordered_with_supplier", "shipped", "refunded", "cancelled"],
  },
  owner: {
    column: "operator_notified_at",
    statuses: ["paid", "ordered_with_supplier", "shipped", "refunded", "cancelled"],
  },
  shipped: { column: "buyer_shipped_notified_at", statuses: ["shipped"] },
  cancelled: { column: "buyer_cancelled_notified_at", statuses: ["cancelled", "refunded"] },
};

export function isResendableEmail(value: unknown): value is ResendableEmail {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(RESENDABLE_EMAILS, value);
}

/**
 * Clear one email's claim so the route can send it again. Only when the
 * order's status fits that email: receipt and owner notice once paid (not
 * pending or expired), shipped only when shipped, cancelled only when
 * cancelled or refunded. This is the retry path for a failed send.
 */
export async function prepareResend(
  db: D1Like,
  id: string,
  input: { email: string },
): Promise<DropshipAdminResult> {
  if (!isResendableEmail(input.email)) {
    return fail("invalid_input", "Choose which email to resend: receipt, owner, shipped or cancelled.");
  }
  if (!ORDER_ID_PATTERN.test(id)) return fail("not_found", "Order not found.");
  const { column, statuses } = RESENDABLE_EMAILS[input.email];
  const verifiedRefund = input.email === "cancelled"
    ? " AND (status != 'refunded' OR (refund_started_at IS NOT NULL AND stripe_refund_id IS NOT NULL))"
    : "";
  const result = await db
    .prepare(
      `UPDATE gearswipe_dropship_orders SET ${column} = NULL
        WHERE id = ? AND status IN (${placeholders(statuses)})${verifiedRefund}`,
    )
    .bind(id, ...statuses)
    .run();
  if ((result.meta?.changes ?? 0) === 0) {
    const order = await getOrder(db, id);
    if (!order) return fail("not_found", "Order not found.");
    if (input.email === "cancelled" && order.status === "refunded") {
      return fail("refund_unconfirmed", "This older refund needs provider verification before a completion email can be sent.");
    }
    return fail(
      "invalid_transition",
      `This order is ${order.status.replace(/_/g, " ")}, so the ${input.email} email can't be resent.`,
    );
  }
  return afterChange(db, id, 1);
}

function noteLine(kind: "Cancelled" | "Refunded", reason: string | null, now: number): string {
  const stamp = new Date(now).toISOString().slice(0, 16).replace("T", " ");
  return `[${stamp} UTC] ${kind}${reason ? `: ${reason}` : ""}`;
}

/**
 * paid | ordered_with_supplier -> cancelled, or -> refunded when refund is
 * true. A shipped order can't be cancelled here. The refund is created at
 * Stripe only after claiming a durable hold; finalization requires persisted
 * provider reference and a succeeded response. An ambiguous create leaves
 * the hold in place and requires manual reconciliation rather than a second create.
 */
export async function cancelDropshipOrder(
  db: D1Like,
  stripe: StripeRefundClient | null,
  id: string,
  input: { refund: boolean; reason?: string; now?: number; checkOnly?: boolean },
): Promise<DropshipAdminResult> {
  if (typeof input.refund !== "boolean") return fail("invalid_input", "Say whether to refund.");
  let reason: string | null = null;
  if (input.reason !== undefined && input.reason !== null && String(input.reason).trim() !== "") {
    reason = cleanText(input.reason, MAX_REASON_LENGTH);
    if (!reason) return fail("invalid_input", `Reason must be up to ${MAX_REASON_LENGTH} characters.`);
  }
  const now = input.now ?? Date.now();

  const order = await getOrder(db, id);
  if (!order) return fail("not_found", "Order not found.");
  if (!(CANCELLABLE_FROM as readonly string[]).includes(order.status)) {
    return fail("invalid_transition", `This order is ${order.status.replace(/_/g, " ")} and can't be cancelled.`);
  }

  if (input.checkOnly && (!input.refund || !order.stripe_refund_id)) {
    return fail("refund_unconfirmed", "No Stripe refund reference was saved. Check the payment manually.");
  }

  if (!input.refund) {
    const line = noteLine("Cancelled", reason, now);
    const result = await db
      .prepare(
        `UPDATE gearswipe_dropship_orders
            SET status = 'cancelled', cancelled_at = ?, updated_at = ?,
                operator_note = CASE WHEN operator_note IS NULL OR operator_note = ''
                                     THEN ? ELSE operator_note || char(10) || ? END
          WHERE id = ? AND status IN (${placeholders(CANCELLABLE_FROM)}) AND refund_started_at IS NULL AND stripe_refund_id IS NULL`,
      )
      .bind(now, now, line, line, id, ...CANCELLABLE_FROM)
      .run();
    return afterChange(db, id, result.meta?.changes ?? 0);
  }

  if (!stripe) throw new Error("A Stripe client is required to refund an order.");
  if (!order.stripe_payment_intent) {
    return fail("invalid_transition", "This order has no Stripe payment to refund.");
  }

  // A line of a cart paid in one Stripe payment refunds only its own price
  // and its share of the tax; a single-item order refunds the whole payment.
  let amount: number | undefined;
  if (order.checkout_id) {
    const siblings = await db
      .prepare("SELECT COUNT(*) AS n FROM gearswipe_dropship_orders WHERE checkout_id = ?")
      .bind(order.checkout_id)
      .first<{ n: number }>();
    if (Number(siblings?.n ?? 0) > 1) {
      amount =
        typeof order.total_cents === "number" ? order.total_cents : order.amount_cents + (order.tax_cents ?? 0);
    }
  }

  let refund: Awaited<ReturnType<StripeRefundClient["refunds"]["create"]>>;
  if (order.stripe_refund_id) {
    // A prior create returned a reference. Never create again, even if
    // Stripe's idempotency cache has expired.
    refund = await stripe.refunds.retrieve(order.stripe_refund_id);
    if (refund.id !== order.stripe_refund_id) {
      return fail("refund_unconfirmed", "Stripe returned a different refund. Check the payment before continuing.");
    }
  } else {
    const claim = await db.prepare(
      `UPDATE gearswipe_dropship_orders SET refund_started_at = ?, updated_at = ?
       WHERE id = ? AND status IN (${placeholders(CANCELLABLE_FROM)})
         AND refund_started_at IS NULL AND stripe_refund_id IS NULL`,
    ).bind(now, now, id, ...CANCELLABLE_FROM).run();
    if (!(claim.meta?.changes ?? 0)) return explainNoChange(db, id);

    refund = await stripe.refunds.create(
      {
        payment_intent: order.stripe_payment_intent,
        ...(amount !== undefined ? { amount } : {}),
        metadata: {
          gearswipe_dropship_order_id: order.id,
          ...(order.checkout_id ? { gearswipe_dropship_checkout_id: order.checkout_id } : {}),
        },
      },
      { idempotencyKey: `refund-${order.id}` },
    );
    if (!refund.id) return fail("refund_unconfirmed", "Stripe did not confirm a refund reference. Check the payment before continuing.");
    const saved = await db.prepare(
      `UPDATE gearswipe_dropship_orders SET stripe_refund_id = ?, updated_at = ?
       WHERE id = ? AND refund_started_at IS NOT NULL AND stripe_refund_id IS NULL`,
    ).bind(refund.id, now, id).run();
    if (!(saved.meta?.changes ?? 0)) return explainNoChange(db, id);
  }

  if (refund.status === "pending" || refund.status === "requires_action") {
    return fail("refund_pending", "Stripe has not completed this refund. Fulfillment is on hold. Check the refund in Stripe, then check again here.");
  }
  if (refund.status !== "succeeded") {
    return fail("refund_unconfirmed", "Stripe did not confirm this refund succeeded. Fulfillment is on hold. Review the payment in Stripe before proceeding.");
  }

  const line = `${noteLine("Refunded", reason, now)} (Stripe refund ${refund.id})`;
  const result = await db
    .prepare(
      `UPDATE gearswipe_dropship_orders
          SET status = 'refunded', cancelled_at = ?, updated_at = ?,
              refund_started_at = COALESCE(refund_started_at, ?),
              operator_note = CASE WHEN operator_note IS NULL OR operator_note = ''
                                   THEN ? ELSE operator_note || char(10) || ? END
        WHERE id = ? AND status IN (${placeholders(CANCELLABLE_FROM)}) AND stripe_refund_id = ?`,
    )
    .bind(now, now, now, line, line, id, ...CANCELLABLE_FROM, refund.id)
    .run();
  return afterChange(db, id, result.meta?.changes ?? 0);
}

type RefundIssue = { code: "refund_pending" | "refund_unconfirmed"; message: string };

export type DropshipCheckoutCancelResult =
  | { ok: true; orders: DropshipOrderAdminRow[]; skipped: DropshipOrderAdminRow[]; refundIssues: RefundIssue[] }
  | Extract<DropshipAdminResult, { ok: false }>;

/**
 * Cancel (and optionally refund) every line of a cart order paid in one
 * Stripe payment, from any one of its lines. Each line is cancelled as on
 * its own (its own refund, idempotency key and note); lines already
 * shipped, cancelled or refunded are left as they are and reported in
 * `skipped`. A single-item order is just that order.
 */
export async function cancelDropshipCheckout(
  db: D1Like,
  stripe: StripeRefundClient | null,
  id: string,
  input: { refund: boolean; reason?: string; now?: number },
): Promise<DropshipCheckoutCancelResult> {
  const order = await getOrder(db, id);
  if (!order) return { ok: false, code: "not_found", message: "Order not found." };
  const lines = order.checkout_id
    ? ((
        await db
          .prepare("SELECT * FROM gearswipe_dropship_orders WHERE checkout_id = ? ORDER BY (stripe_session_id IS NULL), created_at, rowid")
          .bind(order.checkout_id)
          .all<DropshipOrderAdminRow>()
      ).results ?? [order])
    : [order];

  const orders: DropshipOrderAdminRow[] = [];
  const skipped: DropshipOrderAdminRow[] = [];
  const refundIssues: RefundIssue[] = [];
  for (const line of lines) {
    if (!(CANCELLABLE_FROM as readonly string[]).includes(line.status)) {
      skipped.push(line);
      continue;
    }
    let result: DropshipAdminResult;
    try {
      result = await cancelDropshipOrder(db, stripe, line.id, input);
    } catch (error) {
      // Preserve completed lines even when another provider response was
      // ambiguous. Stop submitting further refunds during this request.
      if (!input.refund || !orders.length) throw error;
      refundIssues.push({ code: "refund_unconfirmed", message: "A later refund could not be confirmed. Check Stripe before continuing." });
      const refreshed = await getOrder(db, line.id);
      skipped.push(refreshed ?? line, ...lines.slice(lines.indexOf(line) + 1));
      break;
    }
    if (!result.ok) {
      if (result.code === "refund_pending" || result.code === "refund_unconfirmed") {
        refundIssues.push({ code: result.code, message: result.message });
      } else if (orders.length === 0) return result;
      skipped.push((await getOrder(db, line.id)) ?? line);
      continue;
    }
    orders.push(result.order);
  }
  if (orders.length === 0) {
    if (refundIssues[0]) return { ok: false, ...refundIssues[0] };
    return { ok: false, code: "invalid_transition", message: "No item in this order can be cancelled." };
  }
  return { ok: true, orders, skipped, refundIssues };
}
