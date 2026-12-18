import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  buildBuyerConfirmationEmail,
  buildCancelledEmail,
  buildOperatorOrderEmail,
  buildShippedEmail,
  normalizeCarrier,
  orderNumber,
  sendBuyerCancelled,
  sendBuyerConfirmation,
  sendBuyerShipped,
  sendOperatorOrderNotice,
  trackingUrlFor,
} from "../lib/dropship-notifications.ts";

const migrations = [
  "0011_inventory_manager.sql",
  "0012_inventory_external_purchase_url.sql",
  "0013_dropship_orders.sql",
  "0014_dropship_order_notifications.sql",
  "0015_dropship_order_ops.sql",
  "0016_dropship_hold_owner.sql",
  "0017_dropship_order_tax.sql",
  "0018_dropship_checkout_groups.sql",
].map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));

const NOW = Date.UTC(2026, 11, 15, 20, 0, 0);
const SITE = { siteOrigin: "https://gearswipe.com/", supportEmail: "support@gearswipe.com" };
const ADMIN = { adminOrdersUrl: "https://gearswipe.com/admin/dropship-orders" };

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
function makeOrder(overrides = {}) {
  seq += 1;
  return {
    id: `dso_0123456789abcdef${String(seq).padStart(8, "0")}`,
    gs_id: `inv_test_${seq}`,
    source_provider: "petra",
    source_sku: `PIOSKU${seq}`,
    product_name: "Pioneer 6.5in Speakers",
    quantity: 2,
    amount_cents: 25000,
    currency: "usd",
    stripe_session_id: `cs_test_${seq}`,
    stripe_payment_intent: `pi_test_${seq}`,
    status: "paid",
    buyer_email: "buyer@example.com",
    buyer_name: "Jordan Buyer",
    shipping_json: JSON.stringify({
      name: "Jordan Buyer",
      phone: "+15165550123",
      address: {
        line1: "12 Main St",
        line2: "Apt 4",
        city: "Islip",
        state: "NY",
        postal_code: "11751",
        country: "US",
      },
    }),
    created_at: NOW - 60_000,
    updated_at: NOW - 60_000,
    paid_at: NOW - 30_000,
    livemode: 0,
    tracking_carrier: null,
    tracking_ref: null,
    ...overrides,
  };
}

function insertOrder(sqlite, order) {
  const columns = [
    "id", "gs_id", "source_provider", "source_sku", "product_name", "quantity",
    "amount_cents", "currency", "stripe_session_id", "stripe_payment_intent", "status",
    "buyer_email", "buyer_name", "shipping_json", "created_at", "updated_at", "paid_at",
    "livemode", "tracking_carrier", "tracking_ref",
  ];
  sqlite
    .prepare(
      `INSERT INTO gearswipe_dropship_orders (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    )
    .run(...columns.map((c) => order[c] ?? null));
  return order;
}

function column(sqlite, id, name) {
  return sqlite.prepare(`SELECT ${name} AS v FROM gearswipe_dropship_orders WHERE id = ?`).get(id).v;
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

test("tracking URLs for each carrier, null for other", () => {
  assert.equal(trackingUrlFor("ups", "1Z 999"), "https://www.ups.com/track?tracknum=1Z%20999");
  assert.equal(
    trackingUrlFor("usps", "9400111899223"),
    "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223",
  );
  assert.equal(trackingUrlFor("fedex", "7489&x"), "https://www.fedex.com/fedextrack/?trknbr=7489%26x");
  assert.match(trackingUrlFor("dhl", "123"), /^https:\/\/www\.dhl\.com\/.*tracking-id=123/);
  assert.equal(trackingUrlFor("other", "123"), null);
  assert.equal(trackingUrlFor("ups", "   "), null);
});

test("normalizeCarrier and orderNumber", () => {
  assert.equal(normalizeCarrier(" UPS "), "ups");
  assert.equal(normalizeCarrier("U.S.P.S."), "usps");
  assert.equal(normalizeCarrier("FedEx Ground"), "fedex");
  assert.equal(normalizeCarrier("DHL Express"), "dhl");
  assert.equal(normalizeCarrier("OnTrac"), "other");
  assert.equal(orderNumber({ id: "dso_aaaaaaaabbbbbbbbcc12ef34" }), "GS-CC12EF34");
});

test("order values are HTML-escaped", () => {
  const order = makeOrder({
    buyer_name: "<script>alert(1)</script>",
    product_name: "Amp <b>500W</b>",
    tracking_carrier: "ups",
    tracking_ref: "<img src=x>",
    shipping_json: JSON.stringify({
      name: "<script>alert(1)</script>",
      phone: "<script>p</script>",
      address: { line1: "<script>evil()</script>", city: "A&B", state: "NY", postal_code: "1", country: "US" },
    }),
  });
  const emails = [
    buildOperatorOrderEmail(order, ADMIN),
    buildBuyerConfirmationEmail(order, SITE),
    buildShippedEmail(order, SITE),
    buildCancelledEmail(order, { ...SITE, refunded: true }),
  ];
  for (const email of emails) {
    assert.doesNotMatch(email.html, /<script/i);
    assert.doesNotMatch(email.html, /<img/i);
    assert.doesNotMatch(email.html, /<b>500W/);
    assert.ok(email.text.length > 0);
  }
  assert.match(emails[0].html, /&lt;script&gt;evil\(\)&lt;\/script&gt;/);
  assert.match(emails[0].html, /A&amp;B/);
  assert.match(emails[1].html, /Amp &lt;b&gt;500W&lt;\/b&gt;/);
});

test("test mode adds subject prefix and banner; live mode has neither", () => {
  const testOrder = makeOrder({ livemode: 0 });
  const liveOrder = makeOrder({ livemode: 1 });
  const builders = [
    [(o) => buildBuyerConfirmationEmail(o, SITE), "This is a test order. No money was charged."],
    [(o) => buildShippedEmail(o, SITE), "This is a test order. No money was charged."],
    [(o) => buildCancelledEmail(o, { ...SITE, refunded: false }), "This is a test order. No money was charged."],
    [
      (o) => buildOperatorOrderEmail(o, ADMIN),
      "Test order: placed with a Stripe test card. Do not order from the supplier.",
    ],
  ];
  for (const [build, banner] of builders) {
    const t = build(testOrder);
    assert.ok(t.subject.startsWith("[TEST] "), t.subject);
    assert.ok(t.text.startsWith(banner), t.text);
    assert.ok(t.html.includes(banner));
    const l = build(liveOrder);
    assert.ok(!l.subject.includes("[TEST]"), l.subject);
    assert.ok(!l.text.includes(banner));
    assert.ok(!l.html.includes(banner));
    assert.doesNotMatch(l.text, /test order/i);
  }
  // Missing livemode counts as test.
  assert.ok(buildBuyerConfirmationEmail(makeOrder({ livemode: undefined }), SITE).subject.startsWith("[TEST] "));
});

test("owner email has everything needed for the supplier order", () => {
  const order = makeOrder({ livemode: 1, source_sku: "PIO-TS-A1681F" });
  const email = buildOperatorOrderEmail(order, ADMIN);
  for (const body of [email.text, email.html]) {
    assert.ok(body.includes("PIO-TS-A1681F"));
    assert.ok(body.includes("+15165550123"));
    assert.ok(body.includes(ADMIN.adminOrdersUrl));
    assert.ok(body.includes(orderNumber(order)));
    assert.ok(body.includes(order.stripe_session_id));
    assert.ok(body.includes("$250.00"));
    assert.ok(body.includes("12 Main St"));
    assert.ok(body.includes("Apt 4"));
  }
  assert.match(email.text, /Quantity: 2/);
});

test("buyer emails never include the phone; receipt link only with a session id", () => {
  const order = makeOrder({ livemode: 1, tracking_carrier: "UPS", tracking_ref: "1Z999" });
  const receipt = buildBuyerConfirmationEmail(order, SITE);
  const shipped = buildShippedEmail(order, SITE);
  const cancelled = buildCancelledEmail(order, { ...SITE, refunded: true });
  for (const email of [receipt, shipped, cancelled]) {
    assert.ok(!email.text.includes("5550123"));
    assert.ok(!email.html.includes("5550123"));
  }
  assert.ok(receipt.text.includes(`https://gearswipe.com/shop/checkout/success?session_id=${order.stripe_session_id}`));
  assert.match(receipt.text, /supplier's warehouse/);
  assert.ok(receipt.text.includes("support@gearswipe.com"));
  assert.ok(receipt.subject.includes("GearSwipe"));
  const noSession = buildBuyerConfirmationEmail(makeOrder({ stripe_session_id: null }), SITE);
  assert.ok(!noSession.text.includes("/shop/checkout/success"));
  assert.ok(!noSession.html.includes("/shop/checkout/success"));

  assert.match(shipped.text, /Carrier: UPS/);
  assert.match(shipped.text, /Tracking number: 1Z999/);
  assert.ok(shipped.html.includes("https://www.ups.com/track?tracknum=1Z999"));
  const otherCarrier = buildShippedEmail(makeOrder({ tracking_carrier: "OnTrac", tracking_ref: "C1" }), SITE);
  assert.match(otherCarrier.text, /Carrier: OnTrac/);
  assert.ok(!otherCarrier.html.includes("<a href=\"https://www.ups"));
});

test("cancel email: refund wording only when refunded", () => {
  const order = makeOrder({ livemode: 1 });
  const refunded = buildCancelledEmail(order, { ...SITE, refunded: true });
  assert.match(refunded.text, /refunded \$250\.00 to your original payment method/);
  assert.match(refunded.text, /5–10 business days/);
  assert.match(refunded.html, /5–10 business days/);
  const notRefunded = buildCancelledEmail(order, { ...SITE, refunded: false });
  assert.doesNotMatch(notRefunded.text, /refund/i);
  assert.doesNotMatch(notRefunded.text, /business days/);
  assert.doesNotMatch(notRefunded.html, /refund/i);
  assert.match(notRefunded.text, /cancelled/);
});

const senders = [
  ["operator", sendOperatorOrderNotice, "operator_notified_at", ADMIN],
  ["confirmation", sendBuyerConfirmation, "buyer_confirmed_at", SITE],
  ["shipped", sendBuyerShipped, "buyer_shipped_notified_at", SITE],
  ["cancelled", sendBuyerCancelled, "buyer_cancelled_notified_at", { ...SITE, refunded: true }],
];

for (const [label, sendFn, col, opts] of senders) {
  test(`${label}: sends exactly once`, async () => {
    const { sqlite, db } = createDb();
    const order = insertOrder(sqlite, makeOrder({ tracking_carrier: "usps", tracking_ref: "94001" }));
    const { send, calls } = fakeSender();
    assert.equal(await sendFn(db, order, send, { ...opts, now: NOW }), "sent");
    assert.equal(await sendFn(db, order, send, { ...opts, now: NOW + 1000 }), "already_sent");
    assert.equal(calls.length, 1);
    assert.equal(column(sqlite, order.id, col), NOW);
    const msg = calls[0];
    assert.ok(msg.subject && msg.html && msg.text);
    if (label === "operator") {
      assert.deepEqual(msg.to, ["support@gearswipe.com", "ops@gearswipe.com"]);
      assert.deepEqual(msg.cc, ["rmarston@rmarston.com"]);
      assert.equal(msg.from, "no-reply@gearswipe.com");
    } else {
      assert.equal(msg.to, "buyer@example.com");
      assert.equal(msg.from, "no-reply@gearswipe.com");
      assert.equal(msg.replyTo, "support@gearswipe.com");
      assert.equal(msg.cc, undefined);
    }
  });

  test(`${label}: failure releases the claim so a retry sends`, async () => {
    const { sqlite, db } = createDb();
    const order = insertOrder(sqlite, makeOrder());
    const { send, calls } = fakeSender([
      { success: false, reason: "provider_error", error: "boom" },
      new Error("network down"),
      { success: true },
    ]);
    const quiet = console.error;
    console.error = () => {};
    try {
      assert.equal(await sendFn(db, order, send, { ...opts, now: NOW }), "failed");
      assert.equal(column(sqlite, order.id, col), null);
      assert.equal(await sendFn(db, order, send, { ...opts, now: NOW + 1 }), "failed");
      assert.equal(column(sqlite, order.id, col), null);
    } finally {
      console.error = quiet;
    }
    assert.equal(await sendFn(db, order, send, { ...opts, now: NOW + 2 }), "sent");
    assert.equal(column(sqlite, order.id, col), NOW + 2);
    assert.equal(calls.length, 3);
  });
}

for (const [label, sendFn, col, opts] of senders.slice(1)) {
  test(`${label}: no_recipient without a buyer email, column untouched`, async () => {
    const { sqlite, db } = createDb();
    const order = insertOrder(sqlite, makeOrder({ buyer_email: null }));
    const { send, calls } = fakeSender();
    assert.equal(await sendFn(db, order, send, { ...opts, now: NOW }), "no_recipient");
    assert.equal(calls.length, 0);
    assert.equal(column(sqlite, order.id, col), null);
    assert.equal(
      await sendFn(db, { ...order, buyer_email: "  " }, send, { ...opts, now: NOW }),
      "no_recipient",
    );
  });
}

test("operator notice still sends without a buyer email", async () => {
  const { sqlite, db } = createDb();
  const order = insertOrder(sqlite, makeOrder({ buyer_email: null }));
  const { send, calls } = fakeSender();
  assert.equal(await sendOperatorOrderNotice(db, order, send, { ...ADMIN, now: NOW }), "sent");
  assert.equal(calls.length, 1);
});

test("a taxed order's receipt shows price, sales tax and the total paid", () => {
  const order = makeOrder({ livemode: 1, amount_cents: 25000, tax_cents: 2156, total_cents: 27156 });
  const receipt = buildBuyerConfirmationEmail(order, SITE);
  assert.match(receipt.text, /Item price: \$250\.00/);
  assert.match(receipt.text, /Sales tax: \$21\.56/);
  assert.match(receipt.text, /Amount paid: \$271\.56/);
  assert.match(receipt.html, /Sales tax/);
  const owner = buildOperatorOrderEmail(order, ADMIN);
  assert.match(owner.text, /Amount paid: \$271\.56/);
  assert.match(owner.text, /Sales tax collected \(included above\): \$21\.56/);
  const untaxed = buildBuyerConfirmationEmail(makeOrder({ livemode: 1, amount_cents: 25000 }), SITE);
  assert.doesNotMatch(untaxed.text, /Sales tax/);
  assert.match(untaxed.text, /Amount paid: \$250\.00/);
});

test("a cart order sends one owner notice and one receipt listing every item", async () => {
  const lead = makeOrder({ checkout_id: "dsc_mail", product_name: "Pioneer head unit", amount_cents: 25000, tax_cents: 2000, total_cents: 27000, quantity: 1 });
  const second = makeOrder({
    checkout_id: "dsc_mail",
    stripe_session_id: null,
    product_name: "HiBoost 15K Smart Link Signal Booster",
    source_sku: "HIBOOST15K",
    amount_cents: 30000,
    tax_cents: 2400,
    total_cents: 32400,
    quantity: 1,
  });
  const lines = [lead, second];

  const owner = buildOperatorOrderEmail(lead, { adminOrdersUrl: "https://gearswipe.com/admin/orders", lines });
  assert.match(owner.subject, /\(2 items\)/);
  assert.match(owner.text, /- Pioneer head unit \(supplier SKU PIOSKU\d+\): \$250\.00/);
  assert.match(owner.text, /- HiBoost 15K Smart Link Signal Booster \(supplier SKU HIBOOST15K\): \$300\.00/);
  assert.match(owner.text, /Amount paid: \$594\.00/);
  assert.match(owner.text, /Sales tax collected \(included above\): \$44\.00/);

  const buyer = buildBuyerConfirmationEmail(lead, { siteOrigin: "https://gearswipe.com", supportEmail: "support@gearswipe.com", lines });
  assert.match(buyer.text, /Items:\n- Pioneer head unit: \$250\.00\n- HiBoost 15K Smart Link Signal Booster: \$300\.00/);
  assert.match(buyer.text, /Amount paid: \$594\.00/);
  assert.match(buyer.text, /FCC notice for signal boosters/);
  assert.match(buyer.text, new RegExp(`session_id=${lead.stripe_session_id}`));

  const cancelled = buildCancelledEmail(lead, { refunded: true, siteOrigin: "https://gearswipe.com", supportEmail: "support@gearswipe.com", lines });
  assert.match(cancelled.text, /for Pioneer head unit and HiBoost 15K Smart Link Signal Booster has been cancelled/);
  assert.match(cancelled.text, /refunded \$594\.00/);
  const one = buildCancelledEmail(second, { refunded: true, siteOrigin: "https://gearswipe.com", supportEmail: "support@gearswipe.com" });
  assert.match(one.text, /HiBoost 15K Smart Link Signal Booster from your order .* has been cancelled/);
  assert.match(one.text, /refunded \$324\.00/);
});
