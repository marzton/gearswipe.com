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

test("inline Buy button, buy bar and shop cards share one add-to-cart path", () => {
  const bar = read("components/sticky-buy-bar.tsx");
  const button = read("components/dropship-buy-button.tsx");
  const catalog = read("components/storefront-catalog.tsx");
  const hook = read("components/use-dropship-checkout.tsx");
  for (const source of [bar, button, catalog]) {
    assert.match(source, /useDropshipAddToCart/);
  }
  assert.doesNotMatch(bar, /fetch\(/);
  assert.doesNotMatch(button, /fetch\(/);
  // Buy now never starts a Stripe checkout from a product page or card.
  assert.doesNotMatch(catalog, /\/api\/store\/dropship-checkout/);
  assert.match(hook, /\/api\/store\/dropship-availability/);
  assert.match(hook, /addDropshipToCart/);
  assert.match(hook, /showCartSpray/);
  // A ref lock, released only after the spray fades: one tap, one add.
  assert.match(hook, /if \(locked\.current\) return;/);
  assert.match(hook, /window\.setTimeout\(\(\) => \{\s*locked\.current = false;/);
  assert.match(hook, /export function DropshipCartProvider/);
  assert.match(read("app/shop/[slug]/page.tsx"), /<DropshipCartProvider productId=\{product\.id\}>/);
});

test("the added-to-cart spray is mounted once, takes no taps and is announced", () => {
  const spray = read("components/cart-spray.tsx");
  assert.match(read("app/layout.tsx"), /<CartSprayOverlay \/>/);
  assert.match(spray, /pointer-events-none fixed inset-0/);
  assert.match(spray, /aria-live="polite"/);
  assert.match(read("app/globals.css"), /@keyframes gs-spray-burst/);
});

test("every shop card's image and name open the item's own page", () => {
  const catalog = read("components/storefront-catalog.tsx");
  const links = catalog.match(/<Link\s+href=\{`\/shop\/\$\{encodeURIComponent\(product\.id\)\}`\}/g) ?? [];
  // One link per card: the title sits on the overlay band inside the image
  // link, so the image and the name open the item's page together.
  assert.equal(links.length, 1);
  assert.doesNotMatch(catalog, /product\.actionType === "dropship" \? \(\s*<Link/);
  // The image link is a real link for keyboard and screen-reader users too.
  assert.doesNotMatch(catalog, /tabIndex=\{-1\} aria-hidden="true"/);
  assert.match(catalog, /aria-label=\{`View \$\{product\.name\}`\}/);
});

test("shop cards carry the title overlay band and read photos as a list", () => {
  const catalog = read("components/storefront-catalog.tsx");
  // Robert's overlay spec: full-width band, 55% of the image height,
  // Carbon Obsidian at 45% opacity, title set on the band.
  assert.match(catalog, /h-\[55%\]/);
  assert.match(catalog, /bg-gs-obsidian\/45/);
  assert.match(catalog, /inset-x-0 bottom-0/);
  // Photos resolve through the data layer's image list (lead + hover swap),
  // at a uniform 4:5 with object-contain — never stretched, never cropped.
  assert.match(catalog, /productImageList\(product\)/);
  assert.match(catalog, /aspect-\[4\/5\]/);
  assert.match(catalog, /object-contain/);
  assert.doesNotMatch(catalog, /object-cover/);
});

test("the custom PC build page and its links are gone", () => {
  const sources = [
    "components/SiteFooter.tsx",
    "components/SiteHeader.tsx",
    "components/sticky-buy-bar.tsx",
    "components/storefront-catalog.tsx",
    "app/shop/[slug]/page.tsx",
    "lib/sitemap-entries.ts",
    "lib/store-catalog.ts",
  ];
  for (const path of sources) assert.doesNotMatch(read(path), /custom-pc/, path);
  assert.throws(() => read("app/build/custom-pc/page.tsx"));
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

test("shop catalog renders one grid filtered by a horizontal category bar", () => {
  const catalog = read("components/storefront-catalog.tsx");
  // The Gemini Clean Catalog layout: a single flat grid the category bar
  // filters — no sidebar and no per-category titled sections.
  assert.match(catalog, /visibleProducts\.map\(renderCard\)/);
  assert.match(catalog, /aria-pressed=\{activeCategory === category\}/);
  assert.doesNotMatch(catalog, /sections\.map/);
  assert.doesNotMatch(catalog, /categoryAnchor/);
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

test("the cart pays for every gear item in one checkout", () => {
  const cart = read("app/cart/page.tsx");
  assert.match(cart, /startDropshipCheckout\(\s*gearLines\.map\(\(line\) => line\.productId\)/);
  assert.match(cart, /if \(paying \|\| gearLines\.length === 0\) return;/);
  const route = read("app/api/store/dropship-checkout/route.ts");
  assert.match(route, /createDropshipCartCheckoutSession/);
  const webhook = read("app/api/stripe/webhook/route.ts");
  assert.match(webhook, /lines: result\.lines/);
});
