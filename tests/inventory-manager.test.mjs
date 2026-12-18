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

test("an import keeps the feed's own time as the stock check and the real clock for retrieval", async () => {
  const { store, close } = freshStore();
  try {
    await importFeed(store, { ...importOptions(feed.rows, T1), checkedAt: T0 });
    const [record] = await store.listRecordsByProvider(PETRA_PROVIDER);
    assert.equal(record.availabilityCheckedAt, T0);
    assert.equal(record.retrievedAt, T1);
  } finally {
    close();
  }
});

test("re-importing an older file never moves a newer stock check backwards", async () => {
  const { store, close } = freshStore();
  try {
    await importFeed(store, { ...importOptions(feed.rows, T1), checkedAt: T1 });
    await assert.rejects(
      importFeed(store, { ...importOptions(feed.rows, T1 + 1000), checkedAt: T0 }),
      /newer petra file .* was already applied/,
    );
    const [record] = await store.listRecordsByProvider(PETRA_PROVIDER);
    assert.equal(record.availabilityCheckedAt, T1);
  } finally {
    close();
  }
});

test("an older file's changed values never land under a newer stock check", async () => {
  const { store, close } = freshStore();
  try {
    await importFeed(store, { ...importOptions(feed.rows, T1), checkedAt: T2 });
    const [first] = feed.rows;
    const older = feed.rows.map((r) => (r === first ? { ...r, qtyOnHand: (r.qtyOnHand ?? 0) + 7 } : r));
    await assert.rejects(importFeed(store, { ...importOptions(older, T2 + 1000), checkedAt: T1 }), /already applied/);
    const record = await store.getRecordBySourceKey(PETRA_PROVIDER, first.sourceId);
    assert.equal(record.qtyOnHand, first.qtyOnHand);
    assert.equal(record.availabilityCheckedAt, T2);
  } finally {
    close();
  }
});

test("a newer stock refresh blocks an older full import, even when it only parked changes", async () => {
  const { store, close } = freshStore();
  try {
    await importFeed(store, { ...importOptions(feed.rows, T0), checkedAt: T0 });
    // A newer file's cost rise is parked for review; the stock check stays at T0.
    const [first] = feed.rows;
    const raised = feed.rows.map((r) => (r === first ? { ...r, dealerCostCents: r.dealerCostCents + 5000 } : r));
    await importFeed(store, { ...importOptions(raised, T2), checkedAt: T2 });
    // An older file matching the stored values can't renew the stock check.
    await assert.rejects(importFeed(store, { ...importOptions(feed.rows, T2 + 1000), checkedAt: T1 }), /already applied/);
    const record = await store.getRecordBySourceKey(PETRA_PROVIDER, first.sourceId);
    assert.notEqual(record.availabilityCheckedAt, T1);
  } finally {
    close();
  }
});

test("an older file can neither clear nor set a newer file's missing marker", async () => {
  const { store, close } = freshStore();
  try {
    const dropped = feed.rows[0];
    const rest = feed.rows.slice(1);
    await importFeed(store, { ...importOptions(feed.rows, T0), checkedAt: T0 });
    // The newest file no longer lists the first row.
    await importFeed(store, { ...importOptions(rest, T2), checkedAt: T2 });
    const records = await store.listRecordsByProvider(PETRA_PROVIDER);
    const gone = records.find((r) => r.sourceId === dropped.sourceId);
    assert.equal(gone.sourceMissingSince, T2);
    // An older file that still lists it doesn't bring it back or re-date its check.
    const checkedBefore = (await store.getRecord(gone.gsId)).availabilityCheckedAt;
    await assert.rejects(importFeed(store, { ...importOptions(feed.rows, T2 + 1000), checkedAt: T1 }), /already applied/);
    assert.equal((await store.getRecord(gone.gsId)).sourceMissingSince, T2);
    assert.equal((await store.getRecord(gone.gsId)).availabilityCheckedAt, checkedBefore);
    // An older file that leaves out a row the newest file saw doesn't mark it missing.
    const kept = records.find((r) => r.gsId !== gone.gsId);
    const withoutKept = feed.rows.filter((row) => row.sourceId !== kept.sourceId);
    await assert.rejects(importFeed(store, { ...importOptions(withoutKept, T2 + 2000), checkedAt: T1 }), /already applied/);
    assert.equal((await store.getRecord(kept.gsId)).sourceMissingSince, null);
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

// ---------------------------------------------------------------------------
// Regression tests for the Codex P2 findings left out of scope by PR #276
// (the Copilot-fixes PR for #275, merged Dec 12, 2026 as e469b0c3). Each
// test names the finding it covers.
// ---------------------------------------------------------------------------

test("regression (Codex P2: push gate reads stored MAP vs a pending MAP-raising proposal): a pending proposal that raises MAP above the approved price blocks push and listing", async () => {
  const { store, close } = freshStore();
  try {
    const rows = [
      syntheticRow({ sourceId: "SKU-PENDING-MAP", mapCents: 20000, sourceEvidenceRef: "s#line-1", sourcePayloadHash: "a".repeat(64) }),
      syntheticRow({ sourceId: "SKU-PENDING-OK", mapCents: 20000, sourceEvidenceRef: "s#line-2", sourcePayloadHash: "b".repeat(64) }),
    ];
    await importFeed(store, syntheticImportOptions(rows, T0));
    const blockedId = gsIdFor("synthetic", "SKU-PENDING-MAP");
    const okId = gsIdFor("synthetic", "SKU-PENDING-OK");
    for (const id of [blockedId, okId]) {
      await transitionRecord(store, id, "needs_review", T0);
      await approveRecord(store, id, { by: "op", approvedSellingPriceCents: 25000, now: T0 });
      await setDropshipEligibility(store, id, { value: "confirmed", now: T0 });
    }

    // The feed raises MAP on both records: above the approved price on the
    // first (30000 > 25000), still below it on the second (24000 < 25000).
    // Both changes park as pending proposals; stored MAP stays 20000.
    const raised = [
      syntheticRow({ sourceId: "SKU-PENDING-MAP", mapCents: 30000, sourceEvidenceRef: "s#line-1", sourcePayloadHash: "c".repeat(64) }),
      syntheticRow({ sourceId: "SKU-PENDING-OK", mapCents: 24000, sourceEvidenceRef: "s#line-2", sourcePayloadHash: "d".repeat(64) }),
    ];
    const run = await importFeed(store, syntheticImportOptions(raised, T1));
    assert.equal(run.proposalsCreated, 2);
    assert.equal((await store.getRecord(blockedId)).mapCents, 20000);

    // Against the stored MAP alone the price looks fine; the gate must
    // also read the pending proposal.
    const blockedRecord = await store.getRecord(blockedId);
    const gate = evaluatePushEligibility(blockedRecord, await store.listProposals(blockedId));
    assert.equal(gate.eligible, false);
    assert.ok(gate.blockers.includes("approved_price_below_pending_map"));
    await assert.rejects(
      () => markPushedDraft(store, blockedId, { medusaProductId: "prod_blocked", now: T1 }),
      /approved_price_below_pending_map/,
    );
    assert.equal((await store.getRecord(blockedId)).state, "approved");

    // A resolved (non-pending) proposal does not block: only pending
    // proposals describe a MAP the operator has not yet adjudicated.
    const dismissedGate = evaluatePushEligibility(blockedRecord, [
      {
        id: "prop_dismissed",
        gsId: blockedId,
        runId: "run_x",
        changes: [{ field: "mapCents", from: 20000, to: 99999 }],
        status: "dismissed",
        createdAt: T1,
        resolvedAt: T1,
        resolvedBy: "op",
      },
    ]);
    assert.equal(dismissedGate.eligible, true);
    // Another record's pending proposal never blocks this record.
    const foreignGate = evaluatePushEligibility(blockedRecord, [
      {
        id: "prop_foreign",
        gsId: okId,
        runId: "run_x",
        changes: [{ field: "mapCents", from: 20000, to: 99999 }],
        status: "pending",
        createdAt: T1,
        resolvedAt: null,
        resolvedBy: null,
      },
    ]);
    assert.equal(foreignGate.eligible, true);

    // A pending MAP raise that stays at/below the approved price is not a
    // blanket block: the push proceeds.
    const pushed = await markPushedDraft(store, okId, { medusaProductId: "prod_ok", now: T1 });
    assert.equal(pushed.state, "pushed_draft");

    // Listing re-checks the same gate: a later pending raise above the
    // approved price blocks pushed_draft -> listed too.
    const raisedAgain = [
      syntheticRow({ sourceId: "SKU-PENDING-MAP", mapCents: 30000, sourceEvidenceRef: "s#line-1", sourcePayloadHash: "c".repeat(64) }),
      syntheticRow({ sourceId: "SKU-PENDING-OK", mapCents: 26000, sourceEvidenceRef: "s#line-2", sourcePayloadHash: "e".repeat(64) }),
    ];
    await importFeed(store, syntheticImportOptions(raisedAgain, T2));
    await assert.rejects(
      () => transitionRecord(store, okId, "listed", T2),
      /approved_price_below_pending_map/,
    );
    assert.equal((await store.getRecord(okId)).state, "pushed_draft");
  } finally {
    close();
  }
});

test("regression (Codex P2: duplicate pending proposals): re-importing the same changed feed does not stack identical pending proposals", async () => {
  const { store, close } = freshStore();
  try {
    await importFeed(store, syntheticImportOptions([syntheticRow({ sourceId: "SKU-DUP-PROP", qtyOnHand: 5 })], T0));
    const id = gsIdFor("synthetic", "SKU-DUP-PROP");
    await transitionRecord(store, id, "needs_review", T0);
    await approveRecord(store, id, { by: "op", approvedSellingPriceCents: 5000, now: T0 });

    const changed = [syntheticRow({ sourceId: "SKU-DUP-PROP", qtyOnHand: 3, sourcePayloadHash: "1".repeat(64) })];
    const run1 = await importFeed(store, syntheticImportOptions(changed, T1));
    assert.equal(run1.rowsChanged, 1);
    assert.equal(run1.proposalsCreated, 1);
    assert.equal((await store.listProposals(id)).length, 1);

    // The stored qty is still 5 (the change is parked), so the identical
    // feed diffs identically again — it must not file a second copy.
    const run2 = await importFeed(store, syntheticImportOptions(changed, T2));
    assert.equal(run2.rowsChanged, 1);
    assert.equal(run2.proposalsCreated, 0);
    assert.equal(run2.detail.proposalsDeduped, 1);
    const proposals = await store.listProposals(id);
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0].status, "pending");
    assert.deepEqual(proposals[0].changes, [{ field: "qtyOnHand", from: 5, to: 3 }]);

    // A genuinely different change is not a duplicate and still files.
    const changedAgain = [syntheticRow({ sourceId: "SKU-DUP-PROP", qtyOnHand: 2, sourcePayloadHash: "2".repeat(64) })];
    const run3 = await importFeed(store, syntheticImportOptions(changedAgain, T2 + 60_000));
    assert.equal(run3.proposalsCreated, 1);
    assert.equal((await store.listProposals(id)).length, 2);
  } finally {
    close();
  }
});

test("regression (Codex P2: normalizationVersion not refreshed): re-import refreshes normalizationVersion with the rest of the retrieval metadata", async () => {
  const { store, close } = freshStore();
  try {
    const v1 = { ...syntheticImportOptions([syntheticRow({ sourceId: "SKU-NORMVER" })], T0), normalizationVersion: "test-v1" };
    await importFeed(store, v1);
    const id = gsIdFor("synthetic", "SKU-NORMVER");
    assert.equal((await store.getRecord(id)).normalizationVersion, "test-v1");

    // Unchanged re-import under a new normalization version: the stored
    // values are exactly what the new version produces, so the version
    // advances with retrieved_at / hash / evidence ref.
    const v2 = { ...syntheticImportOptions([syntheticRow({ sourceId: "SKU-NORMVER" })], T1), normalizationVersion: "test-v2" };
    const run2 = await importFeed(store, v2);
    assert.equal(run2.rowsUnchanged, 1);
    assert.equal((await store.getRecord(id)).normalizationVersion, "test-v2");

    // Changed re-import updated in place under a newer version.
    const v3 = {
      ...syntheticImportOptions([syntheticRow({ sourceId: "SKU-NORMVER", qtyOnHand: 9 })], T2),
      normalizationVersion: "test-v3",
    };
    await importFeed(store, v3);
    const updated = await store.getRecord(id);
    assert.equal(updated.qtyOnHand, 9);
    assert.equal(updated.normalizationVersion, "test-v3");

    // Operator-acted record: the change parks in a proposal and stored
    // values stay, but the retrieval-metadata group (hash, evidence ref,
    // retrieved_at, check flags) already describes the latest sighting —
    // normalizationVersion is part of that group and advances with it.
    await transitionRecord(store, id, "needs_review", T2);
    await approveRecord(store, id, { by: "op", approvedSellingPriceCents: 5000, now: T2 });
    const v4 = {
      ...syntheticImportOptions([syntheticRow({ sourceId: "SKU-NORMVER", qtyOnHand: 7 })], T2 + 60_000),
      normalizationVersion: "test-v4",
    };
    const run4 = await importFeed(store, v4);
    assert.equal(run4.proposalsCreated, 1);
    const approved = await store.getRecord(id);
    assert.equal(approved.qtyOnHand, 9);
    assert.equal(approved.normalizationVersion, "test-v4");
  } finally {
    close();
  }
});
