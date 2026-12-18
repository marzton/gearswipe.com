import { getRuntimeEnv } from "@/db";
import {
  createDropshipCartCheckoutSession,
  createDropshipCheckoutSession,
  DROPSHIP_CART_MAX_ITEMS,
  DropshipCheckoutError,
  CHECKOUT_COOKIE,
  checkoutHoldOwner,
  isDropshipCheckoutEnabled,
  newCheckoutCookieValue,
  readCheckoutCookie,
  shopperHoldKey,
} from "@/lib/dropship-checkout";
import type { D1Like } from "@/lib/license-pool";
import {
  createStripeClient,
  getStripeEnv,
  isLiveSecretKey,
  isStripeTaxEnabled,
  StripeCheckoutError,
} from "@/lib/stripe-checkout";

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
 * Start Stripe Checkout for listed dropship items. Body: { productId }
 * (one inventory gs_id) or { productIds: [...] } (a whole cart, paid in
 * one Stripe Checkout; see createDropshipCartCheckoutSession). The price, eligibility and stock all come from
 * the database (lib/dropship-checkout.ts). Off unless
 * DROPSHIP_CHECKOUT_ENABLED is "1"; test-mode Stripe keys only.
 */
export async function POST(request: Request) {
  if (!isDropshipCheckoutEnabled()) {
    return Response.json(
      { ok: false, code: "checkout_disabled", message: "Checkout for this item isn't open yet." },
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

  const body = (await request.json().catch(() => null)) as {
    productId?: unknown;
    productIds?: unknown;
    returnTo?: unknown;
  } | null;
  const gsId = typeof body?.productId === "string" ? body.productId : "";
  const cartIds = Array.isArray(body?.productIds)
    ? body.productIds.filter((id): id is string => typeof id === "string" && id.length > 0)
    : null;
  if (cartIds && (cartIds.length === 0 || cartIds.length > DROPSHIP_CART_MAX_ITEMS)) {
    return Response.json(
      { ok: false, code: "invalid_request", message: `Check out 1 to ${DROPSHIP_CART_MAX_ITEMS} items at a time.` },
      { status: 400 },
    );
  }
  if (!gsId && !cartIds) {
    return Response.json(
      { ok: false, code: "invalid_request", message: "productId is required." },
      { status: 400 },
    );
  }

  try {
    const stripe = createStripeClient();
    const origin = new URL(request.url).origin;
    const livemode = isLiveSecretKey(getStripeEnv().STRIPE_SECRET_KEY);
    const runtimeEnv = getRuntimeEnv() as Record<string, unknown> | undefined;
    const holdSecret = String(runtimeEnv?.AUTH_SECRET ?? process.env.AUTH_SECRET ?? "");
    const holdKey = await shopperHoldKey(request.headers.get("cf-connecting-ip"), holdSecret);
    const existingCookie = readCheckoutCookie(request.headers.get("cookie"));
    const cookieValue = existingCookie ?? newCheckoutCookieValue();
    const holdOwner = await checkoutHoldOwner(cookieValue);
    const result = cartIds
      ? await createDropshipCartCheckoutSession({
          db,
          stripe,
          gsIds: cartIds,
          origin,
          livemode,
          holdKey,
          holdOwner,
          automaticTax: isStripeTaxEnabled(),
        })
      : await createDropshipCheckoutSession({
          db,
          stripe,
          gsId,
          origin,
          livemode,
          holdKey,
          holdOwner,
          automaticTax: isStripeTaxEnabled(),
          returnTo: body?.returnTo === "cart" ? "cart" : "product",
        });
    const response = Response.json({ ok: true, url: result.url, orderId: result.order.id });
    if (!existingCookie) {
      // First-party, not readable by page scripts; marks this browser's own
      // checkouts so a retry frees its earlier hold and nobody else's.
      response.headers.append(
        "Set-Cookie",
        `${CHECKOUT_COOKIE}=${cookieValue}; Path=/api/store; Max-Age=86400; HttpOnly; Secure; SameSite=Lax`,
      );
    }
    return response;
  } catch (error) {
    if (error instanceof DropshipCheckoutError) {
      return Response.json(
        { ok: false, code: error.code, message: error.message, productId: error.productId },
        { status: STATUS_BY_CODE[error.code] },
      );
    }
    if (error instanceof StripeCheckoutError) {
      return Response.json(
        { ok: false, code: error.code, message: "Checkout isn't available right now." },
        { status: 503 },
      );
    }
    console.error("Dropship checkout session error:", error);
    return Response.json(
      { ok: false, code: "checkout_failed", message: "Checkout could not be started." },
      { status: 502 },
    );
  }
}

export async function GET() {
  return Response.json({ ok: false, message: "Method not allowed." }, { status: 405 });
}
