import { getRuntimeEnv } from "@/db";
import type { D1Like } from "@/lib/license-pool";
import {
  listInventoryRecord,
  unlistInventoryRecord,
  type InventoryActionResult,
} from "@/lib/admin-store-dashboard";
import { authorizeOperator, operatorApiFailure } from "@/lib/operator-auth";

export const runtime = "edge";

function getInventoryDb(): D1Like | null {
  return (getRuntimeEnv()?.DB as unknown as D1Like | undefined) ?? null;
}

function statusFor(result: InventoryActionResult): number {
  if (result.ok) return 200;
  switch (result.code) {
    case "not_found":
      return 404;
    case "invalid_transition":
    case "blocked":
      return 409;
    default:
      return 400;
  }
}

/**
 * POST one listing step on an inventory record:
 *   { action: "list" }   approved | pushed_draft -> listed (every /shop gate re-checked)
 *   { action: "unlist" } listed -> pushed_draft (off /shop; open orders untouched)
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authorization = await authorizeOperator();
  if (!authorization.authorized) return operatorApiFailure(authorization);

  // Listing changes what buyers can pay for: accept it only from this site's
  // own pages, as JSON, so another site can't post a form on the owner's behalf.
  const requestOrigin = request.headers.get("origin");
  const contentType = request.headers.get("content-type") ?? "";
  if (!requestOrigin || requestOrigin !== new URL(request.url).origin || !contentType.includes("application/json")) {
    return Response.json({ ok: false, code: "forbidden", message: "Request not allowed." }, { status: 403 });
  }

  const db = getInventoryDb();
  if (!db) {
    return Response.json({ ok: false, code: "database_unavailable" }, { status: 503 });
  }

  const { id } = await params;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = typeof body?.action === "string" ? body.action : "";
  const operator = authorization.identity.email;
  const now = Date.now();

  let result: InventoryActionResult;
  if (action === "list") {
    result = await listInventoryRecord(db, id, { now, operator });
  } else if (action === "unlist") {
    result = await unlistInventoryRecord(db, id, { now, operator });
  } else {
    return Response.json({ ok: false, code: "invalid_input", message: "Unknown action." }, { status: 400 });
  }

  if (result.ok) {
    // No listed_by column exists; this line is the audit trail for who listed or unlisted.
    console.info(`inventory ${result.code}: ${id} by ${operator}`);
  }
  return Response.json(result, { status: statusFor(result) });
}
