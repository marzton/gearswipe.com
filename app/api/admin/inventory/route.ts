import { getRuntimeEnv } from "@/db";
import { authorizeOperator, operatorApiFailure } from "@/lib/operator-auth";
import { createD1InventoryStore } from "@/lib/inventory/store";
import {
  MANUAL_SOURCE_PROVIDER,
  buildManualRecord,
  parseManualProductInput,
} from "@/lib/admin-products";

export const runtime = "edge";

/**
 * The importer's gsIdFor digest scheme (inv_ + first 24 hex of
 * sha256("<provider>:<sourceId>")), computed with WebCrypto because this
 * route runs on the edge runtime where node:crypto isn't available. Same
 * input, same id: re-adding a SKU the operator already added resolves to
 * the existing record instead of a duplicate.
 */
async function manualGsId(sourceId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${MANUAL_SOURCE_PROVIDER}:${sourceId}`),
  );
  const hex = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `inv_${hex.slice(0, 24)}`;
}

/**
 * POST: add a product by hand. Body:
 *   { sourceId, title, description?, upc?, dealerCostCents, msrpCents?,
 *     mapCents?, qtyOnHand? }
 * The record enters the pipeline as `imported` under the "manual" provider
 * (see buildManualRecord) and flows through review → approve → list like
 * any feed import.
 */
export async function POST(request: Request) {
  const authorization = await authorizeOperator();
  if (!authorization.authorized) return operatorApiFailure(authorization);

  const requestOrigin = request.headers.get("origin");
  const contentType = request.headers.get("content-type") ?? "";
  if (!requestOrigin || requestOrigin !== new URL(request.url).origin || !contentType.includes("application/json")) {
    return Response.json({ ok: false, code: "forbidden", message: "Request not allowed." }, { status: 403 });
  }

  const d1 = getRuntimeEnv()?.DB;
  if (!d1) {
    return Response.json({ ok: false, code: "database_unavailable" }, { status: 503 });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) {
    return Response.json({ ok: false, code: "invalid_input", message: "A JSON body is required." }, { status: 400 });
  }
  const parsed = parseManualProductInput(body);
  if ("error" in parsed) {
    return Response.json({ ok: false, code: "invalid_input", message: parsed.error }, { status: 400 });
  }

  const store = createD1InventoryStore(d1);
  const existing = await store.getRecordBySourceKey(MANUAL_SOURCE_PROVIDER, parsed.input.sourceId);
  if (existing) {
    return Response.json(
      {
        ok: false,
        code: "invalid_input",
        message: `SKU ${parsed.input.sourceId} is already in Products (added by hand earlier). Edit that record instead.`,
      },
      { status: 409 },
    );
  }

  const now = Date.now();
  const record = buildManualRecord(parsed.input, await manualGsId(parsed.input.sourceId), now);
  await store.insertRecord(record);
  console.info(`inventory create (manual): ${record.gsId} by ${authorization.identity.email}`);
  return Response.json({ ok: true, code: "created", gsId: record.gsId }, { status: 201 });
}
