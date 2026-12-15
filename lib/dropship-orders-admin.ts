import type { DropshipOrderRow, DropshipOrderStatus } from "./dropship-checkout.ts";
import { normalizeCarrier } from "./dropship-notifications.ts";
import type { D1Like } from "./license-pool.ts";
import type { StripeClientLike } from "./stripe-checkout.ts";

/**
 * Operator order management for dropship orders (migrations 0013-0014).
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
  operator_notified_at: number | null;
  buyer_confirmed_at: number | null;
  buyer_shipped_notified_at: number | null;
  buyer_cancelled_notified_at: number | null;
};

export type DropshipAdminFailureCode = "not_found" | "invalid_transition" | "invalid_input";

export type DropshipAdminResult =
  | { ok: true; order: DropshipOrderAdminRow }
  | { ok: false; code: DropshipAdminFailureCode; message: string };

/** StripeClientLike plus the one call cancellation needs. */
export type StripeRefundClient = StripeClientLike & {
  refunds: {
    create(
      params: { payment_intent: string; metadata?: Record<string, string> },
      options?: { idempotencyKey?: string },
    ): Promise<{ id: string; status?: string | null }>;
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
        WHERE id = ? AND status = 'paid'`,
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
  input: { carrier: string; trackingNumber: string; now?: number },
): Promise<DropshipAdminResult> {
  const carrierText = cleanText(input.carrier, MAX_FIELD_LENGTH);
  if (!carrierText) return fail("invalid_input", "Choose a carrier.");
  const tracking = typeof input.trackingNumber === "string" ? input.trackingNumber.trim() : "";
  if (!TRACKING_NUMBER_PATTERN.test(tracking)) {
    return fail(
      "invalid_input",
      "Tracking number must be 4 to 40 letters, digits, spaces or hyphens.",
    );
  }
  if (!ORDER_ID_PATTERN.test(id)) return fail("not_found", "Order not found.");
  const carrier = normalizeCarrier(carrierText);
  const now = input.now ?? Date.now();
  const result = await db
    .prepare(
      `UPDATE gearswipe_dropship_orders
          SET buyer_shipped_notified_at = CASE
                WHEN status = 'shipped' AND (tracking_carrier IS NOT ? OR tracking_ref IS NOT ?)
                  THEN NULL
                ELSE buyer_shipped_notified_at END,
              status = 'shipped', tracking_carrier = ?, tracking_ref = ?,
              shipped_at = COALESCE(shipped_at, ?), updated_at = ?
        WHERE id = ? AND status IN (${placeholders(SHIPPABLE_FROM)})`,
    )
    .bind(carrier, tracking, carrier, tracking, now, now, id, ...SHIPPABLE_FROM)
    .run();
  return afterChange(db, id, result.meta?.changes ?? 0);
}

function noteLine(kind: "Cancelled" | "Refunded", reason: string | null, now: number): string {
  const stamp = new Date(now).toISOString().slice(0, 16).replace("T", " ");
  return `[${stamp} UTC] ${kind}${reason ? `: ${reason}` : ""}`;
}

/**
 * paid | ordered_with_supplier -> cancelled, or -> refunded when refund is
 * true. A shipped order can't be cancelled here. The refund is created at
 * Stripe first, with an idempotency key per order, and only then is the
 * row changed; if Stripe throws, nothing changes and the error propagates.
 */
export async function cancelDropshipOrder(
  db: D1Like,
  stripe: StripeRefundClient | null,
  id: string,
  input: { refund: boolean; reason?: string; now?: number },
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

  if (!input.refund) {
    const line = noteLine("Cancelled", reason, now);
    const result = await db
      .prepare(
        `UPDATE gearswipe_dropship_orders
            SET status = 'cancelled', cancelled_at = ?, updated_at = ?,
                operator_note = CASE WHEN operator_note IS NULL OR operator_note = ''
                                     THEN ? ELSE operator_note || char(10) || ? END
          WHERE id = ? AND status IN (${placeholders(CANCELLABLE_FROM)})`,
      )
      .bind(now, now, line, line, id, ...CANCELLABLE_FROM)
      .run();
    return afterChange(db, id, result.meta?.changes ?? 0);
  }

  if (!stripe) throw new Error("A Stripe client is required to refund an order.");
  if (!order.stripe_payment_intent) {
    return fail("invalid_transition", "This order has no Stripe payment to refund.");
  }

  const refund = await stripe.refunds.create(
    {
      payment_intent: order.stripe_payment_intent,
      metadata: { gearswipe_dropship_order_id: order.id },
    },
    { idempotencyKey: `refund-${order.id}` },
  );

  const line = `${noteLine("Refunded", reason, now)} (Stripe refund ${refund.id})`;
  const result = await db
    .prepare(
      `UPDATE gearswipe_dropship_orders
          SET status = 'refunded', stripe_refund_id = ?, cancelled_at = ?, updated_at = ?,
              operator_note = CASE WHEN operator_note IS NULL OR operator_note = ''
                                   THEN ? ELSE operator_note || char(10) || ? END
        WHERE id = ? AND status IN (${placeholders(CANCELLABLE_FROM)})`,
    )
    .bind(refund.id, now, now, line, line, id, ...CANCELLABLE_FROM)
    .run();
  if ((result.meta?.changes ?? 0) > 0) return afterChange(db, id, 1);

  // The order moved (e.g. marked shipped) between the read and the refund.
  // The money has gone back, so keep the refund id on the row for follow-up.
  const raced = `[refund ${refund.id} was issued while the order changed status; check it]`;
  await db
    .prepare(
      `UPDATE gearswipe_dropship_orders
          SET stripe_refund_id = COALESCE(stripe_refund_id, ?), updated_at = ?,
              operator_note = CASE WHEN operator_note IS NULL OR operator_note = ''
                                   THEN ? ELSE operator_note || char(10) || ? END
        WHERE id = ?`,
    )
    .bind(refund.id, now, raced, raced, id)
    .run();
  return explainNoChange(db, id);
}
