import { DatabaseSync } from "node:sqlite";

import { and, eq } from "drizzle-orm";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import { drizzle as drizzleProxy } from "drizzle-orm/sqlite-proxy";

import * as inventorySchema from "../../db/inventory-schema.ts";
import { inventoryDiffProposals, inventoryImportRuns, inventoryRecords } from "../../db/inventory-schema.ts";
import type { DiffProposal, ImportRun, InventoryRecord } from "./types.ts";

/**
 * Storage boundary for the inventory manager. The importer and lifecycle
 * modules depend only on this interface; the Drizzle implementation below
 * serves both production D1 (drizzle-orm/d1) and local/CLI/test SQLite
 * (sqlite-proxy over node:sqlite) from the one schema in db/inventory-schema.ts.
 */
export interface InventoryStore {
  getRecordBySourceKey(sourceProvider: string, sourceId: string): Promise<InventoryRecord | null>;
  getRecord(gsId: string): Promise<InventoryRecord | null>;
  listRecordsByProvider(sourceProvider: string): Promise<InventoryRecord[]>;
  listRecordsByUpc(upc: string): Promise<InventoryRecord[]>;
  insertRecord(record: InventoryRecord): Promise<void>;
  updateRecord(gsId: string, patch: Partial<InventoryRecord>): Promise<void>;
  createRun(run: ImportRun): Promise<void>;
  finishRun(runId: string, patch: Partial<ImportRun>): Promise<void>;
  getRun(runId: string): Promise<ImportRun | null>;
  addProposal(proposal: DiffProposal): Promise<void>;
  listProposals(gsId?: string): Promise<DiffProposal[]>;
  /** Feed time of the newest completed run for a provider (its start for older runs). */
  newestCompletedSourceTime(sourceProvider: string): Promise<number | null>;
}

/**
 * DDL matching db/inventory-schema.ts AND migrations/0011_inventory_manager.sql,
 * including its CHECK constraints (dropship_eligible, lifecycle state, run
 * status, proposal status) — the local store must enforce the same
 * invariants as production D1, or local imports and tests can persist data
 * production would reject. The same statements (sans IF NOT EXISTS) ship as
 * the migration for D1.
 */
export const INVENTORY_TABLE_DDL = [
  `CREATE TABLE IF NOT EXISTS inventory_records (
    gs_id TEXT PRIMARY KEY NOT NULL,
    source_provider TEXT NOT NULL,
    source_id TEXT NOT NULL,
    upc TEXT,
    source_title TEXT NOT NULL,
    source_description TEXT,
    source_url TEXT,
    source_evidence_ref TEXT NOT NULL,
    source_payload_hash TEXT NOT NULL,
    source_license_attribution TEXT NOT NULL,
    retrieved_at INTEGER NOT NULL,
    normalization_version TEXT NOT NULL,
    confidence TEXT NOT NULL,
    dealer_cost_cents INTEGER NOT NULL,
    msrp_cents INTEGER,
    map_cents INTEGER,
    currency TEXT NOT NULL DEFAULT 'USD',
    qty_on_hand INTEGER NOT NULL DEFAULT 0,
    po_eta_date TEXT,
    availability_checked_at INTEGER NOT NULL,
    dropship_eligible TEXT NOT NULL DEFAULT 'unknown' CHECK (dropship_eligible IN ('unknown', 'confirmed', 'no')),
    eligibility_note TEXT,
    eligibility_confirmed_at INTEGER,
    gs_title TEXT,
    gs_description TEXT,
    category TEXT,
    approved_selling_price_cents INTEGER,
    medusa_product_id TEXT,
    external_purchase_url TEXT,
    state TEXT NOT NULL DEFAULT 'imported' CHECK (state IN ('imported', 'needs_review', 'approved', 'pushed_draft', 'listed', 'rejected')),
    state_changed_at INTEGER NOT NULL,
    approved_by TEXT,
    approved_at INTEGER,
    rejection_reason TEXT,
    source_missing_since INTEGER,
    check_flags_json TEXT NOT NULL DEFAULT '[]'
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS inventory_records_source_key ON inventory_records (source_provider, source_id)`,
  `CREATE INDEX IF NOT EXISTS inventory_records_state ON inventory_records (state)`,
  `CREATE INDEX IF NOT EXISTS inventory_records_upc ON inventory_records (upc)`,
  `CREATE TABLE IF NOT EXISTS inventory_import_runs (
    id TEXT PRIMARY KEY NOT NULL,
    source_provider TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    rows_seen INTEGER NOT NULL DEFAULT 0,
    rows_new INTEGER NOT NULL DEFAULT 0,
    rows_changed INTEGER NOT NULL DEFAULT 0,
    rows_unchanged INTEGER NOT NULL DEFAULT 0,
    rows_missing INTEGER NOT NULL DEFAULT 0,
    rows_skipped INTEGER NOT NULL DEFAULT 0,
    proposals_created INTEGER NOT NULL DEFAULT 0,
    detail_json TEXT NOT NULL DEFAULT '{}'
  )`,
  `CREATE TABLE IF NOT EXISTS inventory_diff_proposals (
    id TEXT PRIMARY KEY NOT NULL,
    gs_id TEXT NOT NULL REFERENCES inventory_records (gs_id),
    run_id TEXT NOT NULL REFERENCES inventory_import_runs (id),
    changes_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'dismissed')),
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    resolved_by TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS inventory_diff_proposals_record ON inventory_diff_proposals (gs_id, status)`,
  `CREATE INDEX IF NOT EXISTS inventory_diff_proposals_run ON inventory_diff_proposals (run_id)`,
];

type RecordRow = typeof inventoryRecords.$inferSelect;
type RunRow = typeof inventoryImportRuns.$inferSelect;
type ProposalRow = typeof inventoryDiffProposals.$inferSelect;

function rowToRecord(row: RecordRow): InventoryRecord {
  const { checkFlagsJson, ...rest } = row;
  return {
    ...rest,
    upc: row.upc ?? null,
    sourceDescription: row.sourceDescription ?? null,
    sourceUrl: row.sourceUrl ?? null,
    msrpCents: row.msrpCents ?? null,
    mapCents: row.mapCents ?? null,
    poEtaDate: row.poEtaDate ?? null,
    dropshipEligible: row.dropshipEligible as InventoryRecord["dropshipEligible"],
    eligibilityNote: row.eligibilityNote ?? null,
    eligibilityConfirmedAt: row.eligibilityConfirmedAt ?? null,
    gsTitle: row.gsTitle ?? null,
    gsDescription: row.gsDescription ?? null,
    category: row.category ?? null,
    approvedSellingPriceCents: row.approvedSellingPriceCents ?? null,
    medusaProductId: row.medusaProductId ?? null,
    state: row.state as InventoryRecord["state"],
    approvedBy: row.approvedBy ?? null,
    approvedAt: row.approvedAt ?? null,
    sourceMissingSince: row.sourceMissingSince ?? null,
    checkFlags: JSON.parse(checkFlagsJson) as InventoryRecord["checkFlags"],
  };
}

function recordToRow(record: InventoryRecord): RecordRow {
  const { checkFlags, ...rest } = record;
  return { ...rest, checkFlagsJson: JSON.stringify(checkFlags) };
}

function rowToRun(row: RunRow): ImportRun {
  return {
    ...row,
    status: row.status as ImportRun["status"],
    finishedAt: row.finishedAt ?? null,
    detail: JSON.parse(row.detailJson) as Record<string, unknown>,
  };
}

function rowToProposal(row: ProposalRow): DiffProposal {
  return {
    ...row,
    changes: JSON.parse(row.changesJson) as DiffProposal["changes"],
    status: row.status as DiffProposal["status"],
    resolvedAt: row.resolvedAt ?? null,
    resolvedBy: row.resolvedBy ?? null,
  };
}

// The Drizzle query-builder surface is identical across the D1 and
// sqlite-proxy drivers; the store is written once against it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySqliteDb = any;

export function createInventoryStore(db: AnySqliteDb): InventoryStore {
  return {
    async getRecordBySourceKey(sourceProvider, sourceId) {
      const rows = await db
        .select()
        .from(inventoryRecords)
        .where(and(eq(inventoryRecords.sourceProvider, sourceProvider), eq(inventoryRecords.sourceId, sourceId)))
        .limit(1);
      return rows.length ? rowToRecord(rows[0] as RecordRow) : null;
    },
    async getRecord(gsId) {
      const rows = await db.select().from(inventoryRecords).where(eq(inventoryRecords.gsId, gsId)).limit(1);
      return rows.length ? rowToRecord(rows[0] as RecordRow) : null;
    },
    async listRecordsByProvider(sourceProvider) {
      const rows = await db
        .select()
        .from(inventoryRecords)
        .where(eq(inventoryRecords.sourceProvider, sourceProvider));
      return (rows as RecordRow[]).map(rowToRecord);
    },
    async listRecordsByUpc(upc) {
      const rows = await db.select().from(inventoryRecords).where(eq(inventoryRecords.upc, upc));
      return (rows as RecordRow[]).map(rowToRecord);
    },
    async insertRecord(record) {
      await db.insert(inventoryRecords).values(recordToRow(record));
    },
    async updateRecord(gsId, patch) {
      const { checkFlags, ...rest } = patch;
      const set: Record<string, unknown> = { ...rest };
      if (checkFlags !== undefined) set.checkFlagsJson = JSON.stringify(checkFlags);
      await db.update(inventoryRecords).set(set).where(eq(inventoryRecords.gsId, gsId));
    },
    async createRun(run) {
      const { detail, ...rest } = run;
      await db.insert(inventoryImportRuns).values({ ...rest, detailJson: JSON.stringify(detail) });
    },
    async finishRun(runId, patch) {
      const { detail, ...rest } = patch;
      const set: Record<string, unknown> = { ...rest };
      if (detail !== undefined) set.detailJson = JSON.stringify(detail);
      await db.update(inventoryImportRuns).set(set).where(eq(inventoryImportRuns.id, runId));
    },
    async getRun(runId) {
      const rows = await db.select().from(inventoryImportRuns).where(eq(inventoryImportRuns.id, runId)).limit(1);
      return rows.length ? rowToRun(rows[0] as RunRow) : null;
    },
    async addProposal(proposal) {
      const { changes, ...rest } = proposal;
      await db.insert(inventoryDiffProposals).values({ ...rest, changesJson: JSON.stringify(changes) });
    },
    async newestCompletedSourceTime(sourceProvider) {
      const rows = (await db
        .select()
        .from(inventoryImportRuns)
        .where(and(eq(inventoryImportRuns.sourceProvider, sourceProvider), eq(inventoryImportRuns.status, "completed")))) as RunRow[];
      let newest: number | null = null;
      for (const row of rows) {
        let at = row.startedAt;
        try {
          const seen = (JSON.parse(row.detailJson || "{}") as { sourceCheckedAt?: unknown }).sourceCheckedAt;
          if (typeof seen === "number" && Number.isFinite(seen)) at = seen;
        } catch {
          // A run with unreadable detail is dated by its start.
        }
        if (newest === null || at > newest) newest = at;
      }
      return newest;
    },
    async listProposals(gsId) {
      const query = db.select().from(inventoryDiffProposals);
      const rows = gsId
        ? await query.where(eq(inventoryDiffProposals.gsId, gsId))
        : await query;
      return (rows as ProposalRow[]).map(rowToProposal);
    },
  };
}

/** Production store over the Worker's D1 binding. */
export function createD1InventoryStore(d1: Parameters<typeof drizzleD1>[0]): InventoryStore {
  return createInventoryStore(drizzleD1(d1, { schema: inventorySchema }));
}

export interface LocalInventoryDb {
  store: InventoryStore;
  close: () => void;
}

/**
 * Local store over a SQLite file (or ":memory:") via node:sqlite — used by
 * the importer CLI and the tests. Creates the tables when missing.
 */
export function createLocalInventoryDb(filePath: string): LocalInventoryDb {
  const sqlite = new DatabaseSync(filePath);
  // SQLite does not enforce foreign keys unless asked, per connection —
  // production (the migration) turns them on, so the local store does too,
  // before any table is created or written.
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const statement of INVENTORY_TABLE_DDL) sqlite.exec(statement);
  const db = drizzleProxy(
    async (sql, params, method) => {
      const stmt = sqlite.prepare(sql);
      stmt.setReturnArrays(true);
      const bound = params as (string | number | null)[];
      if (method === "run") {
        stmt.run(...bound);
        return { rows: [] };
      }
      if (method === "get") {
        const row = stmt.get(...bound);
        return { rows: row ? [row as unknown as unknown[]] : [] };
      }
      return { rows: stmt.all(...bound) as unknown as unknown[][] };
    },
    { schema: inventorySchema },
  );
  return { store: createInventoryStore(db), close: () => sqlite.close() };
}
