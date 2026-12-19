import { getRuntimeEnv } from "@/db";
import type { D1Like } from "@/lib/license-pool";
import {
  deleteInventoryRecord,
  listInventoryRecord,
  unlistInventoryRecord,
  type InventoryActionCode,
  type InventoryActionResult,
} from "@/lib/admin-store-dashboard";
import { buildUpdatePatch } from "@/lib/admin-products";
import { authorizeOperator, operatorApiFailure } from "@/lib/operator-auth";
import { createD1InventoryStore } from "@/lib/inventory/store";
import {
  approveRecord,
  evaluatePushEligibility,
  markPushedDraft,
  rejectRecord,
  setDropshipEligibility,
  transitionRecord,
} from "@/lib/inventory/lifecycle";
import { DROPSHIP_ELIGIBILITY_VALUES, type DropshipEligibility } from "@/lib/inventory/types";
import { getMedusaAdminConfig, pushMedusaDraft } from "@/lib/inventory/medusa-admin";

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

/** Wraps the lifecycle module's throw-on-invalid-transition functions in the same result shape as list/unlist. */
async function runLifecycleAction(
  successCode: InventoryActionCode,
  action: () => Promise<unknown>,
): Promise<InventoryActionResult> {
  try {
    await action();
    return { ok: true, code: successCode, message: "Done." };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Action failed.";
    const code: InventoryActionCode = /^Unknown inventory record/i.test(message)
      ? "not_found"
      : /cannot be (approved|rejected)|cannot move|Illegal lifecycle transition/i.test(message)
        ? "invalid_transition"
        : /blocked/i.test(message)
          ? "blocked"
          : "invalid_input";
    return { ok: false, code, message };
  }
}

function isPositiveIntegerCents(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/**
 * Push gate (§7) is checked here, same as markPushedDraft checks it again
 * before writing — the Medusa call only happens if the gate already
 * passes, so a below-MAP or unapproved record never reaches Medusa at all,
 * not even as an orphaned draft.
 */
async function pushToMedusa(
  store: ReturnType<typeof createD1InventoryStore>,
  gsId: string,
  now: number,
): Promise<InventoryActionResult> {
  const record = await store.getRecord(gsId);
  if (!record) return { ok: false, code: "not_found", message: `Unknown inventory record: ${gsId}` };

  const proposals = await store.listProposals(gsId);
  const gate = evaluatePushEligibility(record, proposals);
  if (!gate.eligible) {
    // evaluatePushEligibility's blockers (e.g. "approved_price_below_map") are a
    // different string set from InventoryActionResult's InventoryBlocker union
    // (the /shop-gate reasons) — not reused here, just folded into the message.
    return { ok: false, code: "blocked", message: `Push blocked: ${gate.blockers.join(", ")}` };
  }

  const config = getMedusaAdminConfig();
  if (!config) {
    return {
      ok: false,
      code: "invalid_input",
      message: "Medusa is not configured (MEDUSA_STORE_ORIGIN / MEDUSA_ADMIN_SECRET_KEY missing).",
    };
  }

  // approvedSellingPriceCents is non-null here: evaluatePushEligibility
  // above already refused a null price (missing_approved_selling_price).
  const title = (record.gsTitle ?? "").trim() || record.sourceTitle;
  let medusaProductId: string;
  try {
    const pushed = await pushMedusaDraft(config, {
      gsId,
      title,
      description: record.gsDescription ?? record.sourceDescription,
      approvedSellingPriceCents: record.approvedSellingPriceCents as number,
      existingMedusaProductId: record.medusaProductId,
    });
    medusaProductId = pushed.medusaProductId;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Medusa push failed.";
    return { ok: false, code: "invalid_input", message };
  }

  return runLifecycleAction("pushed_draft", () =>
    markPushedDraft(store, gsId, { medusaProductId, now }),
  );
}

/**
 * POST one lifecycle step on an inventory record:
 *   { action: "advance_to_review" }                 imported -> needs_review (mechanical checks passed)
 *   { action: "approve", approvedSellingPriceCents, gsTitle?, gsDescription?, category? }
 *     needs_review -> approved (plan §4; the only writer of the selling price)
 *   { action: "reject", reason }                   -> rejected
 *   { action: "set_eligibility", value, note? }     dropship_eligible (unknown|confirmed|no)
 *   { action: "push_to_medusa" }                    approved | pushed_draft -> pushed_draft
 *     (plan §7: creates or updates a Medusa draft product; re-pushing updates
 *     the same draft, never creates a second one)
 *   { action: "list" }   approved | pushed_draft -> listed (every /shop gate re-checked)
 *   { action: "unlist" } listed -> pushed_draft (off /shop; open orders untouched)
 *   { action: "update", gsTitle?, gsDescription?, category?, dealerCostCents?,
 *     msrpCents?, mapCents?, qtyOnHand?, markStockChecked? }
 *     operator edit of the record's own fields (never the approved selling
 *     price — Approve is its only writer, plan §4)
 *
 * DELETE removes the record outright; refused while it has open orders.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authorization = await authorizeOperator();
  if (!authorization.authorized) return operatorApiFailure(authorization);

  // State-changing actions: accept only from this site's own pages, as
  // JSON, so another site can't post a form on the owner's behalf.
  const requestOrigin = request.headers.get("origin");
  const contentType = request.headers.get("content-type") ?? "";
  if (!requestOrigin || requestOrigin !== new URL(request.url).origin || !contentType.includes("application/json")) {
    return Response.json({ ok: false, code: "forbidden", message: "Request not allowed." }, { status: 403 });
  }

  const db = getInventoryDb();
  const d1 = getRuntimeEnv()?.DB;
  if (!db || !d1) {
    return Response.json({ ok: false, code: "database_unavailable" }, { status: 503 });
  }

  const { id } = await params;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = typeof body?.action === "string" ? body.action : "";
  const operator = authorization.identity.email;
  const now = Date.now();

  let result: InventoryActionResult;
  if (action === "advance_to_review") {
    const store = createD1InventoryStore(d1);
    result = await runLifecycleAction("needs_review", () =>
      transitionRecord(store, id, "needs_review", now),
    );
  } else if (action === "push_to_medusa") {
    const store = createD1InventoryStore(d1);
    result = await pushToMedusa(store, id, now);
  } else if (action === "list") {
    result = await listInventoryRecord(db, id, { now, operator });
  } else if (action === "unlist") {
    result = await unlistInventoryRecord(db, id, { now, operator });
  } else if (action === "approve") {
    const price = body?.approvedSellingPriceCents;
    if (!isPositiveIntegerCents(price)) {
      return Response.json(
        { ok: false, code: "invalid_input", message: "approvedSellingPriceCents must be a positive integer (cents)." },
        { status: 400 },
      );
    }
    const store = createD1InventoryStore(d1);
    result = await runLifecycleAction("approved", () =>
      approveRecord(store, id, {
        by: operator,
        approvedSellingPriceCents: price,
        gsTitle: typeof body?.gsTitle === "string" ? body.gsTitle : undefined,
        gsDescription: typeof body?.gsDescription === "string" ? body.gsDescription : undefined,
        category: typeof body?.category === "string" ? body.category : undefined,
        now,
      }),
    );
  } else if (action === "reject") {
    const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
    if (!reason) {
      return Response.json({ ok: false, code: "invalid_input", message: "A rejection reason is required." }, { status: 400 });
    }
    const store = createD1InventoryStore(d1);
    result = await runLifecycleAction("rejected", () => rejectRecord(store, id, { reason, now }));
  } else if (action === "update") {
    const parsed = buildUpdatePatch(body ?? {}, now);
    if ("error" in parsed) {
      return Response.json(
        { ok: false, code: "invalid_input", message: parsed.error },
        { status: 400 },
      );
    }
    const store = createD1InventoryStore(d1);
    const existing = await store.getRecord(id);
    if (!existing) {
      result = { ok: false, code: "not_found", message: "Item not found." };
    } else {
      await store.updateRecord(id, parsed.patch);
      result = { ok: true, code: "updated", message: "Saved." };
    }
  } else if (action === "set_eligibility") {
    const value = body?.value;
    if (typeof value !== "string" || !DROPSHIP_ELIGIBILITY_VALUES.includes(value as DropshipEligibility)) {
      return Response.json(
        { ok: false, code: "invalid_input", message: `value must be one of: ${DROPSHIP_ELIGIBILITY_VALUES.join(", ")}.` },
        { status: 400 },
      );
    }
    const store = createD1InventoryStore(d1);
    result = await runLifecycleAction("eligibility_set", () =>
      setDropshipEligibility(store, id, {
        value: value as DropshipEligibility,
        note: typeof body?.note === "string" ? body.note : undefined,
        now,
      }),
    );
  } else {
    return Response.json({ ok: false, code: "invalid_input", message: "Unknown action." }, { status: 400 });
  }

  if (result.ok) {
    // No per-action audit table exists; this line is the audit trail for who did what.
    console.info(`inventory ${action} (${result.code}): ${id} by ${operator}`);
  }
  return Response.json(result, { status: statusFor(result) });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authorization = await authorizeOperator();
  if (!authorization.authorized) return operatorApiFailure(authorization);

  // Same anti-CSRF posture as POST: only this site's own pages may call it.
  const requestOrigin = request.headers.get("origin");
  if (!requestOrigin || requestOrigin !== new URL(request.url).origin) {
    return Response.json({ ok: false, code: "forbidden", message: "Request not allowed." }, { status: 403 });
  }

  const db = getInventoryDb();
  if (!db) {
    return Response.json({ ok: false, code: "database_unavailable" }, { status: 503 });
  }

  const { id } = await params;
  const result = await deleteInventoryRecord(db, id, { now: Date.now() });
  if (result.ok) {
    console.info(`inventory delete (${result.code}): ${id} by ${authorization.identity.email}`);
  }
  return Response.json(result, { status: statusFor(result) });
}
