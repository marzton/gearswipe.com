import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("product page renders the stay-in-view buy bar against its inline buy box", () => {
  const page = read("app/shop/[slug]/page.tsx");
  assert.match(page, /<StickyBuyBar/);
  assert.match(page, /id=\{BUY_BOX_ID\}/);
  // The bar waits for the Buy action itself, not just the top of the box.
  assert.match(page, /<div id=\{BUY_ACTION_ID\}>/);
  assert.match(page, /targetId=\{BUY_ACTION_ID\}/);
});

test("inline Buy button and buy bar share one dropship checkout path", () => {
  const bar = read("components/sticky-buy-bar.tsx");
  const button = read("components/dropship-buy-button.tsx");
  const hook = read("components/use-dropship-checkout.tsx");
  assert.match(bar, /useDropshipCheckout/);
  assert.match(button, /useDropshipCheckout/);
  assert.doesNotMatch(bar, /fetch\(/);
  assert.doesNotMatch(button, /fetch\(/);
  assert.match(hook, /\/api\/store\/dropship-checkout/);
  // One shared in-flight state for both buttons on a product page.
  assert.match(hook, /export function DropshipCheckoutProvider/);
  assert.match(hook, /if \(busy\) return;/);
  assert.match(read("app/shop/[slug]/page.tsx"), /<DropshipCheckoutProvider productId=\{product\.id\}>/);
});

test("buy bar hides once the inline buy box is reached, so one Buy button shows", () => {
  const bar = read("components/sticky-buy-bar.tsx");
  assert.match(bar, /IntersectionObserver/);
  assert.match(bar, /!entry\.isIntersecting && entry\.boundingClientRect\.top > 0/);
  assert.match(bar, /inert=\{!visible\}/);
  assert.match(bar, /threshold: 1/);
  assert.match(bar, /rootMargin: `0px 0px -\$\{barHeight\}px 0px`/);
  // Only the inline button's message is a live region.
  assert.doesNotMatch(bar, /role="alert"/);
});

test("shop catalog renders one titled section per category", () => {
  const catalog = read("components/storefront-catalog.tsx");
  assert.match(catalog, /sections\.map/);
  assert.match(catalog, /\{section\.category\}/);
  assert.match(catalog, /categoryAnchor/);
  // Section ids stay unique even when two labels slug the same.
  assert.match(catalog, /id=\{section\.anchor\}/);
  assert.match(catalog, /`\$\{base\}-\$\{earlier \+ 1\}`/);
  // External products lead only when they have a real purchase link.
  assert.match(catalog, /product\.actionType === "external" && Boolean\(product\.externalPurchaseUrl\)/);
});

test("home page slider takes buyable listed products, one category at a time", async () => {
  const { launchSlides, launchHeadline } = await import("../lib/launch-slides.ts");
  const p = (id, category, priceCents, extra = {}) => ({
    id,
    name: id,
    category,
    priceCents,
    priceLabel: `$${priceCents / 100}`,
    description: "",
    actionLabel: "Buy now",
    actionType: "dropship",
    badge: "Dropship",
    ...extra,
  });
  const slides = launchSlides([
    p("stereo-b", "Car stereos", 59999),
    p("stereo-a", "Car stereos", 53000),
    p("sub-a", "Car subwoofers", 20000),
    p("booster-a", "Cell signal boosters", 34999),
    p("not-yet", "Car stereos", 1000, { actionType: "external" }),
    p("quote", "Configured systems", null, { actionType: "quote" }),
  ]);
  assert.deepEqual(
    slides.map((slide) => slide.id),
    ["stereo-a", "sub-a", "booster-a", "stereo-b"],
  );
  assert.equal(launchHeadline(slides), "Car stereos, car subwoofers and cell signal boosters.");
  assert.equal(launchHeadline([]), "");
});

test("home page shows the slider when listed products exist and keeps the plate otherwise", () => {
  const home = read("app/page.tsx");
  assert.match(home, /<LaunchSlider slides=\{slides\}/);
  assert.match(home, /slides\.length > 0 \?/);
  assert.match(home, /loadListedInventoryProducts/);
  const slider = read("components/launch-slider.tsx");
  assert.match(slider, /prefers-reduced-motion/);
  // A visible Pause / Play control for the automatic advance.
  assert.match(slider, /aria-pressed=\{stopped\}/);
  assert.match(slider, /\{stopped \? "Play" : "Pause"\}/);
  for (const handler of ["onWheel", "onPointerDown", "onKeyDown", "onTouchStart"]) {
    assert.match(slider, new RegExp(`${handler}=\\{\\(\\) => setStopped\\(true\\)\\}`));
  }
  assert.match(slider, /\/shop\/\$\{encodeURIComponent\(slide\.id\)\}/);
});

test("top menu no longer lists Journal or Build a PC", () => {
  const header = read("components/SiteHeader.tsx");
  const nav = header.slice(header.indexOf("const NAV_LINKS"), header.indexOf("];"));
  assert.doesNotMatch(nav, /Journal|Build a PC/);
  assert.match(nav, /label: "Shop"/);
});
