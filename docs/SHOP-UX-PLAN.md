# GearSwipe Shop — UI/UX Plan & Design

**Status:** Plan for review (Dec 10, 2026). Owner: Robert Marston. Builds on
`AGENTS.md` (frontend expectations) and `docs/ESTORE-BUILD-GUIDE.md` (commerce rules).
**Catalog engine:** Medusa (data-driven — edits render without a rebuild; drafts 404).
**Checkout:** the existing Stripe lane. This plan changes *experience*, not the
payment gate, prices, or fulfillment logic.

---

## 1. What exists today (audited Dec 10, 2026)

- **Three overlapping shop surfaces:** `/store` (catalog + contact/subscribe
  forms, 462 lines), `/shop` (a second storefront entry), `/cart`, plus
  `/store/checkout/success`. Two front doors is one too many.
- **Catalog component** (`components/storefront-catalog.tsx`): category filter,
  live availability checks, buy-now straight to checkout, cart-count sync.
  The bones are good.
- **Visual language already set:** minimal, warm off-white, hairline borders,
  wide-tracked uppercase labels — "Minimal gear store." Keep and formalize it;
  do not redesign the brand.
- **Catalog data:** 6 hard-coded products today; Medusa-driven after the
  adapter lands (PR #254 merged; hosted preview in progress).

## 2. Design principles

1. **Object-first** (per `AGENTS.md`): every product is an *object* with a
   story — field-test evidence, specs, provenance — not a tile in a grid.
2. **Two taps to checkout — for purchasable products.** On a Stripe-eligible
   product: Buy → Stripe; the cart is a review step, never a toll booth.
   Quote products go to the quote form instead. **Medusa-catalog pages are
   non-purchasable until the cutover gates in §3 are met** — they render no
   Add to Cart and no Buy Now, because today Stripe accepts only the two
   hard-coded product IDs server-side and the cart silently drops any line
   it cannot resolve to the hard-coded catalog. A buy control that cannot
   complete a purchase never ships.
3. **Honest states, always:** real stock, real prices (MAP floor respected),
   sold-out means sold out, and a key reserved the moment checkout starts
   (the checkout session stays payable for 30 minutes — the code's actual
   TTLs, not a rounded-down promise). No fake scarcity, no countdown theater.
4. **Mobile-first, one thumb:** primary actions in the lower half of the
   screen, 44px+ targets, sticky buy bar on the product page.
5. **Editorial is the trust engine:** field tests and reviews sit *inside*
   the buying path (evidence on the product page), not in a separate blog
   silo. "Quality survives the swipe" is proven, not claimed.
6. **Fast by budget:** shop pages ship ≤ 200 KB JS on the catalog view;
   images lazy and sized; no client-side catalog fetch waterfalls — Medusa
   data is rendered server-side wherever the stack allows.

## 3. Information architecture

- **`/shop` becomes the one canonical storefront.** `/store` 301-redirects to
  `/shop`; `/store/checkout/success` moves to `/shop/checkout/success` with a
  redirect from the old path (existing order links must keep working).
- **The contact and newsletter flows move with the page — they are not
  casualties of the redirect.** `/store` currently hosts the site's contact
  form and newsletter subscribe form (the `MailForms` block in
  `app/store/page.tsx`). In the new IA both forms live on `/shop`: the
  contact form in a Contact section reached from the footer and the About
  page, the subscribe form in the `/shop` footer. Their behavior is
  **unchanged**: the contact form still posts to `/api/contact`; the
  subscribe form still posts to `/api/subscribe` with its Turnstile field,
  server-side Turnstile verification, and the gs-api double opt-in flow
  behind it. (A second subscribe instance already exists in the landing-page
  footer, `components/field-test-signup.tsx`, posting to the same endpoint;
  consolidation must not break that shared endpoint either.) The redirect
  ships only after both forms exist and work at the destination — a
  redirect that strands a working form is a failed consolidation, not a
  cleanup.
- Routes:
  - `/shop` — storefront home: featured object, category lanes, field-test strip
  - `/shop/[slug]` — the object page (one per product, generated from Medusa;
    drafts and unknown slugs 404, as the adapter already enforces). The
    pilot's existing `/products/[handle]` route must 301-redirect (or alias)
    to `/shop/[slug]` — preview links and shared handles already point there
    and must not 404.
  - **Medusa cutover gates** (from `docs/medusa-catalog-pilot.md`) — a Medusa
    product becomes purchasable only when ALL are met: (1) a Medusa↔GearSwipe
    ID mapping exists, (2) pricing and inventory are approved, (3) one test
    order with a refund has passed in the sandbox lane. Until then the page
    is a catalog preview: full object content, a visible "Catalog preview —
    not yet for sale" state, and no cart or buy controls.
  - `/cart` — review, quantity, remove; no account wall
  - `/shop/checkout/success` — delivery page (key display for digital goods;
    shipping confirmation for physical)
  - Contact + subscribe forms — on `/shop` per the consolidation rule above
    (endpoints `/api/contact` and `/api/subscribe`, unchanged)
  - Quote flow stays a form, not a product type, for configured builds
- **Navigation:** Shop / Field Tests / About in the header; cart icon with a
  live count; no mega-menus, no dashboard chrome (per `AGENTS.md`).

## 4. Page designs

### 4.1 Storefront home (`/shop`)
- **Hero = one featured object**, full-bleed photo, name, one-line verdict
  from its field test, price, Buy. Not a carousel, not a grid of six.
- **Category lanes** below (Signal Boosters, Car Audio, Keys & Software,
  Field-Tested): horizontal scroll on mobile, each lane leading with its
  best-evidenced product.
- **Trust strip:** three short lines — what GearSwipe is (field-tested gear,
  Gold Shore is the seller), how digital delivery works, and — once physical
  listings exist — how shipping works. Copy describes only what exists
  today; no shipping promises before a physical fulfillment flow does.
  Plain language, no badges-for-badges.
- **Field-test strip:** latest test cards link *to the object pages*, where
  the evidence lives next to the Buy button.

### 4.2 Object page (`/shop/[slug]`) — the page that sells
- Gallery (product photos; field-test photos marked as such), name, verdict
  line, price (with MAP-compliant strikethrough only against real MSRP).
- **Sticky buy bar** (mobile), **purchasable products only**: price + Add to
  Cart + Buy Now. Buy Now keeps the existing one-shot checkout; Add to Cart
  keeps the cart flow. **Medusa-preview pages render no buy bar and no cart
  controls** — they show the "Catalog preview — not yet for sale" state
  (§3 cutover gates) in its place.
- **Evidence block:** the field test — what was tested, how, result — plus
  specs from the canonical object record (source + confidence preserved per
  the repo's data principle; supplier copy never pasted raw).
- **Delivery block, explicit per type:** digital = "your key appears on the
  order success page once your order is fulfilled — payment alone does not
  release it; fulfillment verifies the payment first, then issues the key,
  usually under a minute after checkout"
  (success-page delivery is the only delivery that exists — there is **no**
  fulfillment email in the current code, and copy must never promise one;
  the only email a buyer gets today is Stripe's own receipt). Physical
  products are **not sold today** — no physical fulfillment or tracking
  flow exists in the code — so no object page carries physical delivery
  copy yet. When the dropship flow is built, its delivery block (plain
  packaging stated plainly, never a fake warehouse) is written against that
  flow's actual notifications, not promised in advance here.
- **Availability honesty:** in stock / low stock (real count threshold) /
  sold out. A restock notify-me capture ships **only** once a product-aware,
  consented restock subscription exists — the current newsletter signup
  stores no product identifier and cannot notify anyone about a specific
  product, so wiring the sold-out form to it would subscribe the buyer to a
  newsletter under a false label. Building that product-aware record is its
  own scoped task; until then, sold-out pages show no notify form.

### 4.3 Cart (`/cart`)
- Line items with per-item delivery type and timing; quantity steppers;
  remove; subtotal; shipping shown as "calculated at checkout" for physical
  until rates exist — never a surprise fee invented at the cart step.
- Empty state: one line + a button back to `/shop`. No recommended-products
  ambush.
- Cart persists (localStorage today; Medusa cart when the engine cutover
  justifies it — a later phase, not a launch blocker).

### 4.4 Checkout & success
- Checkout itself is Stripe-hosted (unchanged). The GearSwipe-side work is
  the **handoff and the return**: a brief "taking you to secure checkout"
  state, and a success page that polls order status (existing behavior) and
  renders three states distinctly: **fulfilled → key displayed** (the order
  has been paid *and* fulfilled — payment alone never reaches this state;
  fulfillment verifies the payment, then issues the key; with copy button +
  "save this" guidance), **processing → "payment confirming / order being
  fulfilled, this page updates itself"**, **failed/expired → what happened
  + support path**.
- No fulfillment email exists in the current code; if one is added later it
  is a separate, explicitly-scoped task — the success page remains the
  source of truth for delivery.

## 5. States & edge cases (design all of them)

| State | Treatment |
|---|---|
| Sold out (pool empty / stock 0) | Buy controls absent with a plain sold-out label — never a dead button, and **no notify form** until the product-aware restock subscription exists (§4.2). The same fact holds at checkout: an empty pool fails as `sold_out` when checkout is created, **before any Stripe session exists**, so a buyer is never sent to Stripe for a product that cannot be delivered |
| Key reserved during checkout | "Reserved while you check out" — creating checkout reserves a key atomically, and the session stays payable for 30 minutes (the code's TTLs); an unpaid or expired session releases the reservation |
| Payment unpaid/async pending | Processing state; nothing delivered; copy says exactly that |
| Medusa unreachable | The catalog renders its designed "Catalog temporarily unavailable" state (the adapter's actual behavior: `cache: no-store`, no snapshot). No last-rendered fallback is promised — a stale-snapshot design, with freshness and price/stock safety rules, is future work requiring its own design |
| Draft/unpublished product | 404 (adapter behavior — keep) |
| Price below MAP in source data | Listing suppressed + flagged for operator; never rendered (hard rule from the e-store guide) |

## 6. Design system (formalize what exists)

- **Tokens:** keep the current palette as CSS variables — ink `#111111`,
  paper `#fafaf8`, hairline `#deded7`, muted `#76766f`; one accent reserved
  for primary actions only. Type: system stack; labels uppercase,
  `letter-spacing: 0.4em`, 11px — already the house style.
- **Components to extract:** `ProductCard`, `BuyBar`, `EvidenceBlock`,
  `DeliveryBlock`, `AvailabilityBadge`, `PriceTag` — each used by both the
  lanes and the object page (no one-off product pages).
- **Accessibility floor:** contrast ≥ 4.5:1 for body text, focus rings
  visible, alt text from the object record, reduced-motion respected.
- **Imagery:** real product/field photos over renders; AI-generated visuals
  only where disclosed (per repo rules) and never as fake field evidence.

## 7. Build phases (each independently shippable, each verified live)

- **Phase 0 — Consolidation:** `/store` → `/shop` redirects, success-page
  move with redirect, contact + subscribe forms live on `/shop` (§3),
  design tokens extracted. *Acceptance:* old URLs redirect correctly on
  the live domain; no visual regression on `/shop`; **and both preserved
  flows are proven working on the live domain after the move** — a test
  contact submission through the `/shop` form reaches the support route
  via `/api/contact`, and a test subscribe through the `/shop` form passes
  Turnstile and enters the same double opt-in flow via `/api/subscribe`,
  exactly as both behaved on `/store`.
- **Phase 1 — Medusa object pages (non-purchasable):** `/shop/[slug]`
  generated from the Medusa catalog in the "Catalog preview — not yet for
  sale" state; `/products/[handle]` redirects to it; home lanes fed by
  Medusa categories. *Acceptance:* the preview-lane checks pass on the
  hosted preview (edit propagates without rebuild; draft 404s; no cart or
  buy control renders on any Medusa page).
- **Phase 2 — Object-page selling kit (existing purchasable catalog):**
  sticky buy bar, evidence block, delivery block, availability states on
  the Stripe-eligible products' pages. **Phase 2 is preview-only:** the kit
  is built and proven on the preview/sandbox lane, and nothing in this
  phase is deployed to or enabled in production without Robert's explicit
  authorization. *Acceptance:* the sandbox payment test (preview lane)
  passes end to end against the new page, including the
  unpaid-delivers-nothing case. Medusa pages gain buy controls **only**
  when the §3 cutover gates are met, per product — that flip is a cutover
  task, not a Phase 2 deliverable.
- **Phase 3 — Field-test integration:** test cards on home + evidence blocks
  sourced from published field tests; restock alerts wired **if** the
  product-aware restock subscription (§4.2) has been built. *Acceptance:*
  one real field test published and rendering on its object page.

## 8. Ownership — orders and webhooks (read before any cutover work)

Until the §3 cutover gates are met, ownership is fixed and is **not**
changed by any phase in this plan:

- **GearSwipe's Stripe lane owns commerce execution:** orders
  (`gearswipe_orders`), the Stripe webhook endpoint
  (`/api/stripe/webhook`), fulfillment, and the license pool. Every order
  placed through this plan's pages is a GearSwipe order, fulfilled by the
  GearSwipe code path.
- **Medusa owns catalog content only:** product data and drafts. Medusa
  never receives order webhooks, never fulfills an order, and never
  touches the license pool. Its pages are non-purchasable (§3) precisely
  because no order path runs through it.
- **No phase in this plan silently moves order or webhook ownership.**
  Transferring either to Medusa is a separate decision requiring Robert's
  explicit approval, the Medusa↔GearSwipe ID mapping (cutover gate 1),
  and the sandbox test order with a refund (cutover gate 3) — scoped as
  its own plan, with its own acceptance, before any code changes hands.

## 9. Out of scope (explicitly)

Accounts/logins, wishlists, reviews/ratings by customers, discount codes,
any second payment processor, native apps, and changes to the payment gate
or fulfillment logic. Park them; do not build toward them.
