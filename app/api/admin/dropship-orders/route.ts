import { getRuntimeEnv } from "@/db";
import type { D1Like } from "@/lib/license-pool";
import { isDropshipOrderStatus, listDropshipOrders } from "@/lib/dropship-orders-admin";
import { authorizeOperator, operatorApiFailure } from "@/lib/operator-auth";

export const runtime = "edge";

function getOrdersDb(): D1Like | null {
  return (getRuntimeEnv()?.DB as unknown as D1Like | undefined) ?? null;
}

/** GET -> { ok, orders } newest first. Optional ?status= and ?limit= (max 200). */
export async function GET(request: Request) {
  const authorization = await authorizeOperator();
  if (!authorization.authorized) return operatorApiFailure(authorization);

  const db = getOrdersDb();
  if (!db) {
    return Response.json({ ok: false, code: "database_unavailable" }, { status: 503 });
  }

  const params = new URL(request.url).searchParams;
  const status = params.get("status") ?? undefined;
  if (status && !isDropshipOrderStatus(status)) {
    return Response.json(
      { ok: false, code: "invalid_input", message: "Unknown order status." },
      { status: 400 },
    );
  }
  const limitParam = params.get("limit");
  const limit = limitParam ? Number.parseInt(limitParam, 10) : undefined;

  const orders = await listDropshipOrders(db, {
    status,
    limit: Number.isFinite(limit) ? limit : undefined,
  });
  return Response.json({ ok: true, orders });
}
