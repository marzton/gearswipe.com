import { createHash } from "node:crypto";

import type { InventoryStore } from "./store.ts";
import {
  CHECK_FLAGS,
  DIFFED_FIELDS,
  type CheckFlag,
  type FieldChange,
  type ImportRun,
  type InventoryRecord,
  type NormalizedSourceRow,
} from "./types.ts";

/**
 * The import engine (plan §4–§6). Provider-agnostic: adapters emit
 * NormalizedSourceRows; this module owns dedupe, mechanical checks, run
 * records, diff proposals, and — critically — respect for record state:
 *
 * - New rows enter as `imported`. Imported ≠ listed, always.
 * - Unapproved records (`imported` / `needs_review`) are updated in place on
 *   a changed re-pull (plan §4: duplicate (provider, source_id) updates in
 *   place).
 * - Records an operator has acted on (`approved`, `pushed_draft`, `listed`,
 *   `rejected`) are NEVER mutated by an import. Changed source values land
 *   as pending diff proposals; a rejected record stays rejected; approved
 *   values stay approved values.
 * - The one change any re-import may always make is retrieval metadata
 *   (`retrieved_at`, the payload hash / evidence ref of the latest sighting,
 *   mechanical-check flags of the latest sighting). `availability_checked_at`
 *   refreshes only when the stored availability is actually current after
 *   the run — i.e. the row was unchanged, or the record was unapproved and
 *   updated in place. When a change is parked in a proposal, the stored
 *   availability was NOT refreshed, so its timestamp must not claim it was.
 * - A source row that disappears flags `source_missing_since` on the
 *   record. That is a flag for operator review, never a state change, and
 *   listed products are never auto-delisted.
 */

export function gsIdFor(sourceProvider: string, sourceId: string): string {
  const digest = createHash("sha256").update(`${sourceProvider}:${sourceId}`, "utf8").digest("hex");
  return `inv_${digest.slice(0, 24)}`;
}

/** States in which an import may update source-owned fields in place. */
const IN_PLACE_UPDATE_STATES = new Set(["imported", "needs_review"]);

export interface ImportFeedOptions {
  sourceProvider: string;
  /** Feed/export identifier recorded on the run (e.g. the feed file name). */
  sourceRef: string;
  rows: NormalizedSourceRow[];
  licenseAttribution: string;
  normalizationVersion: string;
  confidence: string;
  /** Injected clock (epoch ms) so imports are deterministic in tests. */
  now: number;
}

function mechanicalFlagsForRow(
  row: NormalizedSourceRow,
  duplicateUpc: boolean,
): CheckFlag[] {
  const flags = new Set<CheckFlag>(row.normalizationFlags);
  if (row.dealerCostCents !== null && row.dealerCostCents <= 0) {
    flags.add(CHECK_FLAGS.DEALER_COST_NONPOSITIVE);
  }
  if (row.mapCents !== null && row.msrpCents !== null && row.mapCents > row.msrpCents) {
    flags.add(CHECK_FLAGS.MAP_EXCEEDS_MSRP);
  }
  if (duplicateUpc) flags.add(CHECK_FLAGS.DUPLICATE_UPC);
  return [...flags];
}

function diffRecord(existing: InventoryRecord, row: NormalizedSourceRow): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const field of DIFFED_FIELDS) {
    const from = existing[field];
    const to = row[field];
    if (from !== to) changes.push({ field, from, to });
  }
  return changes;
}

export async function importFeed(store: InventoryStore, options: ImportFeedOptions): Promise<ImportRun> {
  const { sourceProvider, sourceRef, rows, now } = options;
  const runId = `run_${globalThis.crypto.randomUUID()}`;
  const run: ImportRun = {
    id: runId,
    sourceProvider,
    sourceRef,
    status: "running",
    startedAt: now,
    finishedAt: null,
    rowsSeen: 0,
    rowsNew: 0,
    rowsChanged: 0,
    rowsUnchanged: 0,
    rowsMissing: 0,
    rowsSkipped: 0,
    proposalsCreated: 0,
    detail: {},
  };
  await store.createRun(run);

  const flagCounts: Record<string, number> = {};
  const skipped: string[] = [];
  const seenSourceIds = new Set<string>();
  let duplicateRowsInFeed = 0;

  // UPC sightings inside this feed, for the duplicate-UPC check.
  const feedUpcCounts = new Map<string, number>();
  for (const row of rows) {
    if (row.upc) feedUpcCounts.set(row.upc, (feedUpcCounts.get(row.upc) ?? 0) + 1);
  }

  for (const row of rows) {
    run.rowsSeen += 1;
    if (seenSourceIds.has(row.sourceId)) duplicateRowsInFeed += 1;
    seenSourceIds.add(row.sourceId);

    // Fail closed: a row missing a required field is skipped, never
    // imported with invented values.
    if (row.sourceId === "" || row.sourceTitle === "" || row.dealerCostCents === null) {
      run.rowsSkipped += 1;
      skipped.push(row.sourceEvidenceRef);
      flagCounts[CHECK_FLAGS.MISSING_REQUIRED_FIELD] =
        (flagCounts[CHECK_FLAGS.MISSING_REQUIRED_FIELD] ?? 0) + 1;
      continue;
    }

    let duplicateUpc = (feedUpcCounts.get(row.upc ?? "") ?? 0) > 1;
    if (!duplicateUpc && row.upc) {
      const sameUpc = await store.listRecordsByUpc(row.upc);
      duplicateUpc = sameUpc.some(
        (r) => !(r.sourceProvider === sourceProvider && r.sourceId === row.sourceId),
      );
    }
    const flags = mechanicalFlagsForRow(row, duplicateUpc);
    for (const flag of flags) flagCounts[flag] = (flagCounts[flag] ?? 0) + 1;

    const existing = await store.getRecordBySourceKey(sourceProvider, row.sourceId);
    if (!existing) {
      const record: InventoryRecord = {
        gsId: gsIdFor(sourceProvider, row.sourceId),
        sourceProvider,
        sourceId: row.sourceId,
        upc: row.upc,
        sourceTitle: row.sourceTitle,
        sourceDescription: row.sourceDescription,
        sourceUrl: row.sourceUrl,
        sourceEvidenceRef: row.sourceEvidenceRef,
        sourcePayloadHash: row.sourcePayloadHash,
        sourceLicenseAttribution: options.licenseAttribution,
        retrievedAt: now,
        normalizationVersion: options.normalizationVersion,
        confidence: options.confidence,
        dealerCostCents: row.dealerCostCents,
        msrpCents: row.msrpCents,
        mapCents: row.mapCents,
        currency: row.currency,
        qtyOnHand: row.qtyOnHand,
        poEtaDate: row.poEtaDate,
        availabilityCheckedAt: now,
        dropshipEligible: "unknown",
        eligibilityNote: null,
        eligibilityConfirmedAt: null,
        gsTitle: null,
        gsDescription: null,
        category: null,
        approvedSellingPriceCents: null,
        medusaProductId: null,
        state: "imported",
        stateChangedAt: now,
        approvedBy: null,
        approvedAt: null,
        rejectionReason: null,
        sourceMissingSince: null,
        checkFlags: flags,
      };
      await store.insertRecord(record);
      run.rowsNew += 1;
      continue;
    }

    const changes = diffRecord(existing, row);
    // Retrieval-metadata refresh: the one change an import may always make.
    const patch: Partial<InventoryRecord> = {
      sourcePayloadHash: row.sourcePayloadHash,
      sourceEvidenceRef: row.sourceEvidenceRef,
      retrievedAt: now,
      checkFlags: flags,
    };
    if (existing.sourceMissingSince !== null) patch.sourceMissingSince = null;

    if (changes.length === 0) {
      patch.availabilityCheckedAt = now;
      await store.updateRecord(existing.gsId, patch);
      run.rowsUnchanged += 1;
      continue;
    }

    run.rowsChanged += 1;
    if (IN_PLACE_UPDATE_STATES.has(existing.state)) {
      for (const change of changes) {
        (patch as Record<string, unknown>)[change.field] = change.to;
      }
      patch.availabilityCheckedAt = now;
      await store.updateRecord(existing.gsId, patch);
    } else {
      // Operator-acted record: file the change as a pending proposal and
      // leave every stored value — approved or rejected — exactly as it was.
      await store.addProposal({
        id: `prop_${globalThis.crypto.randomUUID()}`,
        gsId: existing.gsId,
        runId,
        changes,
        status: "pending",
        createdAt: now,
        resolvedAt: null,
        resolvedBy: null,
      });
      run.proposalsCreated += 1;
      await store.updateRecord(existing.gsId, patch);
    }
  }

  // Rows that disappeared from the feed: flag, never a state change.
  const allRecords = await store.listRecordsByProvider(sourceProvider);
  for (const record of allRecords) {
    if (!seenSourceIds.has(record.sourceId) && record.sourceMissingSince === null) {
      await store.updateRecord(record.gsId, { sourceMissingSince: now });
      run.rowsMissing += 1;
    }
  }

  run.status = "completed";
  run.finishedAt = now;
  run.detail = { flagCounts, skipped, duplicateRowsInFeed };
  await store.finishRun(runId, run);
  const finished = await store.getRun(runId);
  return finished ?? run;
}
