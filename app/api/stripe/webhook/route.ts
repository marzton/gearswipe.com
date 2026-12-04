import { getRuntimeEnv } from "@/db";
import type { D1Like } from "@/lib/license-pool";
import {
  createStripeClient,
  fulfillCheckoutSession,
  getStripeEnv,
  StripeCheckoutError,
  verifyWebhookEvent,
} from "@/lib/stripe-checkout";

export const runtime = "edge";

/**
 * Stripe webhook receiver. On checkout.session.completed the paid order
 * is fulfilled from the license key pool (see lib/stripe-checkout.ts).
 * Signature verification uses STRIPE_WEBHOOK_SECRET; unverified payloads
 * are rejected with 400 and never reach fulfillment.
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
    event = verifyWebhookEvent(stripe, payload, signature, env.STRIPE_WEBHOOK_SECRET);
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

  if (event.type !== "checkout.session.completed") {
    return Response.json({ ok: true, received: true, ignored: event.type });
  }

  const session = event.data.object as {
    id: string;
    customer_details?: { email?: string | null } | null;
    customer_email?: string | null;
  };

  const result = await fulfillCheckoutSession(db, session);
  if (result.status === "order_not_found") {
    // A completed session we did not create (e.g. another lane). Acknowledge
    // so Stripe stops retrying, but make the miss visible in logs.
    console.warn("Stripe webhook for unknown session:", session.id);
    return Response.json({ ok: true, received: true, fulfillment: "order_not_found" });
  }

  return Response.json({ ok: true, received: true, fulfillment: result.status });
}

export async function GET() {
  return Response.json({ ok: false, message: "Method not allowed." }, { status: 405 });
}
