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
 *   the normalization version that produced the latest sighting,
 *   mechanical-check flags of the latest sighting). `availability_checked_at`
 *   refreshes only when the stored availability is actually current after
 *   the run — i.e. the row was unchanged, or the record was unapproved and
 *   updated in place. When a change is parked in a proposal, the stored
 *   availability was NOT refreshed, so its timestamp must not claim it was.
 * - A source row that disappears flags `source_missing_since` on the
 *   record. That is a flag for operator review, never a state change, and
 *   listed products are never auto-delisted.
 * - A source ID repeated inside one feed is processed once — the first
 *   occurrence wins; later occurrences are counted and skipped, never
 *   allowed to silently overwrite the first or diff against it.
 * - Re-importing the same changed feed does not stack duplicate pending
 *   proposals: because a parked change leaves stored values untouched, the
 *   identical feed diffs identically on every run, so an exact pending
 *   proposal (same record, same field/from/to set) is filed once and
 *   counted as deduped thereafter. A genuinely different change still
 *   files. Only *pending* proposals dedupe — a dismissed proposal was
 *   adjudicated, and the still-differing feed re-files it for a fresh
 *   decision.
 * - Failure semantics: any error after the run is created finalizes the
 *   run as `failed` (progress counts plus the error) before the error
 *   propagates — a run is never stranded at `running`. Writes committed
 *   before the failure stay (each one is state-respecting), and retrying
 *   the same feed is safe: every row re-diffs against current state, so
 *   already-applied rows reconcile as unchanged.
 * - Existing records are preloaded and indexed once per run; the row loop
 *   performs no per-row store lookups.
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
  /**
   * When the source data was true (e.g. a feed's own generation time). Used
   * only for `availabilityCheckedAt`; retrieval and audit times stay `now`.
   * Defaults to `now`.
   */
  checkedAt?: number;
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

/**
 * Identity of a pending proposal for dedupe: the record plus its exact
 * field/from/to set, order-insensitive. Two proposals are duplicates only
 * when every change matches — a different `to` value is a new proposal.
 */
function pendingProposalKey(gsId: string, changes: FieldChange[]): string {
  const canonical = changes
    .map((c) => [c.field, c.from, c.to] as const)
    .sort((a, b) => a[0].localeCompare(b[0]));
  return `${gsId}\n${JSON.stringify(canonical)}`;
}

export async function importFeed(store: InventoryStore, options: ImportFeedOptions): Promise<ImportRun> {
  const { sourceProvider, sourceRef, rows, now } = options;
  const checkedAt = options.checkedAt ?? now;
  // A newer file (full import or stock refresh) was already applied. Anything
  // it found, such as a parked cost rise or a row gone missing, is newer than
  // this file, so this file must not renew stock checks or clear markers.
  const newest = await store.newestCompletedSourceTime(sourceProvider);
  if (newest !== null && newest > checkedAt) {
    throw new Error(
      `A newer ${sourceProvider} file (${new Date(newest).toISOString()}) was already applied; ` +
        `this one is from ${new Date(checkedAt).toISOString()}, so nothing was imported.`,
    );
  }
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
  let olderThanStored = 0;
  const seenSourceIds = new Set<string>();
  let duplicateRowsInFeed = 0;
  let proposalsDeduped = 0;
  // Keys of proposals already pending, loaded lazily on the first
  // proposal-filing row (most runs file none) and kept current as this
  // run files new ones — one extra store read per run at most, never
  // per-row.
  let pendingProposalKeys: Set<string> | null = null;

  try {
    // Preload the provider's existing records once and index them by
    // source ID and UPC. The row loop below performs no per-row store
    // lookups — against the D1-backed store, a ~2,200-row feed would
    // otherwise cost thousands of sequential round trips.
    const existingRecords = await store.listRecordsByProvider(sourceProvider);
    const existingBySourceId = new Map(existingRecords.map((r) => [r.sourceId, r]));
    const recordsByUpc = new Map<string, InventoryRecord[]>();
    const indexByUpc = (record: InventoryRecord) => {
      if (!record.upc) return;
      const list = recordsByUpc.get(record.upc);
      if (list) list.push(record);
      else recordsByUpc.set(record.upc, [record]);
    };
    for (const record of existingRecords) indexByUpc(record);
    // Pre-existing records plus any this run inserts — the set the
    // missing-row pass at the end reasons about.
    const knownRecords: InventoryRecord[] = [...existingRecords];

    // UPC sightings inside this feed, for the duplicate-UPC check.
    const feedUpcCounts = new Map<string, number>();
    for (const row of rows) {
      if (row.upc) feedUpcCounts.set(row.upc, (feedUpcCounts.get(row.upc) ?? 0) + 1);
    }

    for (const row of rows) {
      run.rowsSeen += 1;

      // A source ID repeated inside one feed: the first occurrence wins
      // and later occurrences are skipped, deterministically. Processing
      // both would let the later row silently overwrite the earlier one
      // for an unapproved record, or file a proposal against an arbitrary
      // occurrence for an acted-on one.
      if (row.sourceId !== "" && seenSourceIds.has(row.sourceId)) {
        duplicateRowsInFeed += 1;
        run.rowsSkipped += 1;
        skipped.push(row.sourceEvidenceRef);
        continue;
      }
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
        const sameUpc = recordsByUpc.get(row.upc) ?? [];
        duplicateUpc = sameUpc.some((r) => r.sourceId !== row.sourceId);
      }
      const flags = mechanicalFlagsForRow(row, duplicateUpc);
      for (const flag of flags) flagCounts[flag] = (flagCounts[flag] ?? 0) + 1;

      const existing = existingBySourceId.get(row.sourceId) ?? null;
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
          availabilityCheckedAt: checkedAt,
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
        existingBySourceId.set(record.sourceId, record);
        indexByUpc(record);
        knownRecords.push(record);
        run.rowsNew += 1;
        continue;
      }

      // A newer file already found this row missing from Petra's list. This
      // older file can't re-date its stock check or change it.
      if (existing.sourceMissingSince != null && existing.sourceMissingSince >= checkedAt) {
        run.rowsSkipped += 1;
        skipped.push(row.sourceEvidenceRef);
        olderThanStored += 1;
        continue;
      }
      const changes = diffRecord(existing, row);
      // A file older than the stored stock check can't change the record: its
      // values would sit under the newer check time and pass checkout as
      // fresh. Nor is it filed for review, since it is already superseded.
      if (
        changes.length > 0 &&
        existing.availabilityCheckedAt != null &&
        existing.availabilityCheckedAt > checkedAt
      ) {
        run.rowsSkipped += 1;
        skipped.push(row.sourceEvidenceRef);
        olderThanStored += 1;
        continue;
      }
      // Retrieval-metadata refresh: the one change an import may always make.
      const patch: Partial<InventoryRecord> = {
        sourcePayloadHash: row.sourcePayloadHash,
        sourceEvidenceRef: row.sourceEvidenceRef,
        retrievedAt: now,
        normalizationVersion: options.normalizationVersion,
        checkFlags: flags,
      };
      // Only a file newer than the one that marked the row missing may clear
      // the marker; an older file must not revive a row a newer file dropped.
      if (existing.sourceMissingSince !== null && existing.sourceMissingSince < checkedAt) {
        patch.sourceMissingSince = null;
      }

      if (changes.length === 0) {
        // Never move a stock check backwards: an older file can't undo a
        // newer check (the stock refresh keeps the same ordering).
        if (existing.availabilityCheckedAt == null || existing.availabilityCheckedAt < checkedAt) {
          patch.availabilityCheckedAt = checkedAt;
        }
        await store.updateRecord(existing.gsId, patch);
        run.rowsUnchanged += 1;
        continue;
      }

      run.rowsChanged += 1;
      if (IN_PLACE_UPDATE_STATES.has(existing.state)) {
        for (const change of changes) {
          (patch as Record<string, unknown>)[change.field] = change.to;
        }
        // Never move a stock check backwards: an older file can't undo a
        // newer check (the stock refresh keeps the same ordering).
        if (existing.availabilityCheckedAt == null || existing.availabilityCheckedAt < checkedAt) {
          patch.availabilityCheckedAt = checkedAt;
        }
        await store.updateRecord(existing.gsId, patch);
      } else {
        // Operator-acted record: file the change as a pending proposal and
        // leave every stored value — approved or rejected — exactly as it was.
        // The identical change already pending is not filed twice: stored
        // values did not move, so every re-import of this feed would
        // otherwise stack another copy for the operator to adjudicate.
        if (pendingProposalKeys === null) {
          pendingProposalKeys = new Set(
            (await store.listProposals())
              .filter((p) => p.status === "pending")
              .map((p) => pendingProposalKey(p.gsId, p.changes)),
          );
        }
        const key = pendingProposalKey(existing.gsId, changes);
        if (pendingProposalKeys.has(key)) {
          proposalsDeduped += 1;
        } else {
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
          pendingProposalKeys.add(key);
          run.proposalsCreated += 1;
        }
        await store.updateRecord(existing.gsId, patch);
      }
    }

    // Rows that disappeared from the feed: flag, never a state change.
    for (const record of knownRecords) {
      // The marker carries the file's own time, so it orders against later
      // files the same way stock checks do. An older file can't mark a row
      // missing that a newer file already saw.
      if (
        !seenSourceIds.has(record.sourceId) &&
        record.sourceMissingSince === null &&
        (record.availabilityCheckedAt == null || record.availabilityCheckedAt < checkedAt)
      ) {
        await store.updateRecord(record.gsId, { sourceMissingSince: checkedAt });
        run.rowsMissing += 1;
      }
    }

    run.status = "completed";
    run.finishedAt = now;
    // sourceCheckedAt: when the feed's data was true. The stock refresh
    // compares pending proposals by this, not by when the import ran.
    run.detail = { flagCounts, skipped, duplicateRowsInFeed, proposalsDeduped, olderThanStored, sourceCheckedAt: checkedAt };
    await store.finishRun(runId, run);
  } catch (error) {
    // Never strand a run at "running": record it failed — with the
    // progress counts and the error — then rethrow so the caller sees the
    // failure. Writes committed before the failure stay (each one is
    // state-respecting), and a retry of the same feed is safe because
    // every row re-diffs against current state.
    run.status = "failed";
    run.finishedAt = now;
    run.detail = {
      flagCounts,
      skipped,
      duplicateRowsInFeed,
      proposalsDeduped,
      sourceCheckedAt: checkedAt,
      error: error instanceof Error ? error.message : String(error),
    };
    try {
      await store.finishRun(runId, run);
    } catch {
      // Even the failure record could not be written; the original error
      // is the one the caller needs.
    }
    throw error;
  }
  const finished = await store.getRun(runId);
  return finished ?? run;
}
