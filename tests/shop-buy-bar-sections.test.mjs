import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("product page renders the stay-in-view buy bar against its inline buy box", () => {
  const page = read("app/shop/[slug]/page.tsx");
  assert.match(page, /<StickyBuyBar/);
  assert.match(page, /id=\{BUY_BOX_ID\}/);
  assert.match(page, /targetId=\{BUY_BOX_ID\}/);
});

test("inline Buy button and buy bar share one dropship checkout path", () => {
  const bar = read("components/sticky-buy-bar.tsx");
  const button = read("components/dropship-buy-button.tsx");
  const hook = read("components/use-dropship-checkout.ts");
  assert.match(bar, /useDropshipCheckout/);
  assert.match(button, /useDropshipCheckout/);
  assert.doesNotMatch(bar, /fetch\(/);
  assert.doesNotMatch(button, /fetch\(/);
  assert.match(hook, /\/api\/store\/dropship-checkout/);
});

test("buy bar hides once the inline buy box is reached, so one Buy button shows", () => {
  const bar = read("components/sticky-buy-bar.tsx");
  assert.match(bar, /IntersectionObserver/);
  assert.match(bar, /!entry\.isIntersecting && entry\.boundingClientRect\.top > 0/);
  assert.match(bar, /inert=\{!visible\}/);
});

test("shop catalog renders one titled section per category", () => {
  const catalog = read("components/storefront-catalog.tsx");
  assert.match(catalog, /sections\.map/);
  assert.match(catalog, /\{section\.category\}/);
  assert.match(catalog, /categoryAnchor/);
});
