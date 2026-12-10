# Building the GearSwipe E-Store — Agent Guide

**Audience:** AI agents and contributors working in this repo.
**Owner:** Robert Marston (marzton). Merging is Robert's call — open PRs, never merge your own.
**Companion contract:** `AGENTS.md` in this repo governs all work here. This guide covers the commerce surface only.

GearSwipe is the storefront for Gold Shore, LLC. Tagline: "Quality survives the swipe."
The store is **live** at gearswipe.com. Your job is to turn a working skeleton into a
selling store, in small, verifiable steps.

---

## 1. What exists today (verified Dec 10, 2026)

| Piece | Where | State |
|---|---|---|
| Stack | Next.js via vinext on a Cloudflare Worker; Drizzle + D1; `wrangler.toml` | Live |
| Catalog | `lib/store-catalog.ts` — 6 hardcoded `StoreProduct` entries | Placeholder prices (`From $5.49`, `From $14.99`) |
| Cart | `lib/cart.ts` — localStorage-based | Working |
| Checkout | `lib/stripe-checkout.ts` — Stripe Checkout sessions | Code fixed (PR #248); **never completed a real purchase** |
| Fulfillment | `lib/stripe-checkout.ts` — fulfills only when the session's `payment_status` is `paid` (or `no_payment_required`) | **Do not weaken this gate** (see §5) |
| Key delivery | `lib/license-pool.ts` — digital key pool | **Pool is empty** |
| Newsletter | gearswipe → gs-api forwarding, Turnstile-validated, double opt-in | Live |
| AdSense | `google-adsense-account` meta tag + `/ads.txt` (pub-5105781580031290) | Live — note the homepage is served from a static fallback in `worker/landing-page.ts`, so head tags must be added **there too**, not only in the app layout |

## 2. What is missing (the build list, in order)

1. **Stripe webhook registration** — the handler already exists and is complete:
   `POST /api/stripe/webhook` (`app/api/stripe/webhook/route.ts`) verifies the
   Stripe signature from `STRIPE_WEBHOOK_SECRET` and fulfills on
   `checkout.session.completed` / `checkout.session.async_payment_succeeded`.
   What is missing is operational, not code: register that endpoint in the
   Stripe (test-mode) dashboard for the four checkout.session events, which
   produces the `whsec_…` signing secret, then set it and the TEST secret key
   on the worker (step 2).
2. **Stripe TEST key on the worker** — Robert supplies this from his own notes.
   Never ask for it in an issue, PR, or commit. If it is not set, stop at the
   step that needs it and say so.
3. **A completed test purchase** — end to end: cart → Stripe test checkout →
   webhook → fulfillment → delivery email. Nothing counts as "working" until
   this passes on the live domain.
4. **Real products with real prices** — replace placeholder pricing using the
   verified supply data in §3. Never invent a product, price, or margin.
5. **Key pool population** — digital keys enter the pool only from a confirmed
   supplier order. Never seed fake keys.
6. **Physical-goods listings** — Petra-supplied products (§3) with dropship
   fulfillment: order is placed with the supplier only after the customer pays.

## 3. Supply model (read carefully — this is where agents go wrong)

- **Gold Shore is the seller of record and the dropshipper.** There is no
  third-party dropshipper in the middle. Customers buy from GearSwipe;
  fulfillment is digital delivery from the key pool, or a supplier order
  placed by Gold Shore after payment.
- **Supplier: Petra Industries** (dealer account, prepaid terms, blind
  dropshipping confirmed at account level). Product data comes from Petra's
  dealer feed: dealer cost, MSRP, **MAP**, quantity on hand, UPC.
- **MAP is a hard floor.** Never list, advertise, or discount below MAP where
  a MAP exists. Where no MAP exists, MSRP is the reference ceiling, not a
  required price.
- **Never set a live quantity or "in stock" claim before supply is confirmed**
  for that SKU (feed stock checked same-day, or a supplier quote in hand).
- **Per-item dropship eligibility is not in any Petra system.** Confirm it
  per item with the supplier before listing that item as dropshipped.
- **Verified shortlist (Dec 10, 2026)** — the current product research lives
  outside this repo: *Petra-GearSwipe-Shortlist-2026-12-10*,
  *Petra-Catalog-Assessment-2026-12-10*, *Petra-Amazon-Match-2026-12-10*
  (Gold Shore supplier workspace). Ask Robert for the current shortlist
  rather than reconstructing prices from public retail pages — public prices
  are **not** dealer costs.
- Headline findings from that research, so you scope work correctly:
  - Profit concentrates in Pioneer car audio, BIC America / Russound / Pyle
    speakers, and HiBoost signal boosters.
  - Garmin's dealer margin is ~13% — thinner than Amazon's fee stack. Garmin
    is GearSwipe-only, and only at full MSRP discipline.
  - Amazon cross-listing is viable for only a minority of SKUs after fees;
    the match doc lists which, with ASINs. Brand gating (Garmin, Pioneer,
    Panasonic) must be checked in Seller Central before any Amazon work.

## 4. Build and deploy rules

- `.npmrc` carries `legacy-peer-deps=true` — the build fails at `npm ci`
  without it (eslint-config-next vs the pinned TypeScript). Do not remove it.
- **Merged ≠ deployed.** After any merge, fetch the live URL and verify the
  change is actually served before reporting success. This has burned us
  twice (a merged rate-limit fix and merged AdSense tags both sat undeployed).
- The production Workers Builds token was deleted/rolled (Dec 2026); until
  Robert restores it, main pushes may not auto-deploy. Verify deploy state
  and report it plainly if your change is merged but not live.
- Small, focused PRs. One concern per PR. Follow the git workflow in
  `AGENTS.md` and the repo's existing code review conventions.

## 5. Hard rules

- **Never weaken the payment gate.** Fulfillment happens only on a paid
  session. Two pre-existing tests expect fulfillment for sessions with no
  `payment_status`; they fail against the gate. That disagreement is
  **Robert's decision** — do not "fix" either side to make tests pass.
- **No secrets in the repo, issues, or PRs** — no Stripe keys, API tokens, or
  credentials, ever. Secrets live in the Cloudflare Secrets Store / worker
  bindings, set by Robert or through the approved flow.
- **No fake inventory, fake reviews, or placeholder prices presented as
  real.** A product you cannot source does not get a listing.
- **Payments:** Stripe is the only checkout. Do not add another processor
  without Robert's explicit instruction.
- **Consent and identity:** GearSwipe marketing involving any person's face,
  name, or accounts requires that person's documented approval on file.
  AI-generated content is disclosed as such.

## 6. Definition of done for the e-store

1. A test purchase completes on the live domain and the purchased key is
   displayed on the order success page. (Screenshot + order id in the PR.
   Note: delivery is on the success page via `GET /api/store/order` — there
   is no fulfillment email in the current code path.)
2. Every listed product traces to a verified supplier row (dealer cost, MAP,
   stock) or a populated key-pool entry.
3. `/ads.txt` and the AdSense meta tag still verify live after your change.
4. The live URLs you touched were fetched after deploy and match the PR's
   claim — merged and live reported as separate facts.

Questions, blockers, and anything touching money, prices, or the payment
gate: stop and ask Robert. Everything else: build it small, verify it live,
and report exactly what is live and what is not.
