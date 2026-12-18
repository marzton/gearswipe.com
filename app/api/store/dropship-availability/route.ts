import { getRuntimeEnv } from "@/db";
import {
  checkDropshipBuyable,
  DropshipCheckoutError,
  isDropshipCheckoutEnabled,
} from "@/lib/dropship-checkout";
import type { D1Like } from "@/lib/license-pool";
import { getStripeEnv, isLiveSecretKey } from "@/lib/stripe-checkout";

export const runtime = "edge";

const STATUS_BY_CODE: Record<DropshipCheckoutError["code"], number> = {
  checkout_disabled: 503,
  unknown_product: 404,
  product_not_eligible: 400,
  stock_check_stale: 503,
  sold_out: 409,
  too_many_holds: 429,
};

/**
 * Can this listed dropship item go in the cart right now?
 * GET ?productId=<gs_id> -> { ok, productId, name, priceCents } or
 * { ok: false, code, message }. Read-only: nothing is reserved here; the
 * checkout route re-checks every gate and reserves the unit.
 */
export async function GET(request: Request) {
  if (!isDropshipCheckoutEnabled()) {
    return Response.json(
      { ok: false, code: "checkout_disabled", message: "Checkout for this item isn't open yet." },
      { status: 503 },
    );
  }
  const db = getRuntimeEnv()?.DB as unknown as D1Like | undefined;
  if (!db) {
    return Response.json(
      { ok: false, code: "database_unavailable", message: "The store is unavailable right now." },
      { status: 503 },
    );
  }
  const gsId = new URL(request.url).searchParams.get("productId") ?? "";
  if (!gsId) {
    return Response.json(
      { ok: false, code: "invalid_request", message: "productId is required." },
      { status: 400 },
    );
  }
  try {
    const livemode = isLiveSecretKey(getStripeEnv().STRIPE_SECRET_KEY);
    const item = await checkDropshipBuyable(db, gsId, { livemode });
    return Response.json(
      { ok: true, productId: item.gsId, name: item.name, priceCents: item.priceCents },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof DropshipCheckoutError) {
      return Response.json(
        { ok: false, code: error.code, message: error.message },
        { status: STATUS_BY_CODE[error.code] },
      );
    }
    console.error("Dropship availability error:", error);
    return Response.json(
      { ok: false, code: "availability_failed", message: "We couldn't check this item. Please try again." },
      { status: 502 },
    );
  }
}
