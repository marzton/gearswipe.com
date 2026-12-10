# GearSwipe × Vercel Shop — Alignment Spec

**Status:** Spec for review (Dec 10, 2026). Owner: Robert Marston.
**Reference:** `github.com/vercel/shop` (MIT, template 2026.12.1) — Vercel's
Shopify storefront: Next 16 / React 19 / Tailwind 4, where **Shopify owns
commerce** (catalog, cart, checkout, accounts via the Storefront API /
Hydrogen SDK), **Next.js owns the app** (routing, caching, the
answer-engine surface), and **Eve owns the agent** (shopping chat + tools).
**This repo:** Next.js via vinext on a Cloudflare Worker; Medusa is the
catalog engine (preview lane); **GearSwipe's Stripe lane owns orders**
(`docs/SHOP-UX-PLAN.md` §8). This spec builds on the shop plan of record —
it does not contradict or replace it. Where the two disagree, the shop
plan wins and this spec is wrong.

**Verdicts:** **ADOPT** = port the pattern as-is in spirit.
**ADAPT** = same outcome, GearSwipe's stack and ownership. **SKIP** =
conflicts with GearSwipe's model or is out of scope (shop plan §9).

**Deadline framing:** Robert's hard deadline is **bare-bones dropshipper
listings live by Dec 24, 2026**. Every item below is marked **DEC 24**
(inside the bare-bones scope) or **AFTER**. The Dec 24 scope is
deliberately narrow: what a listing page needs to exist and be buyable —
nothing else.

---

## 1. The Dec 24 bare-bones subset

Only these alignment items are in the Dec 24 scope. Everything else in
§2 is AFTER, however attractive.

| # | Item | Verdict | What ships by Dec 24 |
|---|---|---|---|
| 1.1 | Product card | ADOPT | One shared `ProductCard` (image, title, price, availability state) used by the shop grid and lanes — the shop plan §6 extraction, in Vercel Shop's card composition (stretched link, image container, price block). No quick-shop overlay. |
| 1.2 | Product detail essentials | ADOPT | The object page carries: gallery image, title, price (MAP-honest), variant list, availability, delivery block — per shop plan §4.2. No lightbox, no recently-viewed, no complementary products. Purchasability still obeys the §3 cutover gates: non-gated products sell through the Stripe lane; Medusa products stay preview-only until their gates pass. |
| 1.3 | Visual basics | ADAPT | The §6 tokens (ink `#111111`, paper `#fafaf8`, hairline `#deded7`, muted `#76766f`, 11px uppercase labels at `0.4em` tracking) extracted from their current inline use in `app/store/page.tsx` into real CSS variables, applied to the listing surfaces. This is GearSwipe's own visual language, formalized — not Vercel Shop's Geist/shadcn theme (see §2.5). |
| 1.4 | Listing grid | ADOPT | A plain server-rendered grid of cards on `/shop` fed by the catalog (the Medusa adapter's existing list fetch), replacing the pilot's bare `<ul>` rendering. No infinite scroll, no filters, no sort. |

Explicitly **not** in the Dec 24 scope, even though they appear below as
ADOPT/ADAPT: collections pages, search page, cart drawer, Schema.org,
`/llms.txt`, markdown representations, related products, the shopping
agent. Listings first; the storefront grows after the deadline.

---

## 2. Full mapping

### 2.1 Catalog & product

| Vercel Shop (as built) | GearSwipe today | Verdict | Reason | When |
|---|---|---|---|---|
| **Product card** — composable `components/product-card/` (image container, title with stretched link, price with compare-at, skeleton, out-of-stock state on the image) | Inline card markup in `app/shop/page.tsx` (pilot list) and the hard-coded catalog in `components/storefront-catalog.tsx`; shop plan §6 already names a `ProductCard` extraction | **ADOPT** | Same component shape the plan already calls for; Vercel Shop's composition (link stretched over the card, availability on the image) is proven and license-clean (MIT) | DEC 24 (§1.1) |
| **Quick shop** — hover quick-add on the card (`product-card/quick-shop.tsx`) | Card-level Buy Now straight to checkout already exists in `storefront-catalog.tsx` (posts `/api/store/checkout`) | **ADAPT** | GearSwipe's two-tap rule (plan §2.2) is already served by the existing buy-now; a hover overlay is polish, not a missing capability | AFTER |
| **Product detail** — `components/product-detail/` (media gallery + lightbox, option/color pickers, buy buttons, gift-card form, recently viewed, complementary products) | Pilot page `app/products/[handle]/page.tsx`: title, description, variant list, "Ordering is disabled" — no gallery, no pickers; plan §4.2 designs the full object page (evidence + delivery blocks, sticky buy bar) | **ADOPT** the essentials; **SKIP** the extras | Gallery/title/price/variants/availability are what a listing *is*; lightbox, recently-viewed, complementary products and gift cards are Shopify-catalog features GearSwipe's object page deliberately replaces with the evidence block (plan §4.2) | Essentials DEC 24 (§1.2); extras AFTER/never |
| **Related / complementary products** — `components/product/related-products-section.tsx`, Shopify-driven recommendations | Nothing; object page carries field-test evidence instead | **SKIP** | Recommendations come from Shopify's engine there; GearSwipe's trust mechanism is evidence, and Medusa relations are a later, separate decision | AFTER (revisit) |
| **Collections** — `/collections`, `/collections/[handle]`, `/collections/all`; hero, cards, filter/sort toolbar, infinite grid (`components/collections/`) | No collection routes. Category filter inside `storefront-catalog.tsx`; plan §4.1 puts category *lanes* on `/shop`; Medusa categories feed the lanes in Phase 1 | **ADAPT** | Same outcome (browse by grouping) via Medusa categories rendered as lanes/generated views — per `AGENTS.md`, categories are generated views, not a second route tree to hand-maintain | AFTER (lanes already in plan Phase 1) |
| **Search** — `/search` page reusing the collections browse UI + Shopify predictive search handlers in `proxy.ts` | No storefront search page. `lib/catalog-search.ts` is a substring search over the hard-coded catalog, shaped for cross-worker consumers (gs-api), and every hit points at `/store` because no per-product URLs exist yet | **ADAPT** | The search *library* exists; what's missing is the page and per-product URLs to land on — both arrive with `/shop/[slug]` (plan Phase 1). Predictive search is Shopify's API; GearSwipe searches its own catalog/Medusa | AFTER |

### 2.2 Cart, checkout, accounts

| Vercel Shop (as built) | GearSwipe today | Verdict | Reason | When |
|---|---|---|---|---|
| **Cart** — Hydrogen server cart (cookie), optimistic updates, shared state; drawer overlay (`components/cart/overlay.tsx`, a Sheet) plus a `/cart` page; discount + note forms | localStorage cart (`lib/cart.ts`, `gearswipe-cart-v1`, header count via a `gearswipe-cart-changed` event) and a `/cart` review page; plan §4.3 keeps this shape | **ADAPT** | The drawer is a presentation choice worth taking; the server cart is Shopify's ownership model and cannot come with it. GearSwipe's cart stays client-side until the Medusa cart question is decided at cutover (plan §4.3) | AFTER (drawer); server cart at cutover decision only |
| **Action bar** — floating pill (`components/action-bar/`, fixed bottom-right) hosting cart/agent actions | Plan §2.4/§4.2 already specify a **sticky buy bar** on the product page (mobile, lower-half actions) | **ADAPT** | Same instinct — persistent primary action — already in the plan in product-page form; a global floating pill hosting an agent button presumes the agent exists (see §2.4) | AFTER (buy bar is plan Phase 2) |
| **Checkout** — Shopify Checkout owns payment, totals, taxes; prices and totals *always* come from Shopify responses (their AGENTS.md invariant 1) | Stripe-hosted Checkout; GearSwipe's webhook + paid-gate fulfillment + license pool execute the order (plan §8) | **SKIP** | Ownership conflict, full stop: shop plan §8 fixes orders, webhooks, and fulfillment in GearSwipe's Stripe lane, and the e-store guide makes Stripe the only processor absent Robert's explicit instruction. Adopting Shopify checkout means adopting Shopify — a platform decision, not a design alignment | — |
| **Customer accounts** — Shopify Customer Account API (`app/account/`, address book, order history, buy-again), opt-in and disabled by default even there | No customer accounts; operator/admin auth only. Plan §9 lists accounts as explicitly out of scope | **SKIP** | Out of scope by the plan of record; note it is opt-in and off by default in Vercel Shop too — parity does not require it | — |
| **Discount codes / gift cards** — cart discount form, gift-card purchase form | None; plan §9 excludes discount codes | **SKIP** | Explicitly out of scope in the plan of record | — |

### 2.3 Content & policy pages

| Vercel Shop (as built) | GearSwipe today | Verdict | Reason | When |
|---|---|---|---|---|
| **Blog** — `/blogs/[blogHandle]`, article cards/index, content served from the Shopify Storefront API | First-party blog at `/blog`, `/blog/[slug]`; field tests are the editorial trust engine (plan §2.5) and live inside the buying path, not a silo | **ADAPT** | Keep GearSwipe's own editorial pipeline and the field-test model; the borrowable part is presentation (article card / index composition), not the Shopify content source | AFTER |
| **Pages** — `/pages/[handle]`, rich-text pages rendered from Shopify content (`components/content/rich-text-page.tsx`) | First-party pages (`/page/[slug]`, About, etc.) | **ADAPT** | Same surface, own content source; nothing to port but the simple rich-text presentation | AFTER |
| **Policies** — `/policies/[handle]`, policy documents owned by Shopify and fetched from its API | First-party legal pages: `/privacy`, `/terms`, `/legal`, `/accessibility` | **SKIP** (mechanism) | GearSwipe is its own seller of record (e-store guide §3); its policies are first-party legal documents, not a platform's API content. The existing pages already serve the purpose | — |

### 2.4 Machine-readable surfaces & the agent

This is the area where Vercel Shop is genuinely ahead and GearSwipe —
an agent-operated store — has the most to gain per hour spent.

| Vercel Shop (as built) | GearSwipe today | Verdict | Reason | When |
|---|---|---|---|---|
| **`/llms.txt`** — a route generating a markdown store guide (collections, policies, how agents buy via UCP) from live catalog data | No `/llms.txt` (repo has only `public/ads.txt`) | **ADOPT** | Small, self-contained route; generate from the same canonical catalog records the HTML uses — their AGENTS.md invariant 10 ("describe the storefront from the same domain types as the HTML pages") is exactly GearSwipe's canonical-data principle | AFTER (first post-deadline quick win) |
| **Markdown representations** — every page answers `Accept: text/markdown` or a `.md` suffix (`app/md/**`, rewrite in `proxy.ts`) | None | **ADAPT** | Worth having for answer engines and agent buyers, but GearSwipe has no proxy/rewrite layer like theirs; implement as explicit `.md` route handlers over the catalog, not content negotiation | AFTER |
| **Schema.org** — Product JSON-LD (`product-detail/schema.tsx`), site/breadcrumb/collection schemas (`components/schema/`) | No structured data anywhere in `app/`, `components/`, or `lib/` today | **ADOPT** | A Product schema component fed by the object record (price, availability — MAP-honest, real stock only, per plan §2.3) is cheap and directly serves discoverability of the Dec 24 listings | AFTER (pairs with §1.2; build it the week after) |
| **Sitemap / robots / manifest** — sharded `app/sitemap`, `robots.ts`, PWA `manifest.ts` | None of the three exist | **ADOPT** | Table stakes for a public storefront; sitemap generated from catalog slugs (drafts excluded — they 404 by design) | AFTER |
| **Shopping agent (Eve)** — side-drawer chat (`components/agent/`, `agent/` tools: search, product details, cart updates) over Shopify's UCP/MCP endpoints; opt-in, off by default | No on-storefront agent. gs-api already consumes `lib/catalog-search.ts` cross-worker — the seed of an agent-readable catalog, without a chat surface | **SKIP** (for now) | A public shopping chat is a product launch (spend controls, bot protection, privacy review — their own README gates it behind all three), not an alignment item. The agent-*readable* surfaces above are the prerequisite and the actual alignment | AFTER (revisit as its own scoped plan) |
| **UCP / MCP commerce endpoints** — `/.well-known/ucp`, `/api/ucp/mcp` forwarded from Shopify | None | **SKIP** | Those endpoints are Shopify's protocol surface; GearSwipe exposes agent commerce only when its own order path can honor it (Stripe lane + cutover gates), never as a forwarded facade | — |
| **Agent skills** — `.agents/skills/` (build-shop, update-shop, enable-*, …): versioned, repo-local playbooks an agent loads before doing storefront work | This repo's agent contract lives in `AGENTS.md` + `docs/ESTORE-BUILD-GUIDE.md`; the program's skills live outside the repo | **ADAPT** | The *concept* — repo-local, task-shaped instructions checked in with the code — is sound and cheap; GearSwipe's equivalent is growing the e-store guide's pattern into per-task docs as patterns stabilize (e.g. a listing-publication playbook after Dec 24), not importing Shopify-specific skills | AFTER |

### 2.5 Visual system

| Vercel Shop (as built) | GearSwipe today | Verdict | Reason | When |
|---|---|---|---|---|
| **Theme** — shadcn/ui tokens in `app/globals.css`: white `#ffffff` background, `#171717` foreground, `#c8c8c8` border, radius `0.625rem`, one violet accent (`--color-shop: #5A31F4`) | Shop surface (plan §6): paper `#fafaf8`, ink `#111111`, hairline `#deded7`, muted `#76766f`, square corners, one accent reserved for primary actions — currently **inline values in `app/store/page.tsx`**, not yet variables (Phase 0 extracts them). The app-wide `globals.css` dark theme is a different surface and out of this spec's scope | **ADAPT** | The two systems are cousins (neutral, hairline, one accent) but not twins: GearSwipe's warm paper + square corners *are* the brand ("Minimal gear store" — plan §1: keep and formalize, do not redesign). Adopt the *discipline* (tokenized theme, one accent, no ad-hoc hexes), keep GearSwipe's values | Basics DEC 24 (§1.3) |
| **Typography** — Geist Sans/Mono; headings track tighter as they grow (`--text-*--letter-spacing` scale in the theme) | System type stack; labels uppercase, `letter-spacing: 0.4em`, 11px; product headings already track tight (`-0.05em` in the store page) | **ADAPT** | Same typographic instinct, own stack: no webfont dependency to add before a deadline; formalize the label + heading tracking as token values alongside §1.3 | Basics DEC 24 (§1.3) |
| **Layout primitives** — `Container` (padding/max-width only), `Page` (top padding), `Sections` (sibling spacing); parents space children with grid gaps, children carry no outer margins | No shared layout primitives; pages hand-roll `mx-auto max-w-* p-6` | **ADOPT** | The cheapest structural win in the whole template: three small primitives end per-page spacing drift, and the listing pages (§1) are where to start using them | AFTER (introduce with the first post-deadline page work; Dec 24 pages may adopt opportunistically) |
| **UI primitives** — shadcn/ui set (`components/ui/`: button, sheet, dialog, skeleton, swatch, …) | Hand-rolled components; no UI kit | **SKIP** | Importing a component library mid-deadline is a migration, not an alignment; GearSwipe borrows individual *patterns* (sheet-as-drawer, skeleton geometry) when a feature lands, per §2.2 | — |

### 2.6 Rendering & caching

| Vercel Shop (as built) | GearSwipe today | Verdict | Reason | When |
|---|---|---|---|---|
| **Partial prerendering + tagged caches** — static shell with Suspense boundaries; domain reads wrapped in tagged caches (`lib/cache-tags/`), invalidated by Shopify webhooks hitting `/api/revalidate` | vinext on a Cloudflare Worker — no PPR, no Next cache tags. Catalog routes are `force-dynamic`; the Medusa adapter fetches with `cache: "no-store"` **by design** (plan §5: no last-rendered fallback is promised; stale prices/stock are a safety issue, not a perf miss) | **ADAPT** | Adopt the *shape* where it is safe — static shells for content/legal pages, skeletons matching resolved geometry — and keep catalog data uncached until a freshness design with price/stock safety rules exists (plan §5 already scopes that as future work). Webhook-driven invalidation has no analog until Medusa webhooks are wired | AFTER |
| **Prefetch-on-intent links** — internal links use their `components/ui/link` (prefetches on intent), never raw `next/link` | Plain `next/link` throughout | **SKIP** | A micro-optimization tied to their router/cache model; on the Worker stack the win is unproven and the churn is repo-wide | — |
| **Analytics** — Shopify analytics + consent, opt-in Vercel/GTM trackers (`components/analytics/`) | AdSense live; gs-api handles newsletter/ops data; no storefront analytics package in this repo | **SKIP** | Out of this spec's scope; measurement choices belong to the marketing/measurement plan, not a design alignment | — |
| **i18n / Markets** — single locale by default; skills add next-intl / Shopify Markets | Single locale (US), single currency | **SKIP** | Nothing to align: both default to one locale, and GearSwipe has no multi-market requirement | — |

---

## 3. What this spec deliberately does not do

- **It does not move any ownership.** Checkout, accounts, and order
  execution stay exactly where the shop plan §8 and the e-store guide
  put them. Anything in Vercel Shop that only works because Shopify owns
  commerce is marked SKIP with that reason, however good it looks.
- **It does not re-sequence the shop plan.** Items marked AFTER slot
  into the plan's existing phases (object pages → Phase 1/2, lanes →
  Phase 1, buy bar → Phase 2) rather than creating a parallel track.
- **It does not license a redesign.** §2.5 keeps GearSwipe's visual
  identity; Vercel Shop contributes discipline and components, not a
  new brand.
- **Dec 24 discipline:** if an AFTER item starts looking necessary for
  the deadline, that is a scope decision for Robert — the bare-bones
  subset in §1 is the whole commitment.
