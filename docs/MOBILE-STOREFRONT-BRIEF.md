# GearSwipe mobile storefront brief

Robert's mobile walkthrough, Dec 10, 2026. This is a build handoff, not evidence that these changes are live. It supplements `docs/SHOP-UX-PLAN.md`; the first hosted Stripe sandbox order stays on its own track.

## Storefront and customer flow

- Make the GearSwipe homepage the shop experience. Preserve **Quality survives the swipe** in the hero, replace the current field-test calls to action with **Shop products** and **View featured product** (working labels), and use one approved featured catalog record in the hero. Make the feature data-driven; do not hard-code a product, promise availability, or ship an auto-rotating carousel for the first pass.
- Match the bold homepage GearSwipe wordmark in shop, cart, product header and footer. The blinking cursor was a mobile observation, not yet root-caused. Fix any unintended caret/focus behavior without removing keyboard focus. A deliberate animated caret is an optional brand experiment, off the release path and disabled under reduced-motion preferences.
- Put product imagery and category rows below the hero. A card's image, title and price area should open one shared product-detail route on mobile and keyboard; Add to Cart remains a separate button with no nested interactive controls. Show a real gallery, details/specifications, description, price/availability, and related items only when the catalog has applicable records. Keep any future ad/social slots optional; no ad scripts in this pass or on checkout.
- Hide the current field-test feature, Compare, and field-test Shortlist from public navigation for now. Preserve underlying content; do not delete records. Check the direct public routes as part of the handoff. Defer prominent sign-up prompts; preserve existing contact/newsletter endpoints, links and opt-in behavior while rearranging navigation.
- Keep header and footer useful: Shop, Cart, contact/help, legal and any active social links. Reuse the same shell, remove dead ends, preserve old checkout-success links, and do not redirect to a page that has lost the original contact or subscribe flow.

## Product images

Source only owned or supplier-authorized assets. Store originals and provenance/usage terms privately; copy approved product images to GearSwipe-controlled storage with versioned keys and approved alt text. Use a single catalog media record per asset, not page-specific files. Prefer pre-generated responsive WebP variants for the first pass; use [Cloudflare Images transformations over R2](https://developers.cloudflare.com/images/get-started/introduction/) if the existing account setup supports it without unapproved spend. Serve responsive sizes with width/height, load only the hero eagerly and lazy-load the rest. No arbitrary remote-image proxy, no dependency on dealer hotlinks, no fake product photo. Private drafts and originals must not become public simply because an image was imported.

## Cart, payments and the administrator's workflow

- Standard cart: item image/name, quantity, remove, subtotal and clear checkout. For the first demo, run one existing Stripe-eligible product in the sandbox on a dedicated preview Worker: payment → one non-redeemable test key on the fulfilled order's success page → refund, with no live funds, no production stock and duplicate fulfillment tested. Unit tests and a healthy webhook are not proof of this order.
- Robert wants a choice of **Stripe and PayPal** in the eventual cart. Keep Stripe as the only enabled processor for this first proof. Add PayPal as an explicit follow-up: show it only when configured and it has its own sandbox payment, refund, webhook verification/idempotency and inventory reconciliation tests; do not show a dead PayPal button.
- Intended operator path: private import → inspect source and rights → confirm availability/dropship eligibility and approved selling price → stage a single draft with images → verify the customer preview → operator approval to list. No auto-listing, production changes, or Amazon publication in this brief. The inventory screen is planned, not built.
- A pre-Christmas physical dropship or Amazon test listing is a separate one-SKU decision, not a promise. Before any publish, confirm actual supplier availability, per-item dropship and channel permission, image rights, approved price/margin, delivery commitments and a real returns path. Keep it in draft if evidence is missing.

## Preview acceptance

1. Capture mobile screenshots of homepage/shop, one product detail and cart; capture the admin draft flow only when implemented, otherwise label any visual a mockup. Test touch and keyboard behavior. Include exact commit, preview URL and viewport.
2. Tap an image, title or price area into the same correct product detail; Add to Cart is separate. Draft and unknown handles do not become public; suppressed navigation does not strand contact, subscribe, legal, cart or receipt links.
3. Check approved imagery on mobile before release: correct SKU, responsive payloads, stable layout, useful alt text, missing-image fallback, and no unpublished media exposed.
4. Keep cosmetic polish in a follow-up if the flow works. Broken links, incorrect commerce claims, leaking private data, or anything that crosses environments still block release. No deployment or merge authorization is implied.


## Work queue

- [ ] **Homepage and navigation:** coordinate with shop consolidation (#258); bold shared wordmark, featured catalog item and CTA, hide field-test surfaces without deleting records, preserve forms and footer/header links. Optional animated caret is later polish.
- [ ] **Product interaction:** make cards open the shared detail page; add real gallery/specs/description/related items and keep Add to Cart separate; drafts 404.
- [ ] **Product imagery:** approved GearSwipe-hosted assets, responsive variants, stable layout and private draft media; compare mobile requests and screenshots.
- [ ] **Standard cart + Stripe staging checkout:** track #256 and #260, prove sandbox order, fulfillment, duplicate handling and refund before touching production.
- [ ] **PayPal follow-up:** separate sandbox, webhook and reconciliation tests; no inactive button or live activation in the first pass.
- [ ] **Private inventory-to-listing flow:** #259 Phase 0 only now; separate gates for review UI, draft push and operator listing.
- [ ] **Holiday dropship/Amazon candidate:** one evidence-backed SKU in draft; no listing or purchase without the owner’s go-ahead.

Use the referenced GitHub Issues as the source of truth for this handoff. Link each implementation PR to its work item and attach mobile evidence where relevant.
