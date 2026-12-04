import { getRuntimeEnv } from "@/db";
import type { D1Like } from "@/lib/license-pool";
import {
  createCheckoutSessionForProduct,
  createStripeClient,
  StripeCheckoutError,
} from "@/lib/stripe-checkout";

export const runtime = "edge";

const STATUS_BY_CODE: Record<StripeCheckoutError["code"], number> = {
  stripe_not_configured: 503,
  live_key_rejected: 503,
  unknown_product: 404,
  product_not_eligible: 400,
  sold_out: 409,
};

/**
 * Start a Stripe Checkout session for one instant-delivery digital
 * product. Body: { productId }. Returns { ok, url, orderId } — the buyer
 * completes payment on Stripe's hosted page. All other products keep the
 * email-form flow in app/api/checkout.
 */
export async function POST(request: Request) {
  const db = getRuntimeEnv()?.DB as unknown as D1Like | undefined;
  if (!db) {
    return Response.json(
      { ok: false, code: "database_unavailable", message: "Store database is unavailable." },
      { status: 503 },
    );
  }

  const body = (await request.json().catch(() => null)) as { productId?: unknown } | null;
  const productId = typeof body?.productId === "string" ? body.productId : "";
  if (!productId) {
    return Response.json(
      { ok: false, code: "invalid_request", message: "productId is required." },
      { status: 400 },
    );
  }

  try {
    const stripe = createStripeClient();
    const origin = new URL(request.url).origin;
    const result = await createCheckoutSessionForProduct({
      db,
      stripe,
      productId,
      origin,
    });
    return Response.json({ ok: true, url: result.url, orderId: result.order.id });
  } catch (error) {
    if (error instanceof StripeCheckoutError) {
      return Response.json(
        { ok: false, code: error.code, message: error.message },
        { status: STATUS_BY_CODE[error.code] },
      );
    }
    console.error("Stripe checkout session error:", error);
    return Response.json(
      { ok: false, code: "checkout_failed", message: "Checkout could not be started." },
      { status: 502 },
    );
  }
}

export async function GET() {
  return Response.json({ ok: false, message: "Method not allowed." }, { status: 405 });
}
