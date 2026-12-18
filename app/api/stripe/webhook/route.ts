import { getRuntimeEnv } from "@/db";
import {
  expireDropshipSession,
  isDropshipSession,
  recordPaidDropshipSession,
  shouldSendPaidOrderEmails,
  type DropshipWebhookSession,
} from "@/lib/dropship-checkout";
import {
  handleDropshipDisputeEvent,
  isDisputeEventType,
  type StripeDisputeLike,
} from "@/lib/dropship-disputes";
import { createResendMailSender, dropshipMailOptions } from "@/lib/dropship-mailer";
import { sendBuyerConfirmation, sendOperatorOrderNotice } from "@/lib/dropship-notifications";
import type { D1Like } from "@/lib/license-pool";
import {
  expireOrderForUnpaidSession,
  fulfillCheckoutSession,
  getStripeEnv,
  StripeCheckoutError,
  verifyStripeWebhookSignature,
} from "@/lib/stripe-checkout";

export const runtime = "edge";

/**
 * Stripe webhook receiver. A paid Checkout session is fulfilled from the
 * license key pool (see lib/stripe-checkout.ts): checkout.session.completed
 * delivers only when the session is actually paid, and
 * checkout.session.async_payment_succeeded delivers for delayed payment
 * methods once the money lands. Sessions that end unpaid release their
 * key reservation. Signature verification uses STRIPE_WEBHOOK_SECRET via
 * Stripe's async Web Crypto verifier (the Edge runtime has no Node
 * crypto); unverified payloads are rejected with 400 and never reach
 * fulfillment.
 *
 * Disputes on dropship orders (charge.dispute.created / .closed) are
 * recorded on the order and the owner is alerted (lib/dropship-disputes.ts).
 *
 * Each Worker has exactly one Stripe endpoint and one signing secret in
 * STRIPE_WEBHOOK_SECRET: production (gearswipe) the live endpoint, preview
 * (gearswipe-preview) the test endpoint. Don't point a second endpoint at
 * the same Worker: its events would fail the signature check. The endpoint
 * must subscribe to exactly these events, or the matching handling silently
 * never runs:
 *   checkout.session.completed
 *   checkout.session.async_payment_succeeded
 *   checkout.session.async_payment_failed
 *   checkout.session.expired
 *   charge.dispute.created
 *   charge.dispute.closed
 */
export async function POST(request: Request) {
  const env = getStripeEnv();
  if (!env.STRIPE_WEBHOOK_SECRET) {
    return Response.json(
      { ok: false, code: "stripe_not_configured", message: "STRIPE_WEBHOOK_SECRET is not configured." },
      { status: 503 },
    );
  }

  const db = getRuntimeEnv()?.DB as unknown as D1Like | undefined;
  if (!db) {
    return Response.json(
      { ok: false, code: "database_unavailable", message: "Store database is unavailable." },
      { status: 503 },
    );
  }

  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return Response.json({ ok: false, message: "Missing stripe-signature header." }, { status: 400 });
  }

  const payload = await request.text();

  let event;
  try {
    event = await verifyStripeWebhookSignature(payload, signature, env.STRIPE_WEBHOOK_SECRET);
  } catch (error) {
    if (error instanceof StripeCheckoutError) {
      return Response.json(
        { ok: false, code: error.code, message: error.message },
        { status: 503 },
      );
    }
    console.error("Stripe webhook signature verification failed:", error);
    return Response.json({ ok: false, message: "Webhook signature verification failed." }, { status: 400 });
  }

  // Disputes carry no GearSwipe metadata; they're matched to a dropship
  // order by payment intent. Unknown payment intents are acknowledged.
  if (isDisputeEventType(event.type)) {
    try {
      const result = await handleDropshipDisputeEvent(
        db,
        event.type,
        event.data.object as unknown as StripeDisputeLike,
        createResendMailSender(),
      );
      if (result.dispute === "order_not_found") {
        return Response.json({ ok: true, received: true, ignored: "unknown_payment_intent" });
      }
      return Response.json({ ok: true, received: true, dispute: result.dispute, email: result.email });
    } catch (error) {
      // A database error: let Stripe redeliver. Mail errors never get here.
      console.error("Stripe dispute webhook failed:", error);
      return Response.json({ ok: false, message: "Dispute could not be recorded." }, { status: 500 });
    }
  }

  const session = event.data.object as {
    id: string;
    payment_status?: string | null;
    metadata?: { gearswipe_order_id?: string | null } | null;
    customer_details?: { email?: string | null } | null;
    customer_email?: string | null;
  };

  // Dropship orders (lib/dropship-checkout.ts) carry their own metadata
  // key and never touch the license key pool.
  if (isDropshipSession(session as DropshipWebhookSession)) {
    return handleDropshipEvent(
      db,
      event.type,
      session as DropshipWebhookSession,
      event.livemode === true,
      new URL(request.url).origin,
    );
  }

  if (
    event.type === "checkout.session.async_payment_failed" ||
    event.type === "checkout.session.expired"
  ) {
    // No money arrived: release the key reservation and acknowledge.
    await expireOrderForUnpaidSession(db, session);
    return Response.json({ ok: true, received: true, fulfillment: "released_unpaid" });
  }

  if (
    event.type !== "checkout.session.completed" &&
    event.type !== "checkout.session.async_payment_succeeded"
  ) {
    return Response.json({ ok: true, received: true, ignored: event.type });
  }

  const result = await fulfillCheckoutSession(db, session);
  if (result.status === "order_not_found") {
    // A completed session we did not create (e.g. another lane). Acknowledge
    // so Stripe stops retrying, but make the miss visible in logs.
    console.warn("Stripe webhook for unknown session:", session.id);
    return Response.json({ ok: true, received: true, fulfillment: "order_not_found" });
  }

  return Response.json({ ok: true, received: true, fulfillment: result.status });
}

async function handleDropshipEvent(
  db: D1Like,
  type: string,
  session: DropshipWebhookSession,
  livemode: boolean,
  origin: string,
): Promise<Response> {
  if (type === "checkout.session.async_payment_failed" || type === "checkout.session.expired") {
    const result = await expireDropshipSession(db, session);
    return Response.json({ ok: true, received: true, dropship: result.status });
  }
  if (type !== "checkout.session.completed" && type !== "checkout.session.async_payment_succeeded") {
    return Response.json({ ok: true, received: true, ignored: type });
  }

  const result = await recordPaidDropshipSession(db, session, Date.now(), livemode);
  if (result.status === "order_not_found") {
    console.warn("Stripe webhook for unknown dropship session:", session.id);
    return Response.json({ ok: true, received: true, dropship: "order_not_found" });
  }
  if (result.status !== "paid") {
    return Response.json({ ok: true, received: true, dropship: result.status });
  }
  // A replayed event for an order the owner has since moved on (placed,
  // shipped, cancelled, refunded) must not ask for it to be placed again.
  if (!shouldSendPaidOrderEmails(result.order)) {
    return Response.json({ ok: true, received: true, dropship: "paid", email: "skipped" });
  }

  // Each email goes out once (claimed per column). A mail failure never
  // fails the webhook: the order row is the record, and the owner sees
  // every paid order on /admin/orders even if the email didn't arrive.
  // Nothing retries a failed send automatically: Stripe gets a 200 so it
  // doesn't redeliver, and a replay after the order moves on sends nothing.
  // The retry path is the "Resend email" action on /admin/orders.
  const send = createResendMailSender();
  const mail = dropshipMailOptions(origin);
  if (result.paymentWarning) {
    console.error("Dropship payment does not match the order:", result.order.id, result.paymentWarning);
  }
  // A cart paid in one Stripe Checkout gets one owner notice and one
  // receipt, listing every line; the lead line holds the sent-once claims.
  const owner = await sendOperatorOrderNotice(db, result.order, send, {
    adminOrdersUrl: `${origin}/admin/orders`,
    paymentWarning: result.paymentWarning ?? null,
    lines: result.lines,
  }).catch(() => "failed" as const);
  const buyer = await sendBuyerConfirmation(db, result.order, send, { ...mail, lines: result.lines }).catch(
    () => "failed" as const,
  );
  return Response.json({ ok: true, received: true, dropship: "paid", email: { owner, buyer } });
}

export async function GET() {
  return Response.json({ ok: false, message: "Method not allowed." }, { status: 405 });
}
