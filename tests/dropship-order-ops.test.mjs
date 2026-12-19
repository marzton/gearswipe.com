import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  findDropshipOrderByPaymentIntent,
  handleDropshipDisputeEvent,
  isDisputeEventType,
} from "../lib/dropship-disputes.ts";
import {
  buildBuyerConfirmationEmail,
  buildDelayEmail,
  buildShippedEmail,
  carrierLabelFor,
  FCC_SIGNAL_BOOSTER_ADVISORY,
  isSignalBooster,
  sendBuyerCancelled,
  sendBuyerConfirmation,
  sendBuyerDelayNotice,
  sendBuyerShipped,
  sendOperatorOrderNotice,
} from "../lib/dropship-notifications.ts";
import { markShipped, prepareResend, recordDelay } from "../lib/dropship-orders-admin.ts";

const migrations = [
  "0011_inventory_manager.sql",
  "0012_inventory_external_purchase_url.sql",
  "0013_dropship_orders.sql",
  "0014_dropship_order_notifications.sql",
  "0015_dropship_order_ops.sql",
  "0016_dropship_hold_owner.sql",
  "0017_dropship_order_tax.sql",
  "0018_dropship_checkout_groups.sql",
  "0019_dropship_refund_attempt.sql",
].map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));

// 2026-12-15 15:00 Eastern.
const NOW = Date.UTC(2026, 11, 15, 20, 0, 0);
const SITE = { siteOrigin: "https://gearswipe.com", supportEmail: "support@gearswipe.com" };
const ADMIN = { adminOrdersUrl: "https://gearswipe.com/admin/orders" };

function createDb() {
  const sqlite = new DatabaseSync(":memory:");
  for (const sql of migrations) sqlite.exec(sql);
  const db = {
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) {
          params = values;
          return statement;
        },
        async run() {
          const result = sqlite.prepare(sql).run(...params);
          return { meta: { changes: Number(result.changes) } };
        },
        async first() {
          return sqlite.prepare(sql).get(...params) ?? null;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...params) };
        },
      };
      return statement;
    },
  };
  return { sqlite, db };
}

let seq = 0;
function insertOrder(sqlite, overrides = {}) {
  seq += 1;
  const row = {
    id: `dso_ops${String(seq).padStart(5, "0")}`,
    gs_id: "inv_1",
    source_provider: "petra",
    source_sku: "PIOSKU1",
    product_name: "Pioneer head unit",
    quantity: 1,
    amount_cents: 25000,
    currency: "usd",
    stripe_session_id: `cs_test_ops_${seq}`,
    stripe_payment_intent: `pi_test_ops_${seq}`,
    status: "paid",
    buyer_email: "buyer@example.com",
    buyer_name: "Pat Buyer",
    shipping_json: null,
    created_at: NOW - 60_000,
    updated_at: NOW - 60_000,
    paid_at: NOW - 50_000,
    livemode: 0,
    ...overrides,
  };
  const columns = Object.keys(row);
  sqlite
    .prepare(
      `INSERT INTO gearswipe_dropship_orders (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    )
    .run(...Object.values(row));
  return row;
}

function getRow(sqlite, id) {
  return sqlite.prepare("SELECT * FROM gearswipe_dropship_orders WHERE id = ?").get(id);
}

function fakeSender(results = []) {
  const calls = [];
  const send = async (message) => {
    calls.push(message);
    const next = results.length ? results.shift() : { success: true };
    if (next instanceof Error) throw next;
    return next;
  };
  return { send, calls };
}

function dispute(overrides = {}) {
  return {
    id: "dp_test_1",
    amount: 25000,
    currency: "usd",
    reason: "product_not_received",
    status: "needs_response",
    payment_intent: "pi_test_ops_x",
    // 2026-12-30 23:59 UTC
    evidence_details: { due_by: Date.UTC(2026, 11, 30, 23, 59, 0) / 1000 },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Disputes
// ---------------------------------------------------------------------------

test("dispute event types", () => {
  assert.equal(isDisputeEventType("charge.dispute.created"), true);
  assert.equal(isDisputeEventType("charge.dispute.closed"), true);
  assert.equal(isDisputeEventType("charge.dispute.updated"), false);
  assert.equal(isDisputeEventType("checkout.session.completed"), false);
});

test("dispute: order found by payment intent, recorded, owner alerted once", async () => {
  const { sqlite, db } = createDb();
  const order = insertOrder(sqlite, {
    status: "shipped",
    stripe_payment_intent: "pi_disputed_1",
    tracking_carrier: "other",
    tracking_carrier_label: "OnTrac",
    tracking_ref: "D1000",
    supplier_order_ref: "PET-77",
  });
  insertOrder(sqlite, { stripe_payment_intent: "pi_other" });
  assert.equal((await findDropshipOrderByPaymentIntent(db, "pi_disputed_1")).id, order.id);

  const { send, calls } = fakeSender();
  const first = await handleDropshipDisputeEvent(
    db,
    "charge.dispute.created",
    dispute({ payment_intent: "pi_disputed_1" }),
    send,
    NOW,
  );
  assert.deepEqual(first, { dispute: "recorded", orderId: order.id, email: "sent" });
  const row = getRow(sqlite, order.id);
  assert.equal(row.stripe_dispute_id, "dp_test_1");
  assert.equal(row.dispute_status, "needs_response");
  assert.equal(row.disputed_at, NOW);
  assert.equal(row.dispute_opened_alerted_at, NOW);
  assert.equal(row.status, "shipped", "a dispute doesn't change the order status");

  assert.equal(calls.length, 1);
  const mail = calls[0];
  assert.ok(Array.isArray(mail.to) && mail.to.includes("support@gearswipe.com"));
  assert.match(mail.subject, /^\[TEST\] Dispute opened on order GS-/);
  assert.match(mail.text, /Amount disputed: \$250\.00/);
  assert.match(mail.text, /Reason: product not received/);
  assert.match(mail.text, /Evidence due by: Dec 30, 2026, 6:59\sPM EST/);
  assert.match(mail.text, /on file: OnTrac D1000/);
  assert.match(mail.text, /Proof of delivery from Petra for that tracking number/);
  assert.match(mail.text, /on file: PET-77/);
  assert.match(mail.text, /dashboard\.stripe\.com\/test\/disputes\/dp_test_1/);

  // Redelivered created event: recorded again, no second email.
  const again = await handleDropshipDisputeEvent(
    db,
    "charge.dispute.created",
    dispute({ payment_intent: { id: "pi_disputed_1" } }),
    send,
    NOW + 1000,
  );
  assert.equal(again.email, "already_sent");
  assert.equal(calls.length, 1);
  assert.equal(getRow(sqlite, order.id).disputed_at, NOW, "disputed_at keeps the first time");

  // Closed: its own email, once.
  const closed = await handleDropshipDisputeEvent(
    db,
    "charge.dispute.closed",
    dispute({ payment_intent: "pi_disputed_1", status: "won" }),
    send,
    NOW + 2000,
  );
  assert.equal(closed.email, "sent");
  assert.equal(calls.length, 2);
  assert.match(calls[1].subject, /Dispute closed on order GS-.*: won/);
  assert.match(calls[1].text, /You won the dispute/);
  assert.equal(getRow(sqlite, order.id).dispute_status, "won");
  const closedAgain = await handleDropshipDisputeEvent(
    db,
    "charge.dispute.closed",
    dispute({ payment_intent: "pi_disputed_1", status: "won" }),
    send,
    NOW + 3000,
  );
  assert.equal(closedAgain.email, "already_sent");
  assert.equal(calls.length, 2);

  // A late created event doesn't overwrite the closed outcome.
  await handleDropshipDisputeEvent(
    db,
    "charge.dispute.created",
    dispute({ payment_intent: "pi_disputed_1" }),
    send,
    NOW + 4000,
  );
  assert.equal(getRow(sqlite, order.id).dispute_status, "won");
  assert.equal(calls.length, 2);
});

test("dispute: unknown or missing payment intent is ignored with no email", async () => {
  const { sqlite, db } = createDb();
  insertOrder(sqlite, { stripe_payment_intent: "pi_known" });
  const { send, calls } = fakeSender();
  assert.deepEqual(
    await handleDropshipDisputeEvent(db, "charge.dispute.created", dispute({ payment_intent: "pi_unknown" }), send, NOW),
    { dispute: "order_not_found" },
  );
  assert.deepEqual(
    await handleDropshipDisputeEvent(db, "charge.dispute.created", dispute({ payment_intent: null }), send, NOW),
    { dispute: "order_not_found" },
  );
  assert.equal(calls.length, 0);
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM gearswipe_dropship_orders WHERE stripe_dispute_id IS NOT NULL").get().n,
    0,
  );
});

test("dispute: mail failure releases the claim and never throws", async () => {
  const { sqlite, db } = createDb();
  const order = insertOrder(sqlite, { stripe_payment_intent: "pi_fail" });
  const { send, calls } = fakeSender([new Error("smtp down"), { success: false, reason: "rate_limited" }]);
  const first = await handleDropshipDisputeEvent(db, "charge.dispute.created", dispute({ payment_intent: "pi_fail" }), send, NOW);
  assert.equal(first.email, "failed");
  assert.equal(getRow(sqlite, order.id).dispute_opened_alerted_at, null);
  assert.equal(getRow(sqlite, order.id).stripe_dispute_id, "dp_test_1", "the dispute is still recorded");
  const second = await handleDropshipDisputeEvent(db, "charge.dispute.created", dispute({ payment_intent: "pi_fail" }), send, NOW);
  assert.equal(second.email, "failed");
  const third = await handleDropshipDisputeEvent(db, "charge.dispute.created", dispute({ payment_intent: "pi_fail" }), send, NOW);
  assert.equal(third.email, "sent");
  assert.equal(calls.length, 3);
});

test("dispute: live order alert has no TEST label and a live dashboard link", async () => {
  const { sqlite, db } = createDb();
  insertOrder(sqlite, { stripe_payment_intent: "pi_live", livemode: 1 });
  const { send, calls } = fakeSender();
  await handleDropshipDisputeEvent(db, "charge.dispute.created", dispute({ payment_intent: "pi_live" }), send, NOW);
  assert.doesNotMatch(calls[0].subject, /TEST/);
  assert.match(calls[0].text, /https:\/\/dashboard\.stripe\.com\/disputes\/dp_test_1/);
});

// ---------------------------------------------------------------------------
// Delay notice
// ---------------------------------------------------------------------------

test("delay: only paid or ordered_with_supplier; validates the date", async () => {
  const { sqlite, db } = createDb();
  const paid = insertOrder(sqlite);
  const ordered = insertOrder(sqlite, { status: "ordered_with_supplier" });
  assert.equal((await recordDelay(db, paid.id, { newShipDate: "2026-12-22", now: NOW })).ok, true);
  assert.equal((await recordDelay(db, ordered.id, { newShipDate: "2026-12-22", now: NOW })).ok, true);
  for (const status of ["pending", "shipped", "cancelled", "refunded", "expired"]) {
    const other = insertOrder(sqlite, { status });
    const result = await recordDelay(db, other.id, { newShipDate: "2026-12-22", now: NOW });
    assert.equal(result.ok, false);
    assert.equal(result.code, "invalid_transition", status);
    assert.equal(getRow(sqlite, other.id).promised_ship_date, null);
  }
  for (const bad of ["", "12/22/2026", "2026-02-30", "2026-12-14", "2028-01-01"]) {
    const result = await recordDelay(db, paid.id, { newShipDate: bad, now: NOW });
    assert.equal(result.code, "invalid_input", bad);
  }
  // Today (Eastern) is allowed.
  assert.equal((await recordDelay(db, paid.id, { newShipDate: "2026-12-15", now: NOW })).ok, true);
  assert.equal((await recordDelay(db, "missing", { newShipDate: "2026-12-22", now: NOW })).code, "not_found");
});

test("delay: buyer told once per date; a new date re-notifies", async () => {
  const { sqlite, db } = createDb();
  const order = insertOrder(sqlite);
  const { send, calls } = fakeSender();

  let result = await recordDelay(db, order.id, { newShipDate: "2026-12-22", note: "Petra backorder", now: NOW });
  assert.equal(result.order.status, "paid", "a delay doesn't change status");
  assert.equal(result.order.promised_ship_date, "2026-12-22");
  assert.match(result.order.operator_note, /Delayed to 2026-12-22: Petra backorder/);
  assert.equal(await sendBuyerDelayNotice(db, result.order, send, { ...SITE, now: NOW }), "sent");
  assert.equal(getRow(sqlite, order.id).delay_notified_at, NOW);

  const mail = calls[0];
  assert.equal(mail.to, "buyer@example.com");
  assert.equal(mail.replyTo, "support@gearswipe.com");
  assert.match(mail.subject, /^\[TEST\] Your GearSwipe order GS-.* is delayed$/);
  assert.match(mail.text, /ship by Tuesday, December 22, 2026/);
  assert.match(mail.text, /reply to this email and ask us to cancel/);
  assert.match(mail.text, /refund the full \$250\.00/);
  assert.doesNotMatch(mail.text, /Petra backorder/, "the note is internal");

  // Same date again: claim kept, no second email.
  result = await recordDelay(db, order.id, { newShipDate: "2026-12-22", now: NOW + 1000 });
  assert.equal(result.order.delay_notified_at, NOW);
  assert.equal(await sendBuyerDelayNotice(db, result.order, send, { ...SITE, now: NOW + 1000 }), "already_sent");
  assert.equal(calls.length, 1);

  // New date: claim cleared, buyer told again.
  result = await recordDelay(db, order.id, { newShipDate: "2027-01-05", now: NOW + 2000 });
  assert.equal(result.order.delay_notified_at, null);
  assert.equal(await sendBuyerDelayNotice(db, result.order, send, { ...SITE, now: NOW + 2000 }), "sent");
  assert.equal(calls.length, 2);
  assert.match(calls[1].text, /Tuesday, January 5, 2027/);
});

test("delay email escapes HTML", () => {
  const built = buildDelayEmail(
    { ...insertOrder(createDb().sqlite), product_name: "<b>Amp</b>", promised_ship_date: "2026-12-22" },
    SITE,
  );
  assert.ok(built.html.includes("&lt;b&gt;Amp&lt;/b&gt;"));
  assert.ok(!built.html.includes("<b>Amp</b>"));
});

// ---------------------------------------------------------------------------
// Resend
// ---------------------------------------------------------------------------

test("resend: status rules per email", async () => {
  const { sqlite, db } = createDb();
  const cases = [
    ["receipt", ["paid", "ordered_with_supplier", "shipped", "refunded", "cancelled"], ["pending", "expired"]],
    ["owner", ["paid", "ordered_with_supplier", "shipped", "refunded", "cancelled"], ["pending", "expired"]],
    ["shipped", ["shipped"], ["paid", "ordered_with_supplier", "cancelled", "refunded", "pending", "expired"]],
    ["cancelled", ["cancelled", "refunded"], ["paid", "ordered_with_supplier", "shipped", "pending", "expired"]],
  ];
  const columns = {
    receipt: "buyer_confirmed_at",
    owner: "operator_notified_at",
    shipped: "buyer_shipped_notified_at",
    cancelled: "buyer_cancelled_notified_at",
  };
  for (const [email, allowed, refused] of cases) {
    for (const status of allowed) {
      const order = insertOrder(sqlite, { status, [columns[email]]: NOW - 5, ...(status === "refunded" ? { refund_started_at: NOW, stripe_refund_id: "re_fixture" } : {}) });
      const result = await prepareResend(db, order.id, { email });
      assert.equal(result.ok, true, `${email} on ${status}`);
      assert.equal(getRow(sqlite, order.id)[columns[email]], null);
    }
    for (const status of refused) {
      const order = insertOrder(sqlite, { status, [columns[email]]: NOW - 5, ...(status === "refunded" ? { refund_started_at: NOW, stripe_refund_id: "re_fixture" } : {}) });
      const result = await prepareResend(db, order.id, { email });
      assert.equal(result.code, "invalid_transition", `${email} on ${status}`);
      assert.equal(getRow(sqlite, order.id)[columns[email]], NOW - 5, "claim untouched");
    }
  }
  const order = insertOrder(sqlite);
  assert.equal((await prepareResend(db, order.id, { email: "delay" })).code, "invalid_input");
  assert.equal((await prepareResend(db, "missing", { email: "receipt" })).code, "not_found");
});

test("resend: a failed email gets a second chance", async () => {
  const { sqlite, db } = createDb();
  const order = insertOrder(sqlite);
  const { send, calls } = fakeSender([{ success: true }, { success: true }]);
  assert.equal(await sendBuyerConfirmation(db, order, send, { ...SITE, now: NOW }), "sent");
  assert.equal(await sendBuyerConfirmation(db, order, send, { ...SITE, now: NOW }), "already_sent");
  const prepared = await prepareResend(db, order.id, { email: "receipt" });
  assert.equal(await sendBuyerConfirmation(db, prepared.order, send, { ...SITE, now: NOW + 1 }), "sent");
  assert.equal(calls.length, 2);

  const owner = await prepareResend(db, order.id, { email: "owner" });
  assert.equal(await sendOperatorOrderNotice(db, owner.order, send, { ...ADMIN, now: NOW + 2 }), "sent");

  const shipped = insertOrder(sqlite, { status: "shipped", tracking_carrier: "ups", tracking_ref: "1Z999" });
  const s1 = await prepareResend(db, shipped.id, { email: "shipped" });
  assert.equal(await sendBuyerShipped(db, s1.order, send, { ...SITE, now: NOW }), "sent");

  const refunded = insertOrder(sqlite, { status: "refunded", refund_started_at: NOW, stripe_refund_id: "re_fixture" });
  const r1 = await prepareResend(db, refunded.id, { email: "cancelled" });
  assert.equal(
    await sendBuyerCancelled(db, r1.order, send, { refunded: r1.order.status === "refunded", ...SITE, now: NOW }),
    "sent",
  );
  assert.match(calls.at(-1).text, /refunded \$250\.00/);
});

// ---------------------------------------------------------------------------
// Carrier label for "Other"
// ---------------------------------------------------------------------------

test("carrier: 'Other' keeps the typed name; normalized carrier still drives links", async () => {
  const { sqlite, db } = createDb();
  const order = insertOrder(sqlite);
  let result = await markShipped(db, order.id, {
    carrier: "other",
    carrierName: "OnTrac",
    trackingNumber: "D10011223344",
    now: NOW,
  });
  assert.equal(result.order.tracking_carrier, "other");
  assert.equal(result.order.tracking_carrier_label, "OnTrac");
  assert.equal(carrierLabelFor(result.order), "OnTrac");

  const built = buildShippedEmail(result.order, SITE);
  assert.match(built.text, /Carrier: OnTrac/);
  assert.doesNotMatch(built.text, /Carrier: other/i);
  assert.doesNotMatch(built.text, /Track your package/);

  // Typing the name into the carrier field works the same.
  const second = insertOrder(sqlite);
  result = await markShipped(db, second.id, { carrier: "LaserShip", trackingNumber: "LS123456", now: NOW });
  assert.equal(result.order.tracking_carrier, "other");
  assert.equal(result.order.tracking_carrier_label, "LaserShip");

  // A known carrier clears the label and gets its proper name.
  result = await markShipped(db, second.id, { carrier: "ups", carrierName: "ignored", trackingNumber: "1Z999AA1", now: NOW });
  assert.equal(result.order.tracking_carrier, "ups");
  assert.equal(result.order.tracking_carrier_label, null);
  assert.equal(carrierLabelFor(result.order), "UPS");
  assert.match(buildShippedEmail(result.order, SITE).text, /Track your package: https:\/\/www\.ups\.com/);

  // "other" with no name: no carrier line rather than "other".
  assert.equal(carrierLabelFor({ tracking_carrier: "other", tracking_carrier_label: null }), null);
  assert.equal(carrierLabelFor({ tracking_carrier: null, tracking_carrier_label: null }), null);
  assert.equal((await markShipped(db, order.id, { carrier: "other", carrierName: "x\u0001", trackingNumber: "D1001", now: NOW })).code, "invalid_input");
});

test("carrier: changing only the typed name re-sends the shipped email", async () => {
  const { sqlite, db } = createDb();
  const order = insertOrder(sqlite);
  const { send, calls } = fakeSender();
  let result = await markShipped(db, order.id, { carrier: "other", carrierName: "OnTrac", trackingNumber: "D1001", now: NOW });
  assert.equal(await sendBuyerShipped(db, result.order, send, { ...SITE, now: NOW }), "sent");
  result = await markShipped(db, order.id, { carrier: "other", carrierName: "OnTrac", trackingNumber: "D1001", now: NOW + 1 });
  assert.equal(await sendBuyerShipped(db, result.order, send, { ...SITE, now: NOW + 1 }), "already_sent");
  result = await markShipped(db, order.id, { carrier: "other", carrierName: "LaserShip", trackingNumber: "D1001", now: NOW + 2 });
  assert.equal(result.order.buyer_shipped_notified_at, null);
  assert.equal(await sendBuyerShipped(db, result.order, send, { ...SITE, now: NOW + 2 }), "sent");
  assert.match(calls[1].text, /Carrier: LaserShip/);
});

// ---------------------------------------------------------------------------
// FCC signal booster advisory
// ---------------------------------------------------------------------------

test("FCC advisory: only in receipts for signal boosters", () => {
  assert.equal(isSignalBooster("weBoost Drive Reach Signal Booster Kit"), true);
  assert.equal(isSignalBooster("SureCall Fusion2Go signal booster"), true);
  assert.equal(isSignalBooster("Pioneer head unit"), false);
  assert.equal(isSignalBooster("Bass Booster Amp"), false);

  const base = insertOrder(createDb().sqlite);
  const booster = buildBuyerConfirmationEmail(
    { ...base, product_name: "weBoost Drive Reach Signal Booster Kit" },
    SITE,
  );
  assert.ok(booster.text.includes(FCC_SIGNAL_BOOSTER_ADVISORY));
  assert.ok(booster.text.includes("BEFORE USE, you MUST REGISTER THIS DEVICE"));
  assert.ok(booster.text.includes("E911 location information may not be provided"));
  assert.ok(booster.html.includes("FCC notice for signal boosters"));
  assert.ok(booster.html.includes("at least 20 cm (8 inches) from any person"));
  assert.ok(booster.html.includes("provider&#39;s consent"), "advisory is HTML-escaped");

  const plain = buildBuyerConfirmationEmail(base, SITE);
  assert.ok(!plain.text.includes("REGISTER THIS DEVICE"));
  assert.ok(!plain.html.includes("FCC notice"));

  // Not in the shipped email.
  const shipped = buildShippedEmail(
    { ...base, product_name: "weBoost Signal Booster", status: "shipped", tracking_carrier: "ups", tracking_ref: "1Z1" },
    SITE,
  );
  assert.ok(!shipped.text.includes("REGISTER THIS DEVICE"));
});

// ---------------------------------------------------------------------------
// Cart orders: several lines paid in one Stripe payment
// ---------------------------------------------------------------------------

test("a dispute on a cart payment marks every line it paid for, and alerts once", async () => {
  const { sqlite, db } = createDb();
  const a = insertOrder(sqlite, { checkout_id: "dsc_cart1", stripe_payment_intent: "pi_cart_dispute" });
  const b = insertOrder(sqlite, {
    checkout_id: "dsc_cart1",
    stripe_session_id: null,
    stripe_payment_intent: "pi_cart_dispute",
  });
  const mail = fakeSender();
  const result = await handleDropshipDisputeEvent(
    db,
    "charge.dispute.created",
    dispute({ payment_intent: "pi_cart_dispute" }),
    mail.send,
    NOW,
  );
  assert.equal(result.dispute, "recorded");
  assert.equal(getRow(sqlite, a.id).stripe_dispute_id, "dp_test_1");
  assert.equal(getRow(sqlite, b.id).stripe_dispute_id, "dp_test_1");
  assert.equal(mail.calls.length, 1);
});

test("resend: a legacy unverified refund cannot send completion mail", async () => {
  const { sqlite, db } = createDb();
  const legacy = insertOrder(sqlite, { status: "refunded", stripe_refund_id: "re_legacy", buyer_cancelled_notified_at: NOW });
  assert.equal((await prepareResend(db, legacy.id, { email: "cancelled" })).code, "refund_unconfirmed");
  assert.equal(getRow(sqlite, legacy.id).buyer_cancelled_notified_at, NOW);
});
