# Stripe Payment Test — Preview Environment Runbook

**Purpose:** prove the GearSwipe Stripe lane end to end — cart → Checkout →
webhook → key reservation → delivery on the success page — against a
**Stripe sandbox (test mode)** and an **isolated preview database**, without
touching the production store, production data, or production secrets.

**Owner decisions behind this setup (Robert, Dec 10, 2026):**

- No license key is bought for this test. The preview pool holds exactly
  one clearly labeled, non-redeemable test key. The test proves
  **reservation and delivery, not activation**.
- The first payment test uses a Stripe **sandbox** webhook registered
  against the **preview** URL — never against gearswipe.com.
- Production bindings stay untouched. (Verified Dec 10, 2026: the
  production `gearswipe` Worker has **no** `STRIPE_SECRET_KEY` and **no**
  `STRIPE_WEBHOOK_SECRET` bound.)

Companion docs: `docs/ESTORE-BUILD-GUIDE.md` (store build guide),
`AGENTS.md` (repo contract). The payment gate in `lib/stripe-checkout.ts`
(fulfillment only when `payment_status` is `paid` / `no_payment_required`)
is not changed by anything in this runbook.

---

## 1. What already exists (done, verified Dec 10, 2026)

| Piece | State |
|---|---|
| Preview Worker config | `wrangler.preview.toml` → Worker name `gearswipe-preview`, no routes, no production bindings |
| Preview database | D1 **`gearswipe-preview`** (`813e176c-47df-4de7-a5e5-435f7069c851`) — created in the Cloudflare account; production DB is `gearswipe` (`f6a19265-…`) and is never referenced by the preview config's binding |
| Schema | All 8 repo migrations applied to the preview DB and recorded in its `d1_migrations` table (24 tables, incl. `gearswipe_license_keys`, `gearswipe_orders`) |
| Test key | Exactly one, seeded and verified in the preview DB: product `windows-11-pro-key`, value `TEST-DO-NOT-REDEEM-GEARSWIPE-PREVIEW-0001`, status `available`. Re-seed any time with `npm run preview:seed` (remote) or `npm run preview:seed:local` (idempotent). `scripts/seed-preview-db.sh` requires an explicit `--remote` or `--local` — there is no default mode — refuses unless the preview config's **parsed** `DB` binding (the actual `[[d1_databases]]` entry with `binding = "DB"`, read structurally, so the canonical id sitting in a comment or another binding does not count) is the canonical preview database, and in remote mode first resolves the UUID Cloudflare actually holds for the database named `gearswipe-preview` (`wrangler d1 list --json`) and refuses on any mismatch or unresolvable lookup, so a seed can only land in the verified preview database |
| Webhook handler | Already in the codebase: `POST /api/stripe/webhook` (`app/api/stripe/webhook/route.ts`). `GET` on it returns the route's own `405 Method not allowed` — the cheapest proof the route is live on a deployment |
| Local verification | Exercised locally Dec 10, 2026 via the app's own dev path (`vinext dev`, Miniflare D1 with all migrations + the same seed applied): `GET /` → 200; `GET /store` → 200 with the Windows 11 Pro product buyable; `GET /api/stripe/webhook` → **405** `{"ok":false,"message":"Method not allowed."}`; `POST /api/stripe/webhook` with no secrets → `stripe_not_configured` (fails closed); `POST /api/store/checkout` with no secrets → `503 stripe_not_configured` and **no order created**, test key still `available`. The deploy package was also validated: `npm run preview:deploy`'s config step + `wrangler deploy --dry-run` succeed (see §2 step 0) |

**Not yet done:** the preview Worker has not been deployed to Cloudflare
(see §2, step 0) and no Stripe secrets are bound to it (Robert's steps,
§2). Until both happen, the hosted preview URL does not exist and no
hosted checkout can run. Nothing in §1 depends on either.

---

## 2. Robert's steps, in order

### Step 0 — Deploy the preview Worker (one time)

From a checkout of this repo with Cloudflare access (dashboard login or a
restored Workers Builds token):

```bash
npm run preview:deploy
```

That is: build the app, derive the preview deploy config
(`dist/server/wrangler.preview.json`, via
`scripts/build-preview-deploy-config.mjs` — it takes the built config and
rewrites only the Worker name, the D1 binding, and drops the production
Workflow/service bindings; it refuses to emit a config that references
the production database), then `wrangler deploy` that config. Before
emitting anything, the generator also validates the **active** D1
binding: it resolves the UUID Cloudflare actually holds for the database
named `gearswipe-preview` (`wrangler d1 list --json`) and refuses if that
UUID is not the canonical preview id in `wrangler.preview.toml` — or if
the lookup cannot be resolved at all, which is why this step needs
Cloudflare access configured, not just a checkout. The binding checks
are structural on both sides: the generator parses `wrangler.preview
.toml` and validates its actual `DB` binding entry, and it validates the
built config's parsed `DB` binding is the production database it exists
to rewrite — a matching id in a comment or another binding satisfies
neither check. The emitted config carries the built config's
`compatibility_date` and `compatibility_flags` through unchanged, and
the generator asserts this before writing — but preservation is only
half the rule: the built config must also **contain** the compatibility
settings the SSR runtime needs (a pinned `compatibility_date` plus the
flags `nodejs_compat` and `enable_nodejs_process_v2`). A built config
missing any of them is refused, with the missing flag named, rather
than faithfully copied. `tests/preview-test-env.test.mjs` covers all of
this.

Do **not** substitute `wrangler deploy --config wrangler.preview.toml`:
wrangler would try to bundle `worker/index.ts` itself and fail on
vinext's virtual modules (`virtual:vinext-rsc-entry`, …). The deployable
unit is the vinext build output — the same reason production deploys go
through the framework-aware Cloudflare Git integration.
`wrangler.preview.toml` is still the source of truth for the preview
name/database and for all `wrangler d1` preview work.

This creates the separate `gearswipe-preview` Worker, reachable at:

```
https://gearswipe-preview.goldshore.workers.dev
```

Sanity-check before continuing:

```bash
curl -i https://gearswipe-preview.goldshore.workers.dev/api/stripe/webhook
# expect: HTTP 405, {"ok":false,"message":"Method not allowed."}
curl -s https://gearswipe-preview.goldshore.workers.dev/store | head
# expect: the storefront page HTML
```

If the webhook `GET` returns anything else (404, 1101, a redirect), the
preview deploy is not serving current code — stop and fix the deploy
before touching Stripe. (Merged ≠ deployed; verify, don't assume.)

### Step 1 — Create the Stripe sandbox and register the webhook

Using Stripe's sandbox flow (<https://docs.stripe.com/testing-use-cases>):

1. In the Stripe Dashboard, create or switch to a **sandbox** (test-mode)
   environment for the GearSwipe account. Everything below happens in
   test mode — test API keys only (`sk_test_…`, `pk_test_…`).
2. Go to **Developers → Webhooks → Add endpoint** (still in the sandbox).
3. Endpoint URL — the **preview** Worker, not production:

   ```
   https://gearswipe-preview.goldshore.workers.dev/api/stripe/webhook
   ```

4. Select exactly these four events:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded`
   - `checkout.session.async_payment_failed`
   - `checkout.session.expired`
5. Create the endpoint, then reveal and copy its **signing secret**
   (`whsec_…`). This value goes only into the preview Worker's secrets
   (step 2) — never into the repo, an issue, or a PR.

### Step 2 — Bind the two secrets to the PREVIEW Worker only

```bash
npx wrangler secret put STRIPE_SECRET_KEY --config wrangler.preview.toml
# paste the sandbox sk_test_… key (from Robert's notes / the sandbox dashboard)

npx wrangler secret put STRIPE_WEBHOOK_SECRET --config wrangler.preview.toml
# paste the whsec_… from step 1
```

(The dashboard equivalent — Workers & Pages → **gearswipe-preview** →
Settings → Variables and Secrets — is equally fine. The one thing that
matters: the Worker selected is `gearswipe-preview`, **not** `gearswipe`.)

Notes:

- `lib/stripe-checkout.ts` **rejects live keys by design**; a `sk_live_…`
  value fails closed with `live_key_rejected`. Only test keys can ever
  work in this lane until a separate go-live decision.
- With no secrets bound, checkout returns `503 stripe_not_configured` and
  the webhook returns `503` — that is the correct pre-setup behavior, not
  a bug.

### Step 3 — Run the test purchase

1. Open `https://gearswipe-preview.goldshore.workers.dev/store`.
2. Buy **Windows 11 Pro Key** (the product holding the test key) and check
   out. You are redirected to Stripe's hosted Checkout on the sandbox.
3. Pay with a Stripe test card, e.g. `4242 4242 4242 4242`, any future
   expiry, any CVC, any email (use one you control — it lands on the
   order row).
4. Stripe redirects back to the preview success page
   (`/store/checkout/success?session_id=…`), which polls
   `GET /api/store/order?session_id=…` until the webhook fulfills the
   order, then displays the delivered key.
5. In the Stripe sandbox dashboard, confirm the webhook delivery for
   `checkout.session.completed` shows a `200` response from the preview
   endpoint.

---

## 3. Pass criteria (all must hold)

1. **Order fulfilled:** the success page displays exactly
   `TEST-DO-NOT-REDEEM-GEARSWIPE-PREVIEW-0001`, and the preview DB shows
   the order `status = 'fulfilled'` with that key `status = 'sold'`
   (check: `npx wrangler d1 execute gearswipe-preview --config wrangler.preview.toml --remote --command "SELECT status FROM gearswipe_orders ORDER BY created_at DESC LIMIT 1"`).
2. **Reservation held before payment:** between checkout creation and
   webhook delivery, the pending order holds the pool's only key — a
   second checkout attempt for the same product in that window reports
   sold out rather than double-selling the key.
3. **Duplicate webhook does not double-deliver:** resend the
   `checkout.session.completed` event from the Stripe dashboard
   (Developers → Webhooks → the endpoint → resend). The response is still
   `200`, the order still holds the **same** key, and the preview pool
   still shows exactly one key, sold once. (Idempotency is enforced in
   `lib/license-pool.ts` `claimKeyForOrder`.)
4. **Unpaid session delivers nothing:** start a second checkout (after
   re-seeding a second labeled test key, or before paying in a fresh
   session), abandon/expire it, and let `checkout.session.expired` fire —
   or complete a session with a delayed payment method that fails. The
   order ends `expired`, no key is claimed, and the key returns to the
   available count. A session whose `payment_status` is not `paid` never
   fulfills — that is the payment gate working, not a failure.
5. **Production untouched:** gearswipe.com behaves exactly as before, the
   production `gearswipe` D1 still has an empty license pool, and the
   production Worker still has no Stripe secrets bound.

Record the evidence (order id, session id, screenshots of the success
page and the webhook delivery log) in the PR or issue that closes this
test. Passing this runbook proves reservation + delivery on the preview.
It does **not** prove key activation, and it is not a go-live: production
still needs a real supplier key in the production pool and Robert's
separate go-live decision before any real sale.

---

## 4. Cleanup / reset

- Re-seed the test key: `npm run preview:seed` (only works while it is
  `available`; if a test sold it, delete the preview order/key rows or
  recreate the preview database — it is disposable by design).
- The whole preview can be torn down by deleting the `gearswipe-preview`
  Worker and D1 database in the Cloudflare dashboard. Nothing in
  production references either.
