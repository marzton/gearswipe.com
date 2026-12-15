import { getRuntimeEnv } from "@/db";
import {
  expireDropshipSession,
  formatDropshipOrderNotice,
  isDropshipSession,
  recordPaidDropshipSession,
  type DropshipWebhookSession,
} from "@/lib/dropship-checkout";
import { sendMailRouteNotification } from "@/lib/email-service";
import type { D1Like } from "@/lib/license-pool";
import { resolveMailRoute } from "@/lib/mail-routing";
import {
  createStripeClient,
  expireOrderForUnpaidSession,
  fulfillCheckoutSession,
  getStripeEnv,
  StripeCheckoutError,
  verifyWebhookEvent,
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
    const stripe = createStripeClient(env);
    event = await verifyWebhookEvent(stripe, payload, signature, env.STRIPE_WEBHOOK_SECRET);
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
    return handleDropshipEvent(db, event.type, session as DropshipWebhookSession);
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
): Promise<Response> {
  if (type === "checkout.session.async_payment_failed" || type === "checkout.session.expired") {
    const result = await expireDropshipSession(db, session);
    return Response.json({ ok: true, received: true, dropship: result.status });
  }
  if (type !== "checkout.session.completed" && type !== "checkout.session.async_payment_succeeded") {
    return Response.json({ ok: true, received: true, ignored: type });
  }

  const result = await recordPaidDropshipSession(db, session);
  if (result.status === "order_not_found") {
    console.warn("Stripe webhook for unknown dropship session:", session.id);
    return Response.json({ ok: true, received: true, dropship: "order_not_found" });
  }
  if (result.status === "paid" && result.firstTime) {
    // Tell the operator once, so the supplier order can be placed. A
    // failed notice never fails the webhook: the order row is the record.
    try {
      await sendMailRouteNotification({
        route: resolveMailRoute("Gearswipe", "support"),
        subject: `Dropship order to place: ${result.order.product_name}`,
        name: result.order.buyer_name ?? "",
        email: result.order.buyer_email ?? "",
        message: formatDropshipOrderNotice(result.order),
        formType: "support",
      });
    } catch (error) {
      console.error("Dropship order notice failed:", result.order.id, error);
    }
  }
  return Response.json({ ok: true, received: true, dropship: result.status });
}

export async function GET() {
  return Response.json({ ok: false, message: "Method not allowed." }, { status: 405 });
}
