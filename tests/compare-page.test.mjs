import assert from "node:assert/strict";
import test from "node:test";

import {
  COMPARE_INVENTORY_SQL,
  buildCompareGroups,
  loadCompareGroups,
  readModel,
} from "../lib/compare-specs.ts";
import { LISTED_INVENTORY_SQL } from "../lib/shop-catalog.ts";

/**
 * /compare is built from the supplier text of listed inventory. These rows
 * are the nine Petra launch items as they sit in production (Dec 16, 2026),
 * trimmed to the columns the compare page reads.
 */
function row(gs_id, category, price, gs_title, source_description, gs_description = "") {
  return {
    gs_id,
    gs_title,
    source_title: gs_title,
    gs_description,
    source_description,
    category,
    approved_selling_price_cents: price,
    external_purchase_url: null,
    source_url: null,
  };
}

const LAUNCH_ROWS = [
  row("inv_w3050", "Car stereos", 53000, "Pioneer DMH-W3050NEX 6.8\" Touchscreen Car Stereo",
    "Pioneer DMH-W3050NEX DMH-W3050NEX 6.8-In. L-Shape 2-DIN Digital Car Stereo, Touch Screen, BT, CarPlay/Android Auto, Wi-Fi, HD Radio, USB/Aux, SiriusXM Ready"),
  row("inv_wt5000", "Car stereos", 59999, "Pioneer DMH-WT5000NEX 9\" Floating Touchscreen Car Stereo",
    "Pioneer DMH-WT5000NEX DMH-WT5000NEX 9-In. 1-DIN Digital Car Stereo, Floating Touch Screen, BT, CarPlay/Android Auto, Wi-Fi, USB/Aux/AV, SiriusXM Ready"),
  row("inv_wt6000", "Car stereos", 110000, "Pioneer DMH-WT6000NEX 10.1\" Floating Touchscreen Car Stereo",
    "Pioneer DMH-WT6000NEX DMH-WT6000NEX 10.1-In. 1-DIN Digital Car Stereo, Floating Touch Screen, BT, CarPlay/Android Auto, Wi-Fi, USB/Aux/AV, SiriusXM Ready"),
  row("inv_wt8000", "Car stereos", 130000, "Pioneer Sphera DMH-WT8000NEX 10.1\" Floating Touchscreen Car Stereo",
    "Pioneer DMH-WT8000NEX DMH-WT8000NEX SPHERA 10.1-In. 1-DIN Digital Car Stereo, Floating Touch Screen, BT, CarPlay/Android Auto, Dolby Atmos, SiriusXM Ready"),
  row("inv_a2000", "Car subwoofers", 20000, "Pioneer TS-A2000LB 8\" Shallow-Mount Loaded Subwoofer",
    "Pioneer TS-A2000LB A-Series TS-A2000LB 8-In. 700-Watt-Max Shallow-Mount 2-Ohm Preloaded Subwoofer, Variable Configuration, Rigid Mesh Grille, Carpeted"),
  row("inv_a3000", "Car subwoofers", 28000, "Pioneer TS-A3000LB 12\" Shallow-Mount Loaded Subwoofer",
    "Pioneer TS-A3000LB A-Series TS-A3000LB 12-In. 1,500-Watt-Max Shallow-Mount 2-Ohm Preloaded Subwoofer, Variable Configuration, Rigid Mesh Grille, Carpeted"),
  row("inv_wx1210", "Car subwoofers", 37000, "Pioneer TS-WX1210A 12\" Powered Subwoofer",
    "Pioneer TS-WX1210A WX Series TS-WX1210A 12-In. 1,300-Watt-Max Sealed Subwoofer with Built-in Class D Amp and Wired Bass Knob, Variable Configuration, Carpeted"),
  row("inv_15k", "Cell signal boosters", 89999, "HiBoost 15K Smart Link Cell Signal Booster",
    "HiBoost F20G-5S-IoT 15K Smart Link Cell Phone Signal Booster, F20G-5S-IoT"),
  row("inv_homelite", "Cell signal boosters", 34999, "HiBoost Home Lite 5G Cell Signal Booster",
    "HiBoost F10GB-5S-BTW Home Lite In-Building Cellular Signal Booster for Home and Office Buildings up to 2,000 Sq. Ft., 5G, F10GB-5S-BTW"),
];

/** The launch items sell through GearSwipe checkout (DROPSHIP_CHECKOUT_ENABLED="1"). */
const SELLING = { dropshipCheckout: true };

function cells(group, gsId) {
  const entry = group.products.find((p) => p.product.id === gsId);
  assert.ok(entry, `missing ${gsId}`);
  return Object.fromEntries(entry.cells.map((c) => [c.label, c.value]));
}

test("compare reuses the /shop listing gates instead of copying them", () => {
  assert.ok(COMPARE_INVENTORY_SQL.startsWith("SELECT source_description, "));
  assert.ok(COMPARE_INVENTORY_SQL.endsWith(LISTED_INVENTORY_SQL.replace(/^SELECT /, "")));
});

test("the nine launch items group into three side-by-side tables, cheapest first", () => {
  const groups = buildCompareGroups(LAUNCH_ROWS, SELLING);
  assert.deepEqual(groups.map((g) => g.id), ["car-stereos", "car-subwoofers", "cell-signal-boosters"]);
  assert.deepEqual(groups.map((g) => g.products.length), [4, 3, 2]);
  assert.deepEqual(
    groups[0].products.map((p) => p.product.priceLabel),
    ["$530.00", "$599.99", "$1,100.00", "$1,300.00"],
  );
});

test("stereo specs come straight from the supplier text", () => {
  const [stereos] = buildCompareGroups(LAUNCH_ROWS, SELLING);
  assert.deepEqual(cells(stereos, "inv_w3050"), {
    Screen: '6.8"',
    "Dash fit": "Double-DIN",
    "Screen style": "L-shape, in-dash",
    "Apple CarPlay": "Yes",
    "Android Auto": "Yes",
    Bluetooth: "Yes",
    "Wi-Fi": "Yes",
    "HD Radio": "Yes",
    "Dolby Atmos": null,
    "SiriusXM ready": "Yes",
    Inputs: "USB, Aux",
  });
  const sphera = cells(stereos, "inv_wt8000");
  assert.equal(sphera.Screen, '10.1"');
  assert.equal(sphera["Dash fit"], "Single-DIN");
  assert.equal(sphera["Dolby Atmos"], "Yes");
  // The supplier line for the Sphera does not mention Wi-Fi or inputs: shown as not listed, never guessed.
  assert.equal(sphera["Wi-Fi"], null);
  assert.equal(sphera.Inputs, null);
});

test("subwoofer and booster specs, with unknowns left empty", () => {
  const [, subs, boosters] = buildCompareGroups(LAUNCH_ROWS, SELLING);
  assert.deepEqual(cells(subs, "inv_wx1210"), {
    "Driver size": '12"',
    "Peak power": "1,300 W",
    Impedance: null,
    Enclosure: "Sealed, carpeted",
    "Built-in amp": "Yes, Class D",
    "Bass knob": "Wired remote",
  });
  assert.equal(cells(subs, "inv_a2000")["Peak power"], "700 W");
  assert.equal(cells(subs, "inv_a2000").Enclosure, "Shallow-mount, carpeted");
  assert.equal(cells(boosters, "inv_homelite").Coverage, "Up to 2,000 sq. ft.");
  assert.equal(cells(boosters, "inv_15k").Coverage, null);
  assert.equal(cells(boosters, "inv_15k")["App / smart control"], "Yes");
});

test("model numbers are read from the supplier text", () => {
  assert.equal(readModel(LAUNCH_ROWS[0].source_description), "DMH-W3050NEX");
  assert.equal(readModel(LAUNCH_ROWS[4].source_description), "TS-A2000LB");
  assert.equal(readModel(LAUNCH_ROWS[7].source_description), "F20G-5S-IoT");
  assert.equal(readModel(LAUNCH_ROWS[8].source_description), "F10GB-5S-BTW");
});

test("a category with a single listed product gets no table", () => {
  const groups = buildCompareGroups(LAUNCH_ROWS.filter((r) => r.gs_id !== "inv_homelite"), SELLING);
  assert.deepEqual(groups.map((g) => g.id), ["car-stereos", "car-subwoofers"]);
});

test("a database failure shows no comparisons instead of breaking the page", async () => {
  const db = { prepare() { return { all: async () => { throw new Error("no such table"); } }; } };
  const original = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await loadCompareGroups(db, {}), []);
    assert.deepEqual(await loadCompareGroups(undefined, {}), []);
  } finally {
    console.error = original;
  }
});

test("specs and model come only from supplier text, never GearSwipe's edited copy", () => {
  const rows = [
    row("inv_a", "Car stereos", 50000, "Stereo A", "", 'GearSwipe copy: DMH-X1000 with a 7-inch screen, CarPlay and Wi-Fi.'),
    row("inv_b", "Car stereos", 60000, "Stereo B", "Pioneer DMH-W3050NEX 6.8-In. 2-DIN Digital Car Stereo, CarPlay/Android Auto"),
  ];
  const [stereos] = buildCompareGroups(rows, SELLING);
  const a = stereos.products.find((p) => p.product.id === "inv_a");
  assert.equal(a.model, null);
  assert.ok(a.cells.every((c) => c.value === null));
});

test("products a shopper can't buy right now are left out of the tables", () => {
  // Checkout off and no external link: /shop shows these as "Not yet available".
  assert.deepEqual(buildCompareGroups(LAUNCH_ROWS, { dropshipCheckout: false }), []);
  // One stereo with a cleared external link is still not enough for a table.
  const oneLinked = LAUNCH_ROWS.map((r) =>
    r.gs_id === "inv_w3050" ? { ...r, external_purchase_url: "https://www.amazon.com/dp/example" } : r,
  );
  assert.deepEqual(buildCompareGroups(oneLinked, { dropshipCheckout: false }), []);
  // Two buyable stereos make a table of just those two.
  const twoLinked = oneLinked.map((r) =>
    r.gs_id === "inv_wt5000" ? { ...r, external_purchase_url: "https://www.amazon.com/dp/example2" } : r,
  );
  const groups = buildCompareGroups(twoLinked, { dropshipCheckout: false });
  assert.deepEqual(groups.map((g) => g.id), ["car-stereos"]);
  assert.deepEqual(groups[0].products.map((p) => p.product.id), ["inv_w3050", "inv_wt5000"]);
});
