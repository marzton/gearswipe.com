import { getRuntimeEnv } from "@/db";
import { authorizeOperator, operatorApiFailure } from "@/lib/operator-auth";
import type { D1Like } from "@/lib/license-pool";
import {
  listOrdersNeedingOwner,
  loadInventoryRows,
  loadSalesSummary,
} from "@/lib/admin-store-dashboard";
import { buildAdminOverview } from "@/lib/admin-overview";

/**
 * The /admin home overview as JSON. Every number comes from the same D1
 * reads /admin/store runs (lib/admin-store-dashboard); this route only
 * reshapes them for the dashboard's at-a-glance panels.
 */
export async function GET() {
  const authorization = await authorizeOperator();
  if (!authorization.authorized) return operatorApiFailure(authorization);

  const db = (getRuntimeEnv()?.DB as unknown as D1Like | undefined) ?? null;
  if (!db) {
    return Response.json(
      { error: "The store database isn't available in this environment." },
      { status: 503 },
    );
  }

  try {
    const now = Date.now();
    const [summary, waiting, inventory] = await Promise.all([
      loadSalesSummary(db, { now }),
listOrdersNeedingOwner(db, { livemodeOnly: true, limit: 5 }),
      loadInventoryRows(db, { now }),
    ]);
    return Response.json(buildAdminOverview(summary, waiting, inventory, now));
  } catch (error) {
    console.error("Admin overview GET error:", error);
    return Response.json({ error: "Failed to load the store overview" }, { status: 500 });
  }
}
