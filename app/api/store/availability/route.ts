import { getRuntimeEnv } from "@/db";
import { countAvailableKeys, type D1Like } from "@/lib/license-pool";
import { findStoreProduct, isStripeCheckoutProductId } from "@/lib/store-catalog";

export const runtime = "edge";

/**
 * License-key availability for the Stripe-delivered digital products.
 * GET ?productId=windows-11-pro-key -> { ok, eligible, available, count }.
 * The storefront uses this to show "Sold out" instead of offering a
 * checkout that cannot be fulfilled.
 */
export async function GET(request: Request) {
  const productId = new URL(request.url).searchParams.get("productId") ?? "";
  const product = findStoreProduct(productId);
  if (!product) {
    return Response.json({ ok: false, message: "Unknown product." }, { status: 404 });
  }
  if (!isStripeCheckoutProductId(product.id)) {
    return Response.json({ ok: true, productId: product.id, eligible: false, available: null, count: null });
  }

  const db = getRuntimeEnv()?.DB as unknown as D1Like | undefined;
  if (!db) {
    return Response.json(
      { ok: false, code: "database_unavailable", message: "Store database is unavailable." },
      { status: 503 },
    );
  }

  const count = await countAvailableKeys(db, product.id);
  return Response.json({
    ok: true,
    productId: product.id,
    eligible: true,
    available: count > 0,
    count,
  });
}
