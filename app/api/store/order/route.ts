import { getRuntimeEnv } from "@/db";
import { getDropshipOrderBySessionId, getDropshipOrderLines } from "@/lib/dropship-checkout";
import { carrierLabelFor, normalizeCarrier, orderNumber, trackingUrlFor } from "@/lib/dropship-notifications";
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
    const dropship = (await getDropshipOrderBySessionId(db, sessionId).catch(() => null)) as
      | (Awaited<ReturnType<typeof getDropshipOrderBySessionId>> & {
          tracking_carrier?: string | null;
          tracking_carrier_label?: string | null;
          tracking_ref?: string | null;
          livemode?: number | null;
        })
      | null;
    if (dropship) {
      const lines = await getDropshipOrderLines(db, dropship).catch(() => [dropship]);
      const carrier = dropship.tracking_carrier ? normalizeCarrier(dropship.tracking_carrier) : null;
      return Response.json({
        ok: true,
        order: {
          id: dropship.id,
          number: orderNumber(dropship),
          kind: "dropship",
          // Only an order Stripe marked as test shows the test banner.
          testMode: dropship.livemode === 0,
          tracking:
            dropship.status === "shipped" && dropship.tracking_ref
              ? {
                  carrier: carrierLabelFor(dropship) ?? carrier ?? "other",
                  number: dropship.tracking_ref,
                  url: carrier ? trackingUrlFor(carrier, dropship.tracking_ref) : null,
                }
              : null,
          productId: dropship.gs_id,
          productName:
            lines.length > 1 ? `${lines.length} items` : dropship.product_name,
          amountCents: lines.reduce((sum, line) => sum + line.amount_cents, 0),
          items: lines.map((line) => ({
            productId: line.gs_id,
            productName: line.product_name,
            amountCents: line.amount_cents,
          })),
          status: dropship.status,
          licenseKey: null,
        },
      });
    }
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
      kind: "license",
      productId: order.product_id,
      productName: product?.name ?? order.product_id,
      amountCents: order.amount_cents,
      status: order.status,
      licenseKey: key?.key_value ?? null,
    },
  });
}
