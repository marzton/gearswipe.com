import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parseCsv } from "../lib/inventory/csv.ts";
import { gsIdFor, importFeed } from "../lib/inventory/importer.ts";
import {
  approveRecord,
  evaluatePushEligibility,
  isStale,
  markPushedDraft,
  rejectRecord,
  setDropshipEligibility,
  transitionRecord,
} from "../lib/inventory/lifecycle.ts";
import {
  PETRA_CONFIDENCE,
  PETRA_LICENSE_ATTRIBUTION,
  PETRA_NORMALIZATION_VERSION,
  PETRA_PROVIDER,
  normalizePoEtaDate,
  normalizeUpc,
  parseMoneyToCents,
  parsePetraFeed,
} from "../lib/inventory/petra.ts";
import { createLocalInventoryDb } from "../lib/inventory/store.ts";
import { FRESHNESS_WINDOW_MS } from "../lib/inventory/types.ts";

// The real Dec 10, 2026 Petra dealer feed (2,167 rows) is the reference
// fixture, per docs/INVENTORY-MANAGER-PLAN.md §5/§9. Expected counts below
// were computed independently from the raw file and cross-checked against
// the Dec 10 feed analysis (2,167 rows; 1,827 with stock on hand).
const FEED_REF = "petra-prodlist-2026-12-10.csv";
const feedText = new TextDecoder("windows-1252").decode(
  readFileSync(new URL("./fixtures/petra-prodlist-2026-12-10.csv", import.meta.url)),
);
const feed = parsePetraFeed(feedText, FEED_REF);

const T0 = 1_765_000_000_000;
const T1 = T0 + 60_000;
const T2 = T0 + 120_000;

function importOptions(rows, now) {
  return {
    sourceProvider: PETRA_PROVIDER,
    sourceRef: FEED_REF,
    rows,
    licenseAttribution: PETRA_LICENSE_ATTRIBUTION,
    normalizationVersion: PETRA_NORMALIZATION_VERSION,
    confidence: PETRA_CONFIDENCE,
    now,
  };
}

function freshStore() {
  return createLocalInventoryDb(":memory:");
}

test("acceptance 1: importing the real Dec 10 Petra feed produces the expected records and flag counts", async () => {
  const { store, close } = freshStore();
  try {
    const run = await importFeed(store, importOptions(feed.rows, T0));
    assert.equal(run.status, "completed");
    assert.equal(run.rowsSeen, 2167);
    assert.equal(run.rowsNew, 2167);
    assert.equal(run.rowsChanged, 0);
    assert.equal(run.rowsUnchanged, 0);
    assert.equal(run.rowsSkipped, 0);
    assert.equal(run.proposalsCreated, 0);

    const records = await store.listRecordsByProvider(PETRA_PROVIDER);
    assert.equal(records.length, 2167);
    // Matches the Dec 10 feed analysis exactly.
    assert.equal(records.filter((r) => r.qtyOnHand > 0).length, 1827);
    // MAP of 0.00 in the feed means "no MAP published": 2,167 - 1,641 = 526 carry a MAP.
    assert.equal(records.filter((r) => r.mapCents !== null).length, 526);

    // Flag counts computed independently from the raw feed.
    const flagCounts = run.detail.flagCounts;
    assert.equal(flagCounts.map_exceeds_msrp, 6);
    assert.equal(flagCounts.upc_missing, 7);
    assert.equal(flagCounts.upc_invalid_format, 24); // the feed's literal "NONE" UPCs
    assert.equal(flagCounts.duplicate_upc ?? 0, 0);
    assert.equal(flagCounts.dealer_cost_nonpositive ?? 0, 0);
    assert.equal(flagCounts.missing_required_field ?? 0, 0);

    for (const record of records) {
      // Imported != listed, and the importer never writes GearSwipe or operator fields.
      assert.equal(record.state, "imported");
      assert.equal(record.approvedSellingPriceCents, null);
      assert.equal(record.gsTitle, null);
      assert.equal(record.category, null);
      assert.equal(record.dropshipEligible, "unknown");
      // The required source-evidence group is populated on every record.
      assert.match(record.sourceEvidenceRef, /#line-\d+$/);
      assert.match(record.sourcePayloadHash, /^[0-9a-f]{64}$/);
      assert.equal(record.sourceLicenseAttribution, PETRA_LICENSE_ATTRIBUTION);
      assert.equal(record.retrievedAt, T0);
    }

    // Spot-check known SKUs against the feed analysis.
    const wt5000 = await store.getRecordBySourceKey(PETRA_PROVIDER, "PIODMHWT5000NEX");
    assert.equal(wt5000.dealerCostCents, 49999);
    assert.equal(wt5000.qtyOnHand, 22);
    assert.equal(wt5000.upc, "884938519021");
    const w3050 = await store.getRecordBySourceKey(PETRA_PROVIDER, "PIODMHW3050NEX");
    assert.equal(w3050.mapCents, 53000);
    assert.equal(w3050.msrpCents, 64000);
    const smartLink = await store.getRecordBySourceKey(PETRA_PROVIDER, "HBSF20G5SIOT");
    assert.equal(smartLink.upc, "855671006796");
    assert.equal(smartLink.mapCents, 89999);
  } finally {
    close();
  }
});

test("acceptance 2: identical re-import changes no content and reports zero content diffs", async () => {
  const { store, close } = freshStore();
  try {
    await importFeed(store, importOptions(feed.rows, T0));
    const before = (await store.listRecordsByProvider(PETRA_PROVIDER)).sort((a, b) =>
      a.gsId.localeCompare(b.gsId),
    );

    const run2 = await importFeed(store, importOptions(feed.rows, T1));
    assert.equal(run2.rowsSeen, 2167);
    assert.equal(run2.rowsNew, 0);
    assert.equal(run2.rowsChanged, 0);
    assert.equal(run2.rowsUnchanged, 2167);
    assert.equal(run2.proposalsCreated, 0);
    assert.equal((await store.listProposals()).length, 0);

    const after = (await store.listRecordsByProvider(PETRA_PROVIDER)).sort((a, b) =>
      a.gsId.localeCompare(b.gsId),
    );
    assert.equal(after.length, before.length);
    for (let i = 0; i < before.length; i += 1) {
      const { retrievedAt: _r1, availabilityCheckedAt: _a1, ...beforeContent } = before[i];
      const { retrievedAt: _r2, availabilityCheckedAt: _a2, ...afterContent } = after[i];
      // No lifecycle state, commercials, or GearSwipe fields changed.
      assert.deepEqual(afterContent, beforeContent);
      // The only permitted change: retrieval metadata refreshed (plan §6).
      assert.equal(after[i].retrievedAt, T1);
      assert.equal(after[i].availabilityCheckedAt, T1);
    }
  } finally {
    close();
  }
});

test("acceptance 3: changed-row re-import files proposals only — approved values and rejected state are untouchable", async () => {
  const { store, close } = freshStore();
  try {
    await importFeed(store, importOptions(feed.rows, T0));

    const approvedSku = "PIODMHWT5000NEX";
    const rejectedSku = "PIOTSWX1210A";
    const missingSku = "PIODMHWT8000NE";
    const approvedId = gsIdFor(PETRA_PROVIDER, approvedSku);
    const rejectedId = gsIdFor(PETRA_PROVIDER, rejectedSku);

    await transitionRecord(store, approvedId, "needs_review", T0);
    await approveRecord(store, approvedId, {
      by: "test-operator",
      approvedSellingPriceCents: 69999,
      gsTitle: "Pioneer DMH-WT5000NEX",
      now: T0,
    });
    await transitionRecord(store, rejectedId, "needs_review", T0);
    await rejectRecord(store, rejectedId, { reason: "Not for the launch set", now: T0 });

    // A modified feed: price/stock changed on the approved and rejected rows,
    // one row removed entirely, one genuinely new row added.
    const modified = structuredClone(feed.rows).filter((r) => r.sourceId !== missingSku);
    const approvedRow = modified.find((r) => r.sourceId === approvedSku);
    approvedRow.dealerCostCents = 50999;
    approvedRow.qtyOnHand = 5;
    const rejectedRow = modified.find((r) => r.sourceId === rejectedSku);
    rejectedRow.dealerCostCents = 17499;
    const newRow = structuredClone(modified[0]);
    newRow.sourceId = "TESTNEWSKU001";
    newRow.sourceEvidenceRef = `${FEED_REF}#line-9999`;
    modified.push(newRow);

    const run = await importFeed(store, importOptions(modified, T2));
    assert.equal(run.rowsNew, 1);
    assert.equal(run.proposalsCreated, 2);
    assert.equal(run.rowsMissing, 1);
    assert.equal(run.rowsChanged, 2);

    // (a) The changes are recorded as pending diff proposals.
    const approvedProposals = await store.listProposals(approvedId);
    assert.equal(approvedProposals.length, 1);
    assert.equal(approvedProposals[0].status, "pending");
    const changes = Object.fromEntries(approvedProposals[0].changes.map((c) => [c.field, c]));
    assert.deepEqual(changes.dealerCostCents, { field: "dealerCostCents", from: 49999, to: 50999 });
    assert.deepEqual(changes.qtyOnHand, { field: "qtyOnHand", from: 22, to: 5 });
    const rejectedProposals = await store.listProposals(rejectedId);
    assert.equal(rejectedProposals.length, 1);
    assert.deepEqual(rejectedProposals[0].changes, [
      { field: "dealerCostCents", from: 16999, to: 17499 },
    ]);

    // (b) The approved record's approved values are untouched, and its
    // availability timestamp was not refreshed — the new availability is
    // parked in the proposal, not in the record.
    const approved = await store.getRecord(approvedId);
    assert.equal(approved.state, "approved");
    assert.equal(approved.dealerCostCents, 49999);
    assert.equal(approved.qtyOnHand, 22);
    assert.equal(approved.approvedSellingPriceCents, 69999);
    assert.equal(approved.gsTitle, "Pioneer DMH-WT5000NEX");
    assert.equal(approved.availabilityCheckedAt, T0);

    // (c) The rejected record stays rejected, values and reason intact.
    const rejected = await store.getRecord(rejectedId);
    assert.equal(rejected.state, "rejected");
    assert.equal(rejected.dealerCostCents, 16999);
    assert.equal(rejected.rejectionReason, "Not for the launch set");

    // Genuinely new rows still enter as imported.
    const fresh = await store.getRecordBySourceKey(PETRA_PROVIDER, "TESTNEWSKU001");
    assert.equal(fresh.state, "imported");

    // The disappeared row is flagged, never state-changed or delisted.
    const missing = await store.getRecordBySourceKey(PETRA_PROVIDER, missingSku);
    assert.equal(missing.sourceMissingSince, T2);
    assert.equal(missing.state, "imported");
  } finally {
    close();
  }
});

test("lifecycle: approval is operator-only, priced only at approval, and the push gate fails closed", async () => {
  const { store, close } = freshStore();
  try {
    const rows = [
      {
        sourceId: "SKU-MAP",
        upc: "012345678905",
        sourceTitle: "Mapped product",
        sourceDescription: null,
        sourceUrl: null,
        sourceEvidenceRef: "synthetic#line-1",
        sourcePayloadHash: "a".repeat(64),
        dealerCostCents: 10000,
        msrpCents: 30000,
        mapCents: 25000,
        currency: "USD",
        qtyOnHand: 3,
        poEtaDate: null,
        normalizationFlags: [],
      },
      {
        sourceId: "SKU-NOMAP",
        upc: "012345678906",
        sourceTitle: "Unmapped product",
        sourceDescription: null,
        sourceUrl: null,
        sourceEvidenceRef: "synthetic#line-2",
        sourcePayloadHash: "b".repeat(64),
        dealerCostCents: 5000,
        msrpCents: 9000,
        mapCents: null,
        currency: "USD",
        qtyOnHand: 1,
        poEtaDate: null,
        normalizationFlags: [],
      },
    ];
    await importFeed(store, {
      sourceProvider: "synthetic",
      sourceRef: "synthetic",
      rows,
      licenseAttribution: "test",
      normalizationVersion: "test-v1",
      confidence: "high",
      now: T0,
    });
    const mappedId = gsIdFor("synthetic", "SKU-MAP");
    const unmappedId = gsIdFor("synthetic", "SKU-NOMAP");

    // Approval cannot skip review, and cannot happen without an explicit price.
    await assert.rejects(() => approveRecord(store, mappedId, { by: "op", approvedSellingPriceCents: 26000, now: T0 }));
    await transitionRecord(store, mappedId, "needs_review", T0);
    await assert.rejects(() => approveRecord(store, mappedId, { by: "op", approvedSellingPriceCents: 0, now: T0 }));

    // Approved below MAP: the §7 gate blocks the push.
    await approveRecord(store, mappedId, { by: "op", approvedSellingPriceCents: 24000, now: T0 });
    let gate = evaluatePushEligibility(await store.getRecord(mappedId));
    assert.equal(gate.eligible, false);
    assert.ok(gate.blockers.includes("approved_price_below_map"));
    assert.ok(gate.blockers.some((b) => b.startsWith("dropship_not_confirmed")));
    await assert.rejects(() => markPushedDraft(store, mappedId, { medusaProductId: "prod_x", now: T0 }));

    // At/above MAP but dropship unconfirmed: still blocked. Confirmed: push proceeds, idempotently.
    await transitionRecord(store, unmappedId, "needs_review", T0);
    await approveRecord(store, unmappedId, { by: "op", approvedSellingPriceCents: 9000, now: T0 });
    gate = evaluatePushEligibility(await store.getRecord(unmappedId));
    assert.deepEqual(gate.blockers, ["dropship_not_confirmed:unknown"]);
    await setDropshipEligibility(store, unmappedId, { value: "confirmed", note: "Supplier confirmed", now: T0 });
    gate = evaluatePushEligibility(await store.getRecord(unmappedId));
    assert.equal(gate.eligible, true);
    const pushed = await markPushedDraft(store, unmappedId, { medusaProductId: "prod_123", now: T0 });
    assert.equal(pushed.state, "pushed_draft");
    assert.equal(pushed.medusaProductId, "prod_123");
    const repushed = await markPushedDraft(store, unmappedId, { medusaProductId: "prod_123", now: T1 });
    assert.equal(repushed.state, "pushed_draft");
    assert.equal(repushed.medusaProductId, "prod_123");
  } finally {
    close();
  }
});

test("lifecycle: a record with no source_evidence_ref cannot leave imported", async () => {
  const { store, close } = freshStore();
  try {
    await store.insertRecord({
      gsId: "inv_noevidence",
      sourceProvider: "synthetic",
      sourceId: "SKU-NOEVIDENCE",
      upc: null,
      sourceTitle: "No evidence",
      sourceDescription: null,
      sourceUrl: null,
      sourceEvidenceRef: "",
      sourcePayloadHash: "c".repeat(64),
      sourceLicenseAttribution: "test",
      retrievedAt: T0,
      normalizationVersion: "test-v1",
      confidence: "low",
      dealerCostCents: 100,
      msrpCents: null,
      mapCents: null,
      currency: "USD",
      qtyOnHand: 0,
      poEtaDate: null,
      availabilityCheckedAt: T0,
      dropshipEligible: "unknown",
      eligibilityNote: null,
      eligibilityConfirmedAt: null,
      gsTitle: null,
      gsDescription: null,
      category: null,
      approvedSellingPriceCents: null,
      medusaProductId: null,
      state: "imported",
      stateChangedAt: T0,
      approvedBy: null,
      approvedAt: null,
      rejectionReason: null,
      sourceMissingSince: null,
      checkFlags: [],
    });
    await assert.rejects(() => transitionRecord(store, "inv_noevidence", "needs_review", T0), /source_evidence_ref/);
    assert.equal((await store.getRecord("inv_noevidence")).state, "imported");
  } finally {
    close();
  }
});

test("staleness is derived from availability age, independent of lifecycle state", async () => {
  const { store, close } = freshStore();
  try {
    await importFeed(store, importOptions(feed.rows.slice(0, 5), T0));
    const id = gsIdFor(PETRA_PROVIDER, feed.rows[0].sourceId);
    await transitionRecord(store, id, "needs_review", T0);
    await approveRecord(store, id, { by: "op", approvedSellingPriceCents: 100, now: T0 });
    const approved = await store.getRecord(id);
    assert.equal(isStale(approved, T0 + FRESHNESS_WINDOW_MS), false);
    assert.equal(isStale(approved, T0 + FRESHNESS_WINDOW_MS + 1), true);
    // Approved AND stale at once — the two facts are independent (plan §4).
    assert.equal(approved.state, "approved");
    // An identical re-import refreshes availability and clears staleness without touching state.
    await importFeed(store, importOptions(feed.rows.slice(0, 5), T0 + FRESHNESS_WINDOW_MS + 1));
    const refreshed = await store.getRecord(id);
    assert.equal(isStale(refreshed, T0 + FRESHNESS_WINDOW_MS + 1), false);
    assert.equal(refreshed.state, "approved");
  } finally {
    close();
  }
});

test("importer: duplicate UPCs across records are flagged for an operator merge decision", async () => {
  const { store, close } = freshStore();
  try {
    const base = {
      sourceTitle: "Dup",
      sourceDescription: null,
      sourceUrl: null,
      dealerCostCents: 100,
      msrpCents: null,
      mapCents: null,
      currency: "USD",
      qtyOnHand: 1,
      poEtaDate: null,
      normalizationFlags: [],
    };
    const rows = [
      { ...base, sourceId: "SKU-DUP-1", upc: "012345678905", sourceEvidenceRef: "s#line-1", sourcePayloadHash: "d".repeat(64) },
      { ...base, sourceId: "SKU-DUP-2", upc: "012345678905", sourceEvidenceRef: "s#line-2", sourcePayloadHash: "e".repeat(64) },
    ];
    const run = await importFeed(store, {
      sourceProvider: "synthetic",
      sourceRef: "synthetic",
      rows,
      licenseAttribution: "test",
      normalizationVersion: "test-v1",
      confidence: "high",
      now: T0,
    });
    assert.equal(run.detail.flagCounts.duplicate_upc, 2);
    const records = await store.listRecordsByProvider("synthetic");
    assert.ok(records.every((r) => r.checkFlags.includes("duplicate_upc")));
  } finally {
    close();
  }
});

test("petra adapter: money, UPC, and date normalization; malformed feeds fail closed", () => {
  assert.equal(parseMoneyToCents("48.99"), 4899);
  assert.equal(parseMoneyToCents("1,299.00"), 129900);
  assert.equal(parseMoneyToCents("0.00"), 0);
  assert.equal(parseMoneyToCents(""), null);
  assert.equal(parseMoneyToCents("call for price"), null);
  assert.deepEqual(normalizeUpc("884938519021"), { upc: "884938519021", flag: null });
  assert.deepEqual(normalizeUpc("NONE"), { upc: null, flag: "upc_invalid_format" });
  assert.deepEqual(normalizeUpc(""), { upc: null, flag: "upc_missing" });
  assert.equal(normalizePoEtaDate("12/14/26"), "2026-12-14");
  assert.equal(normalizePoEtaDate(""), null);
  assert.equal(normalizePoEtaDate("TBD"), null);
  assert.throws(() => parsePetraFeed("garbage,feed\n1,2\n", "bad.csv"), /missing required column|expected title/);
  // Quoted fields with embedded commas and newlines parse as one record.
  const parsed = parseCsv('a,"b,\nc",d\r\n1,2,3');
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0].fields, ["a", "b,\nc", "d"]);
  assert.equal(parsed[0].lineNumber, 1);
  assert.equal(parsed[1].lineNumber, 3);
});

// ---------------------------------------------------------------------------
// Regression tests for the Copilot post-merge review of PR #275 (review of
// merged head a05e262e, Dec 11, 2026 — 9 findings). Each test names the
// finding it covers.
// ---------------------------------------------------------------------------

function syntheticRow(overrides) {
  return {
    sourceId: "SKU-X",
    upc: null,
    sourceTitle: "Synthetic product",
    sourceDescription: null,
    sourceUrl: null,
    sourceEvidenceRef: "synthetic#line-1",
    sourcePayloadHash: "f".repeat(64),
    dealerCostCents: 1000,
    msrpCents: null,
    mapCents: null,
    currency: "USD",
    qtyOnHand: 1,
    poEtaDate: null,
    normalizationFlags: [],
    ...overrides,
  };
}

function syntheticImportOptions(rows, now) {
  return {
    sourceProvider: "synthetic",
    sourceRef: "synthetic",
    rows,
    licenseAttribution: "test",
    normalizationVersion: "test-v1",
    confidence: "high",
    now,
  };
}

function syntheticRecord(overrides) {
  return {
    gsId: "inv_synthetic",
    sourceProvider: "synthetic",
    sourceId: "SKU-REC",
    upc: null,
    sourceTitle: "Synthetic record",
    sourceDescription: null,
    sourceUrl: null,
    sourceEvidenceRef: "synthetic#line-1",
    sourcePayloadHash: "f".repeat(64),
    sourceLicenseAttribution: "test",
    retrievedAt: T0,
    normalizationVersion: "test-v1",
    confidence: "high",
    dealerCostCents: 100,
    msrpCents: null,
    mapCents: null,
    currency: "USD",
    qtyOnHand: 0,
    poEtaDate: null,
    availabilityCheckedAt: T0,
    dropshipEligible: "unknown",
    eligibilityNote: null,
    eligibilityConfirmedAt: null,
    gsTitle: null,
    gsDescription: null,
    category: null,
    approvedSellingPriceCents: null,
    medusaProductId: null,
    state: "imported",
    stateChangedAt: T0,
    approvedBy: null,
    approvedAt: null,
    rejectionReason: null,
    sourceMissingSince: null,
    checkFlags: [],
    ...overrides,
  };
}

test("regression (Copilot: reject unterminated quoted records): a feed truncated inside a quoted field fails closed and mutates nothing", async () => {
  const { store, close } = freshStore();
  try {
    await importFeed(store, importOptions(feed.rows, T0));
    const before = await store.getRecordBySourceKey(PETRA_PROVIDER, "3PLSCALLIEBK");
    assert.equal(before.mapCents, 5999); // the value the truncation used to null out

    // The fixture is the real feed cut off inside the first product's
    // quoted LONG DESC field.
    const truncatedText = readFileSync(
      new URL("./fixtures/petra-prodlist-truncated-quoted-field.csv", import.meta.url),
      "utf8",
    );
    assert.throws(() => parseCsv(truncatedText), /unterminated quoted field/);
    assert.throws(() => parsePetraFeed(truncatedText, "truncated.csv"), /unterminated quoted field/);

    // Nothing was imported from the truncated file: the seeded record is
    // byte-identical and no record was flagged missing.
    const after = await store.getRecordBySourceKey(PETRA_PROVIDER, "3PLSCALLIEBK");
    assert.deepEqual(after, before);
    const records = await store.listRecordsByProvider(PETRA_PROVIDER);
    assert.equal(records.length, 2167);
    assert.ok(records.every((r) => r.sourceMissingSince === null));
  } finally {
    close();
  }
});

test("regression (Copilot: mark import runs failed when processing errors): a mid-import failure finalizes the run as failed, and a retry of the same feed completes cleanly", async () => {
  const { store, close } = freshStore();
  try {
    const rows = [
      syntheticRow({ sourceId: "SKU-FAIL-A", sourceEvidenceRef: "s#line-1", sourcePayloadHash: "a".repeat(64) }),
      syntheticRow({ sourceId: "SKU-FAIL-B", sourceEvidenceRef: "s#line-2", sourcePayloadHash: "b".repeat(64) }),
      syntheticRow({ sourceId: "SKU-FAIL-C", sourceEvidenceRef: "s#line-3", sourcePayloadHash: "c".repeat(64) }),
    ];
    let capturedRunId = null;
    let failOnce = true;
    const flakyStore = {
      ...store,
      async createRun(run) {
        capturedRunId = run.id;
        return store.createRun(run);
      },
      async insertRecord(record) {
        if (failOnce && record.sourceId === "SKU-FAIL-B") {
          failOnce = false;
          throw new Error("simulated store failure");
        }
        return store.insertRecord(record);
      },
    };

    await assert.rejects(() => importFeed(flakyStore, syntheticImportOptions(rows, T0)), /simulated store failure/);

    // The run is recorded failed — never stranded at "running" — with the
    // progress it made and the error attached.
    const failedRun = await store.getRun(capturedRunId);
    assert.equal(failedRun.status, "failed");
    assert.equal(failedRun.rowsSeen, 2);
    assert.equal(failedRun.rowsNew, 1);
    assert.notEqual(failedRun.finishedAt, null);
    assert.match(failedRun.detail.error, /simulated store failure/);
    // Writes committed before the failure stay; the rest never landed.
    assert.ok(await store.getRecordBySourceKey("synthetic", "SKU-FAIL-A"));
    assert.equal(await store.getRecordBySourceKey("synthetic", "SKU-FAIL-B"), null);
    assert.equal(await store.getRecordBySourceKey("synthetic", "SKU-FAIL-C"), null);

    // A retry of the same feed is safe and idempotent: the applied row
    // reconciles as unchanged, the remaining rows import as new.
    const retry = await importFeed(store, syntheticImportOptions(rows, T1));
    assert.equal(retry.status, "completed");
    assert.equal(retry.rowsNew, 2);
    assert.equal(retry.rowsUnchanged, 1);
    assert.equal((await store.listRecordsByProvider("synthetic")).length, 3);
  } finally {
    close();
  }
});

test("regression (Copilot: reject or skip duplicate source IDs): the first occurrence wins and later duplicates are skipped, never processed", async () => {
  const { store, close } = freshStore();
  try {
    const rows = [
      syntheticRow({ sourceId: "SKU-DUPID", dealerCostCents: 11100, sourceEvidenceRef: "s#line-1", sourcePayloadHash: "1".repeat(64) }),
      syntheticRow({ sourceId: "SKU-DUPID", dealerCostCents: 22200, sourceEvidenceRef: "s#line-2", sourcePayloadHash: "2".repeat(64) }),
      syntheticRow({ sourceId: "SKU-OTHER", dealerCostCents: 33300, sourceEvidenceRef: "s#line-3", sourcePayloadHash: "3".repeat(64) }),
    ];
    const run = await importFeed(store, syntheticImportOptions(rows, T0));
    assert.equal(run.status, "completed");
    assert.equal(run.rowsSeen, 3);
    assert.equal(run.rowsNew, 2);
    assert.equal(run.rowsSkipped, 1);
    assert.equal(run.detail.duplicateRowsInFeed, 1);
    assert.deepEqual(run.detail.skipped, ["s#line-2"]);
    // The first occurrence's values are the stored ones — the later,
    // conflicting row did not silently win.
    const record = await store.getRecordBySourceKey("synthetic", "SKU-DUPID");
    assert.equal(record.dealerCostCents, 11100);
  } finally {
    close();
  }
});

test("regression (Copilot: batch record lookups): importFeed performs no per-row store lookups", async () => {
  const { store, close } = freshStore();
  try {
    let sourceKeyLookups = 0;
    let upcLookups = 0;
    const countingStore = {
      ...store,
      async getRecordBySourceKey(...args) {
        sourceKeyLookups += 1;
        return store.getRecordBySourceKey(...args);
      },
      async listRecordsByUpc(...args) {
        upcLookups += 1;
        return store.listRecordsByUpc(...args);
      },
    };
    await importFeed(countingStore, importOptions(feed.rows.slice(0, 25), T0));
    // Re-imports take the same batched path.
    await importFeed(countingStore, importOptions(feed.rows.slice(0, 25), T1));
    assert.equal(sourceKeyLookups, 0);
    assert.equal(upcLookups, 0);
  } finally {
    close();
  }
});

test("regression (Copilot: require evidence before rejecting): rejectRecord cannot move a no-evidence record out of imported", async () => {
  const { store, close } = freshStore();
  try {
    await store.insertRecord(syntheticRecord({ gsId: "inv_noevidence_reject", sourceEvidenceRef: "" }));
    await assert.rejects(
      () => rejectRecord(store, "inv_noevidence_reject", { reason: "no good", now: T0 }),
      /source_evidence_ref/,
    );
    assert.equal((await store.getRecord("inv_noevidence_reject")).state, "imported");

    // The guard is not a blanket ban: a record WITH evidence rejects fine.
    await importFeed(store, syntheticImportOptions([syntheticRow({ sourceId: "SKU-REJECTABLE" })], T0));
    const rejected = await rejectRecord(store, gsIdFor("synthetic", "SKU-REJECTABLE"), {
      reason: "Not carried",
      now: T0,
    });
    assert.equal(rejected.state, "rejected");
    assert.equal(rejected.rejectionReason, "Not carried");
  } finally {
    close();
  }
});

test("regression (Copilot: prevent replacing a pushed draft's product ID): a retry with the same Medusa id is idempotent; a different id is refused", async () => {
  const { store, close } = freshStore();
  try {
    await importFeed(store, syntheticImportOptions([syntheticRow({ sourceId: "SKU-PUSH" })], T0));
    const id = gsIdFor("synthetic", "SKU-PUSH");
    await transitionRecord(store, id, "needs_review", T0);
    await approveRecord(store, id, { by: "op", approvedSellingPriceCents: 5000, now: T0 });
    await setDropshipEligibility(store, id, { value: "confirmed", now: T0 });

    const pushed = await markPushedDraft(store, id, { medusaProductId: "prod_aaa", now: T0 });
    assert.equal(pushed.medusaProductId, "prod_aaa");
    const retry = await markPushedDraft(store, id, { medusaProductId: "prod_aaa", now: T1 });
    assert.equal(retry.medusaProductId, "prod_aaa");
    await assert.rejects(
      () => markPushedDraft(store, id, { medusaProductId: "prod_bbb", now: T1 }),
      /already linked to Medusa draft prod_aaa/,
    );
    // The original link survives the refused replacement.
    assert.equal((await store.getRecord(id)).medusaProductId, "prod_aaa");
  } finally {
    close();
  }
});

test("regression (Copilot: reject impossible calendar dates): overflow dates normalize to null; real leap days survive", () => {
  assert.equal(normalizePoEtaDate("02/31/26"), null);
  assert.equal(normalizePoEtaDate("04/31/26"), null);
  assert.equal(normalizePoEtaDate("02/29/26"), null); // 2026 is not a leap year
  assert.equal(normalizePoEtaDate("02/29/28"), "2028-02-29"); // 2028 is
  assert.equal(normalizePoEtaDate("12/14/26"), "2026-12-14");
});

test("regression (Copilot: align local schema constraints + enable foreign keys): the local store enforces the production invariants", async () => {
  const { store, close } = freshStore();
  try {
    // Foreign keys: a proposal pointing at a nonexistent record/run is
    // rejected locally, exactly as production rejects it.
    await assert.rejects(() =>
      store.addProposal({
        id: "prop_orphan",
        gsId: "inv_missing",
        runId: "run_missing",
        changes: [],
        status: "pending",
        createdAt: T0,
        resolvedAt: null,
        resolvedBy: null,
      }),
    );
    // CHECK constraints: out-of-vocabulary enum values are rejected.
    await assert.rejects(() =>
      store.insertRecord(syntheticRecord({ gsId: "inv_bad_state", state: "bogus_state" })),
    );
    await assert.rejects(() =>
      store.insertRecord(syntheticRecord({ gsId: "inv_bad_eligibility", dropshipEligible: "maybe" })),
    );
    await assert.rejects(() =>
      store.createRun({
        id: "run_bad_status",
        sourceProvider: "synthetic",
        sourceRef: "synthetic",
        status: "bogus_status",
        startedAt: T0,
        finishedAt: null,
        rowsSeen: 0,
        rowsNew: 0,
        rowsChanged: 0,
        rowsUnchanged: 0,
        rowsMissing: 0,
        rowsSkipped: 0,
        proposalsCreated: 0,
        detail: {},
      }),
    );
    // And a well-formed record still inserts — the constraints are not a wall.
    await store.insertRecord(syntheticRecord({ gsId: "inv_wellformed" }));
    assert.ok(await store.getRecord("inv_wellformed"));
  } finally {
    close();
  }
});
