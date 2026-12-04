import { getRuntimeEnv } from "@/db";
import {
  getLicenseKeyById,
  getOrderByStripeSessionId,
  type D1Like,
} from "@/lib/license-pool";
import { findStoreProduct } from "@/lib/store-catalog";

export const runtime = "edge";

/**
 * Order status for the post-checkout success page.
 * GET ?session_id=cs_test_... — the Stripe session id is the buyer's
 * receipt token (the same value Stripe puts in the success URL). The
 * delivered license key is returned only once the order is fulfilled.
 */
export async function GET(request: Request) {
  const sessionId = new URL(request.url).searchParams.get("session_id") ?? "";
  if (!sessionId) {
    return Response.json({ ok: false, message: "session_id is required." }, { status: 400 });
  }

  const db = getRuntimeEnv()?.DB as unknown as D1Like | undefined;
  if (!db) {
    return Response.json(
      { ok: false, code: "database_unavailable", message: "Store database is unavailable." },
      { status: 503 },
    );
  }

  const order = await getOrderByStripeSessionId(db, sessionId);
  if (!order) {
    return Response.json({ ok: false, message: "Order not found." }, { status: 404 });
  }

  const product = findStoreProduct(order.product_id);
  const key =
    order.status === "fulfilled" && order.key_id
      ? await getLicenseKeyById(db, order.key_id)
      : null;

  return Response.json({
    ok: true,
    order: {
      id: order.id,
      productId: order.product_id,
      productName: product?.name ?? order.product_id,
      amountCents: order.amount_cents,
      status: order.status,
      licenseKey: key?.key_value ?? null,
    },
  });
}
