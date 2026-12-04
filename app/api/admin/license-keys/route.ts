import { getRuntimeEnv } from "@/db";
import {
  countAvailableKeys,
  insertLicenseKeys,
  type D1Like,
} from "@/lib/license-pool";
import { isStripeCheckoutProductId, stripeCheckoutProductIds } from "@/lib/store-catalog";
import { authorizeOperator, operatorApiFailure } from "@/lib/operator-auth";

export const runtime = "edge";

function getPoolDb(): D1Like | null {
  return (getRuntimeEnv()?.DB as unknown as D1Like | undefined) ?? null;
}

/**
 * Operator license-key pool management, behind the same operator
 * authorization as every other admin surface.
 *
 * GET  -> available/sold counts per Stripe-delivered product.
 * POST -> { productId, keys: string[] } loads new keys as available.
 *         Duplicate key values are ignored, never overwritten.
 */
export async function GET() {
  const authorization = await authorizeOperator();
  if (!authorization.authorized) return operatorApiFailure(authorization);

  const db = getPoolDb();
  if (!db) {
    return Response.json({ ok: false, code: "database_unavailable" }, { status: 503 });
  }

  const products = [];
  for (const productId of stripeCheckoutProductIds) {
    const available = await countAvailableKeys(db, productId);
    const soldRow = await db
      .prepare(
        "SELECT COUNT(*) AS count FROM gearswipe_license_keys WHERE product_id = ? AND status = 'sold'",
      )
      .bind(productId)
      .first<{ count: number }>();
    products.push({ productId, available, sold: soldRow?.count ?? 0 });
  }

  return Response.json({ ok: true, products });
}

export async function POST(request: Request) {
  const authorization = await authorizeOperator();
  if (!authorization.authorized) return operatorApiFailure(authorization);

  const db = getPoolDb();
  if (!db) {
    return Response.json({ ok: false, code: "database_unavailable" }, { status: 503 });
  }

  const body = (await request.json().catch(() => null)) as
    | { productId?: unknown; keys?: unknown }
    | null;
  const productId = typeof body?.productId === "string" ? body.productId : "";
  if (!isStripeCheckoutProductId(productId)) {
    return Response.json(
      { ok: false, message: "productId must be a Stripe-delivered digital product." },
      { status: 400 },
    );
  }

  const keys = Array.isArray(body?.keys)
    ? body.keys
        .filter((key): key is string => typeof key === "string")
        .map((key) => key.trim())
        .filter(Boolean)
    : [];
  if (keys.length === 0) {
    return Response.json(
      { ok: false, message: "Provide at least one key value." },
      { status: 400 },
    );
  }

  const result = await insertLicenseKeys(db, productId, keys);
  const available = await countAvailableKeys(db, productId);
  return Response.json({ ok: true, productId, ...result, available }, { status: 201 });
}
