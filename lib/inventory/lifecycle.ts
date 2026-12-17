import type { InventoryStore } from "./store.ts";
import {
  FRESHNESS_WINDOW_MS,
  type DiffProposal,
  type DropshipEligibility,
  type InventoryRecord,
  type InventoryState,
} from "./types.ts";

/**
 * Lifecycle and operator actions (plan §4, §7). The states exist at the data
 * layer from Phase 0; the review UI is Phase 1. Every transition is an
 * explicit operator action — the importer never calls any of this.
 *
 * Hard rules encoded here:
 * - A record with no source_evidence_ref cannot leave `imported`.
 * - approved_selling_price_cents is set only inside approveRecord, from an
 *   explicit operator-supplied value — never computed from source fields.
 * - Push eligibility (plan §7) fails closed: not approved, dropship not
 *   confirmed, no approved price, or an approved price below MAP each block
 *   independently — MAP meaning the stored MAP *and* any higher MAP parked
 *   in a pending diff proposal, since a feed that already raised MAP must
 *   not slip a below-MAP listing through while the proposal waits for the
 *   operator. Phase 0 has no Medusa client; the gate lives in the model
 *   so markPushedDraft (and the pushed_draft → listed transition) cannot
 *   bypass it.
 */

const TRANSITIONS: Record<InventoryState, InventoryState[]> = {
  imported: ["needs_review", "rejected"],
  needs_review: ["approved", "rejected"],
  // The store dashboard may list an approved item directly once it passes
  // every sale gate (lib/admin-store-dashboard.ts listInventoryRecord).
  approved: ["pushed_draft", "listed", "rejected"],
  pushed_draft: ["listed", "rejected"],
  // Unlisting is a pause, not a rejection: the record goes back to
  // pushed_draft (off /shop) and can be listed again once it passes the
  // gates. Orders already taken are untouched (lib/admin-store-dashboard.ts).
  listed: ["pushed_draft"],
  rejected: ["needs_review"], // explicit un-reject only; imports never do this
};

export function canTransition(from: InventoryState, to: InventoryState): boolean {
  return TRANSITIONS[from].includes(to);
}

function assertEvidenceRef(record: InventoryRecord, to: InventoryState): void {
  if (record.state === "imported" && to !== "imported" && record.sourceEvidenceRef.trim() === "") {
    throw new Error(
      `Record ${record.gsId} has no source_evidence_ref and cannot leave 'imported' (plan §3).`,
    );
  }
}

async function loadRecord(store: InventoryStore, gsId: string): Promise<InventoryRecord> {
  const record = await store.getRecord(gsId);
  if (!record) throw new Error(`Unknown inventory record: ${gsId}`);
  return record;
}

/**
 * Generic guarded transition for the simple edges (imported → needs_review,
 * pushed_draft → listed, un-reject). listed → pushed_draft (unlist) goes
 * through unlistInventoryRecord in lib/admin-store-dashboard.ts.
 */
export async function transitionRecord(
  store: InventoryStore,
  gsId: string,
  to: InventoryState,
  now: number,
): Promise<InventoryRecord> {
  const record = await loadRecord(store, gsId);
  if (to === "approved" || to === "pushed_draft" || to === "rejected") {
    throw new Error(`Use the dedicated action for the '${to}' transition (approveRecord / markPushedDraft / rejectRecord).`);
  }
  if (!canTransition(record.state, to)) {
    throw new Error(`Illegal lifecycle transition: ${record.state} → ${to} for record ${gsId}.`);
  }
  assertEvidenceRef(record, to);
  if (to === "listed") {
    // Listing is the moment a price becomes public, so it re-checks the
    // full §7 gate — including a MAP raise parked in a pending proposal
    // since the push. A record that was pushable when pushed is not
    // automatically listable forever.
    const gate = evaluatePushEligibility(record, await store.listProposals(gsId));
    if (!gate.eligible) {
      throw new Error(`Listing blocked for record ${gsId}: ${gate.blockers.join(", ")}`);
    }
  }
  const patch: Partial<InventoryRecord> = { state: to, stateChangedAt: now };
  if (record.state === "rejected" && to === "needs_review") patch.rejectionReason = null;
  await store.updateRecord(gsId, patch);
  return (await store.getRecord(gsId)) as InventoryRecord;
}

export interface ApproveOptions {
  by: string;
  /** The operator's selling price. The only writer of approved_selling_price_cents anywhere in the system. */
  approvedSellingPriceCents: number;
  gsTitle?: string;
  gsDescription?: string;
  category?: string;
  now: number;
}

export async function approveRecord(
  store: InventoryStore,
  gsId: string,
  options: ApproveOptions,
): Promise<InventoryRecord> {
  const record = await loadRecord(store, gsId);
  if (!canTransition(record.state, "approved")) {
    throw new Error(`Record ${gsId} cannot be approved from state '${record.state}'.`);
  }
  assertEvidenceRef(record, "approved");
  if (!Number.isInteger(options.approvedSellingPriceCents) || options.approvedSellingPriceCents <= 0) {
    throw new Error("Approval requires an explicit positive approvedSellingPriceCents set by the operator.");
  }
  const patch: Partial<InventoryRecord> = {
    state: "approved",
    stateChangedAt: options.now,
    approvedBy: options.by,
    approvedAt: options.now,
    approvedSellingPriceCents: options.approvedSellingPriceCents,
  };
  if (options.gsTitle !== undefined) patch.gsTitle = options.gsTitle;
  if (options.gsDescription !== undefined) patch.gsDescription = options.gsDescription;
  if (options.category !== undefined) patch.category = options.category;
  await store.updateRecord(gsId, patch);
  return (await store.getRecord(gsId)) as InventoryRecord;
}

export async function rejectRecord(
  store: InventoryStore,
  gsId: string,
  options: { reason: string; now: number },
): Promise<InventoryRecord> {
  const record = await loadRecord(store, gsId);
  if (!canTransition(record.state, "rejected")) {
    throw new Error(`Record ${gsId} cannot be rejected from state '${record.state}'.`);
  }
  // The evidence guard covers EVERY exit from `imported`, rejection
  // included: without it, a no-evidence record could leave `imported` here
  // and later be un-rejected and approved, bypassing the invariant.
  assertEvidenceRef(record, "rejected");
  await store.updateRecord(gsId, {
    state: "rejected",
    stateChangedAt: options.now,
    rejectionReason: options.reason,
  });
  return (await store.getRecord(gsId)) as InventoryRecord;
}

/** Operator-set dropship eligibility (plan §3): no feed carries this; it comes from supplier confirmation only. */
export async function setDropshipEligibility(
  store: InventoryStore,
  gsId: string,
  options: { value: DropshipEligibility; note?: string; now: number },
): Promise<InventoryRecord> {
  await loadRecord(store, gsId);
  const patch: Partial<InventoryRecord> = {
    dropshipEligible: options.value,
    eligibilityConfirmedAt: options.value === "confirmed" ? options.now : null,
  };
  if (options.note !== undefined) patch.eligibilityNote = options.note;
  await store.updateRecord(gsId, patch);
  return (await store.getRecord(gsId)) as InventoryRecord;
}

export interface PushEligibility {
  eligible: boolean;
  blockers: string[];
}

/**
 * The plan §7 push gate, evaluated against the record and its diff
 * proposals. A record with no approved selling price cannot be pushed; an
 * approved price below MAP blocks the push. Prices are read from
 * approved_selling_price_cents and no other field.
 *
 * MAP is checked twice: against the stored map_cents, and against the
 * highest MAP any *pending* proposal would set. A changed feed parks its
 * MAP raise in a proposal and leaves the stored MAP untouched, so reading
 * the stored value alone would pass a price the supplier has already
 * raised MAP above. Resolved proposals (accepted/dismissed) do not block:
 * accepted values land in the stored record, dismissed ones were
 * adjudicated by the operator. Callers that can reach the store
 * (markPushedDraft, the listed transition) must pass the record's
 * proposals; the parameter defaults to none only for pure record checks.
 */
export function evaluatePushEligibility(
  record: InventoryRecord,
  proposals: readonly DiffProposal[] = [],
): PushEligibility {
  const blockers: string[] = [];
  if (record.state !== "approved" && record.state !== "pushed_draft") {
    blockers.push(`state_not_approved:${record.state}`);
  }
  if (record.dropshipEligible !== "confirmed") {
    blockers.push(`dropship_not_confirmed:${record.dropshipEligible}`);
  }
  if (record.approvedSellingPriceCents === null) {
    blockers.push("missing_approved_selling_price");
  } else {
    if (record.mapCents !== null && record.approvedSellingPriceCents < record.mapCents) {
      blockers.push("approved_price_below_map");
    }
    let pendingMapCents: number | null = null;
    for (const proposal of proposals) {
      if (proposal.gsId !== record.gsId || proposal.status !== "pending") continue;
      for (const change of proposal.changes) {
        if (change.field === "mapCents" && typeof change.to === "number") {
          pendingMapCents =
            pendingMapCents === null ? change.to : Math.max(pendingMapCents, change.to);
        }
      }
    }
    if (pendingMapCents !== null && record.approvedSellingPriceCents < pendingMapCents) {
      blockers.push("approved_price_below_pending_map");
    }
  }
  if (record.sourceEvidenceRef.trim() === "") blockers.push("missing_source_evidence_ref");
  return { eligible: blockers.length === 0, blockers };
}

/**
 * Data-layer half of the push (the Medusa draft creation itself is Phase 2):
 * refuses unless the §7 gate passes, then records the draft id. Re-pushing
 * an already-pushed record updates the same draft id — never duplicates.
 */
export async function markPushedDraft(
  store: InventoryStore,
  gsId: string,
  options: { medusaProductId: string; now: number },
): Promise<InventoryRecord> {
  const record = await loadRecord(store, gsId);
  const gate = evaluatePushEligibility(record, await store.listProposals(gsId));
  if (!gate.eligible) {
    throw new Error(`Push blocked for record ${gsId}: ${gate.blockers.join(", ")}`);
  }
  if (!canTransition(record.state, "pushed_draft") && record.state !== "pushed_draft") {
    throw new Error(`Record ${gsId} cannot move to 'pushed_draft' from '${record.state}'.`);
  }
  // Idempotent retries carry the SAME draft id. A different id on an
  // already-pushed record would silently orphan the existing Medusa draft
  // and re-point the record at a new one — refuse the replacement.
  if (
    record.state === "pushed_draft" &&
    record.medusaProductId !== null &&
    record.medusaProductId !== options.medusaProductId
  ) {
    throw new Error(
      `Record ${gsId} is already linked to Medusa draft ${record.medusaProductId}; refusing to replace it with ${options.medusaProductId}. Retry with the same id, or resolve the existing draft first.`,
    );
  }
  await store.updateRecord(gsId, {
    state: "pushed_draft",
    stateChangedAt: record.state === "pushed_draft" ? record.stateChangedAt : options.now,
    medusaProductId: options.medusaProductId,
  });
  return (await store.getRecord(gsId)) as InventoryRecord;
}

/**
 * Staleness is a derived dimension, never a lifecycle state (plan §4): a
 * record is stale for purchasing decisions when its availability was last
 * checked more than the freshness window (7 days) ago. It can be `approved`
 * and stale at once; the two facts are independent.
 */
export function isStale(record: InventoryRecord, now: number): boolean {
  return now - record.availabilityCheckedAt > FRESHNESS_WINDOW_MS;
}
