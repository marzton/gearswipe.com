import type { D1Like } from "./license-pool.ts";
import {
  sendDisputeAlert,
  type DisputeAlertInfo,
  type DropshipNotificationOrder,
  type MailSender,
  type NotificationResult,
} from "./dropship-notifications.ts";

/**
 * Disputes (chargebacks) on dropship orders (migration 0015).
 *
 * The Stripe webhook routes charge.dispute.created and
 * charge.dispute.closed here. A dispute carries no GearSwipe metadata, so
 * the order is found by the dispute's payment_intent (the dropship
 * Checkout sets gearswipe_dropship_order_id on the payment intent, and the
 * paid webhook stores its id in stripe_payment_intent). A dispute for a
 * payment intent we don't know (a license-key order, another lane) is
 * acknowledged and ignored.
 *
 * The order row records disputed_at / dispute_status / stripe_dispute_id,
 * and the owner gets one email per dispute event type (claim columns
 * dispute_opened_alerted_at / dispute_closed_alerted_at). A mail failure
 * never throws out of here.
 */

export const DISPUTE_EVENT_TYPES = ["charge.dispute.created", "charge.dispute.closed"] as const;
export type DisputeEventType = (typeof DISPUTE_EVENT_TYPES)[number];

export function isDisputeEventType(type: string): type is DisputeEventType {
  return (DISPUTE_EVENT_TYPES as readonly string[]).includes(type);
}

/** The fields of a Stripe.Dispute this lane reads. */
export type StripeDisputeLike = {
  id: string;
  amount?: number | null;
  currency?: string | null;
  reason?: string | null;
  status?: string | null;
  payment_intent?: string | { id: string } | null;
  evidence_details?: { due_by?: number | null } | null;
};

const CLOSED_STATUSES = ["won", "lost", "warning_closed"] as const;

function paymentIntentId(dispute: StripeDisputeLike): string | null {
  const pi = dispute.payment_intent;
  if (typeof pi === "string") return pi.trim() || null;
  return pi?.id?.trim() || null;
}

export async function findDropshipOrderByPaymentIntent(
  db: D1Like,
  paymentIntent: string,
): Promise<DropshipNotificationOrder | null> {
  if (!paymentIntent) return null;
  return db
    .prepare(
      "SELECT * FROM gearswipe_dropship_orders WHERE stripe_payment_intent = ? ORDER BY created_at DESC LIMIT 1",
    )
    .bind(paymentIntent)
    .first<DropshipNotificationOrder>();
}

export type DisputeRecordResult =
  | { status: "recorded"; order: DropshipNotificationOrder }
  | { status: "order_not_found" };

/**
 * Store the dispute on its order. A new dispute id resets the alert
 * claims and disputed_at. A late `created` event never overwrites a
 * closed outcome (won / lost / warning_closed) for the same dispute.
 */
export async function recordDropshipDispute(
  db: D1Like,
  dispute: StripeDisputeLike,
  type: DisputeEventType,
  now: number = Date.now(),
): Promise<DisputeRecordResult> {
  const pi = paymentIntentId(dispute);
  if (!pi || !dispute.id) return { status: "order_not_found" };
  const order = await findDropshipOrderByPaymentIntent(db, pi);
  if (!order) return { status: "order_not_found" };

  const kind = type === "charge.dispute.created" ? "created" : "closed";
  const status = (dispute.status ?? "").trim() || (kind === "created" ? "needs_response" : "closed");
  const closedList = CLOSED_STATUSES.map((s) => `'${s}'`).join(", ");

  await db
    .prepare(
      `UPDATE gearswipe_dropship_orders
          SET dispute_opened_alerted_at = CASE WHEN stripe_dispute_id IS ? THEN dispute_opened_alerted_at ELSE NULL END,
              dispute_closed_alerted_at = CASE WHEN stripe_dispute_id IS ? THEN dispute_closed_alerted_at ELSE NULL END,
              disputed_at = CASE WHEN stripe_dispute_id IS ? THEN COALESCE(disputed_at, ?) ELSE ? END,
              dispute_status = CASE
                WHEN ? = 'created' AND stripe_dispute_id IS ? AND dispute_status IN (${closedList})
                  THEN dispute_status
                ELSE ? END,
              stripe_dispute_id = ?,
              updated_at = ?
        WHERE stripe_payment_intent = ?`,
    )
    // Every line paid by this payment (a cart paid in one checkout has
    // several) carries the dispute; the alert goes out once, for one line.
    .bind(
      dispute.id,
      dispute.id,
      dispute.id,
      now,
      now,
      kind,
      dispute.id,
      status,
      dispute.id,
      now,
      pi,
    )
    .run();

  const updated = await db
    .prepare("SELECT * FROM gearswipe_dropship_orders WHERE id = ?")
    .bind(order.id)
    .first<DropshipNotificationOrder>();
  return { status: "recorded", order: updated ?? order };
}

export type DisputeHandleResult =
  | { dispute: "recorded"; orderId: string; email: NotificationResult }
  | { dispute: "order_not_found" };

/** Record the dispute, then alert the owner once for this event type. */
export async function handleDropshipDisputeEvent(
  db: D1Like,
  type: DisputeEventType,
  dispute: StripeDisputeLike,
  send: MailSender,
  now: number = Date.now(),
): Promise<DisputeHandleResult> {
  const recorded = await recordDropshipDispute(db, dispute, type, now);
  if (recorded.status !== "recorded") return { dispute: "order_not_found" };

  const info: DisputeAlertInfo = {
    id: dispute.id,
    amount: Number.isFinite(dispute.amount) ? Number(dispute.amount) : recorded.order.amount_cents,
    currency: (dispute.currency ?? "").trim() || recorded.order.currency,
    reason: dispute.reason ?? null,
    status: dispute.status ?? null,
    dueBy: dispute.evidence_details?.due_by ?? null,
  };
  let email: NotificationResult;
  try {
    email = await sendDisputeAlert(
      db,
      recorded.order,
      info,
      type === "charge.dispute.created" ? "opened" : "closed",
      send,
      { now },
    );
  } catch (error) {
    console.error("Dispute alert failed for dropship order", recorded.order.id, error);
    email = "failed";
  }
  return { dispute: "recorded", orderId: recorded.order.id, email };
}
