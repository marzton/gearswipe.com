# GearSwipe commerce, hooks, and notifications
Status: implementation specification and staging checklist. Code on main, code
in a PR, enabled configuration, and a verified live transaction are different
states. Do not mark a later state complete on evidence from an earlier one.

## Ownership and environment boundaries
- The storefront stays on Cloudflare Workers. GearSwipe's own records, keyed
  by `gs_id`, are the canonical catalog; Medusa is a replaceable downstream
  provider — a product editor and publishing target GearSwipe pushes to, and
  a source of evidence — never the canonical catalog. It runs on a separate
  Node/PostgreSQL service.
  GearSwipe renders shared routes from product records, not from per-item source
  files. No checkout migration is implied by catalog adoption.
- Stripe remains the only payment processor. D1 is the current GearSwipe
  order/reservation store for the digital-key lane. Treat Stripe as payment truth
  and the GearSwipe order as fulfillment truth; reconcile their identifiers.
- Local fixtures and hosted previews use separate storage, credentials, sandbox
  Stripe events, standalone mail sinks, and non-redeemable keys. A preview
  deployment must never inherit the production D1 or production service
  bindings. No test price, key, order, or address enters production.
- Keep admin and preview surfaces behind operator/preview authorization. The
  inbound Stripe sandbox webhook needs its own reachable HTTPS path, verified
  by Stripe signature; it must not be behind an interactive login. Do not
  expose the rest of preview to make a webhook work.

## Integration inventory
| Surface | Code / current role | Activation gate |
| --- | --- | --- |
| Cloudflare Workers + D1 | Main storefront, operator APIs, order, key pool | Check intended Worker, binding IDs, deployed version and live route |
| Cloudflare Workers Builds | Git-to-build and deploy | A GitHub merge is not a deploy; match commit/version and smoke-test |
| Cloudflare Access + NextAuth | Operator identity and protected operations | Verify least-privilege membership; local fallback is not prod access |
| Cloudflare Turnstile | Forms, including newsletter and quote flows where wired | Match widget action, hostname, and token verification; don't weaken checks |
| Cloudflare Email Routing | Inbound aliases; forwards to an approved mailbox | Verify delivery and folder placement; this is not outbound SMTP |
| GS API service binding + email adapter | Newsletter double opt-in and notification routes; inspect each path separately | Preview must not forward to production; verify operator and customer mail with test recipients |
| Stripe Checkout + webhook | Test-mode client, digital key reservation/fulfillment | See [preview setup PR](https://github.com/marzton/gearswipe.com/pull/256); a registered endpoint and working payment are separate proofs |
| Medusa | Preview-only Store API adapter and shared product route | A real preview sales channel, one published and one draft fixture, and edit proof |
| Sanity integration | Editorial/content capability; not a price or inventory source | Verify dataset and published-content boundaries before enabling |
| Cloudflare Workflows / AI Search | Discovery, targeted search, product research, editorial draft support | Confirm bindings; approved sources only; never publish, send mail, or change prices by default |
| Queues + D1 outbox | Proposed durable event delivery and retries | Add after checkout sandbox passes; queue is delivery, D1 ledger is evidence |
| GitHub CI/PR hooks | Builds, lint, secret scanning, local checks | Do not read missing checks as passing; retain exact commit and output |
| GA4, Zaraz, Meta, TikTok | Separate consent-gated measurement integrations | No receipt tokens, licenses, emails, or preview events; no ad spend in this rollout |
| AdSense / ads.txt | Seller verification is distinct from serving ads | Do not enable an ad loader on checkout, receipts, or preview |
| Petra/Ingram, Amazon and affiliates | Supplier/marketplace adapters, not canonical product records | Selling rights, actual stock, minimum advertised price, platform rules and owner approval |

## Shared product contract
- `id / gs_id`: immutable internal ID; `handle`: unique stable public slug;
  title, short summary, full plain/rich description, brand, category, collections,
  status (draft, active, archived), sales channel and media ordered by editorial
  role with alt text and rights/provenance. Record seller and source identity
  separately from catalog identity.
- Variants: immutable ID + unique SKU, option name/value pairs (e.g. size/color),
  optional UPC/MPN, unit amount/currency stored in minor units at the GearSwipe
  boundary, tax class, shipping/fulfillment lane, availability and source check
  timestamp. Normalize upstream prices with explicit currency rules; do not
  assume every upstream uses cents. Require validated image rights, real pricing,
  MAP if applicable, fulfillment eligibility and stock before publishing.
- Separate `interest_only`, `digital_key`, `physical` and `quote_only`.
  Interest-only is a catalog status/lane with no checkout capability; a form
  opts into the requested service separately from marketing. Physical listings
  require supplier rights and stock; digital listings require a confirmed key
  source before real sales; quote-only listings never expose a fake buy price.
- Use one `/products/[handle]` template, server pricing and availability,
  indexed canonicals for published products only, appropriate Product/Offer
  metadata only when actual offer data exists, and 404 for absent or draft
  records. Preview stays out of search. Preserve handles on edits; intentional
  migrations can redirect old published URLs if a real replacement exists.
- Agents can draft content and suggest SKU matches, never invent supply,
  publish, change live inventory/price, issue money movement, or ingest raw keys
  into prompts. Operator writes must use authorization, a per-action record,
  version checks and a reviewable diff or rollback.

## Checkout and fulfillment
1. Browser submits SKU/variant and bounded quantity, not price, stock or a
   webhook claim. Server rechecks product publication, currency, price, inventory
   and fulfillment lane. Store the accepted snapshot with internal order ID and
   a client retry key. Unavailable returns a stable sold-out response and no
   Stripe session. Quote and interest flows are separate.
2. Current digital lane: reserve a key before checkout, attach the sandbox
   Checkout Session to the draft order, and roll the reservation back if session
   creation cannot complete. Before broader rollout, prove concurrent requests
   cannot reserve the same key and a timed-out session cannot strand inventory.
3. Redirect to Stripe Checkout. Returning to the success page is not proof of
   payment. Current Stripe path: `POST /api/stripe/webhook` and Checkout session
   events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
   and `expired`. Configure them on the sandbox endpoint and give each
   environment its own secrets. Verify raw signed body before side effects.
4. Before fulfillment, match order, session, expected amount/currency and payment
   status. Current code rejects unpaid/missing payment status for key delivery;
   verify amount/currency reconciliation and durable webhook-event deduplication
   as separate gates, not as assumed existing capabilities. Only a verified
   paid event wins fulfillment; any explicitly supported zero-cost transaction
   remains a distinct policy choice. Don't fix old tests by weakening this rule.
5. Current success page reads the order and shows a key only after fulfillment;
   it is not a fulfillment email. Harden receipt access before production:
   short-lived buyer-scoped proof, no-store, no-referrer, no third-party tracking,
   and no secrets in API errors, logs, status payloads or notifier bodies.
6. A canceled/expired/unpaid session releases only its own pending reservation.
   Stripe refunds are operator-approved and reconciled to the internal order.
   Refund mirroring is not implemented in the checkout-session webhook; add
   an explicit refund path and ledger. A delivered key is never automatically
   returned to stock. For physical goods, ordering from a supplier is a later,
   approved action after payment; no empty-stock promises.
7. Preview evidence: failed paths deliver nothing; one sandbox payment reserves
   and delivers one non-redeemable key; a replay does not duplicate fulfillment
   or alerts; refund is verified independently and audited; production counts,
   bindings and website remain unchanged.

## Notifications: event contracts and recipients
Use immutable `event_id`, `event_type`, `schema_version`, `occurred_at`,
`environment`, `order_id` or `gs_id`, `correlation_id`, and sanitized
metadata. Use unique `(environment, provider, provider_event_id)` to dedupe
inbound events; enqueue only after durable acceptance. Commit order transition
and outbox row together; keep a replayable failure state without duplicate side
effects. Consumers use a per-notifier delivery key, bounded retries, a dead-letter
queue, and explicit replay authorization. Redact buyer details, credentials,
addresses and licenses from operational telemetry.

| Event family | Notification and gate |
| --- | --- |
| `catalog.draft_created`, `catalog.publish_requested` | Operator queue only; before/after diff, SKU and reason |
| `catalog.published`, `inventory.low`, `supplier.sync_failed` | Operator digest; threshold/rate limit noisy repeats |
| `order.payment_verified`, `order.fulfilled` | Buyer transactional receipt/status link if enabled; operator summary; never send the key in email |
| `order.fulfillment_failed`, `order.refund_recorded` | Operator escalation; buyer update after approved messaging policy |
| `checkout.session_expired` | Release pending reservation; routine aggregate, not an individual admin page |
| `webhook.rejected`, `queue.dead_lettered`, `deployment.smoke_failed` | Sanitized operator alert, rate-limited; exclude signed payloads and tokens |
| Newsletter/review/marketing | Distinct opt-in and unsubscribe; no marketing from order consent; neutral review requests only after fulfillment |
| Agent/tool completion | Internal audit/status only. Repo checks and hourly operator reporting never trigger buyer communications |

Inbound provider webhooks are not operator notifications. A transport sends only
approved event classes to authorized recipients (buyer, operator inbox, or test
sink), using environment-specific settings. Receiving at an alias does not
authorize send-as or recurring email. Event statuses distinguish accepted,
queued, sent, delivered/failed, and unknown; a provider send ID is not delivery.

## Staging Loop and evidence
1. Push one focused change with tests and PR. Record commit and check output.
2. Deploy the same commit to the isolated preview, record version/host/bindings.
   Restore/verify build access as needed; don't use the production config as
   a preview deploy or bypass review to make status look green.
3. Check catalog fixture before and after an approved edit with the same Worker
   version. From the repository root:
   `node scripts/verify-staged-catalog.mjs https://PREVIEW-HOST published-handle draft-handle "Unique revised fixture title" "Unique prior fixture title"`
   For Access, use a preview-only service token via process environment. The
   verifier refuses to send Access credentials unless the target origin is
   listed in `STAGED_CATALOG_ALLOWED_ORIGINS` (comma-separated exact origins,
   set by the operator) — a typo'd or unapproved host never receives them.
   This command makes GETs only, rejects the production hosts and redirects,
   checks the shop link and current title, and requires a draft 404. Record
   evidence before and after; an unchanged Worker version must be checked
   separately.
4. Run the Stripe preview runbook separately. Test signature rejection, paid
   fulfillment, duplicate delivery, expiry, refund, and operator visibility
   before discussing cutover. Don't award paid-order points for a dry run,
   test mail, registered webhook, or prototype.
5. Fix the failing stage and repeat. Production requires owner approval and
   post-deploy checks: shop reachable, retired paths retired, correct version,
   no preview config, checkout and rollback verified.

References: [Stripe webhook verification](https://docs.stripe.com/webhooks),
[Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment.md?ui=full-page),
[Medusa Store API keys](https://docs.medusajs.com/resources/storefront-development/publishable-api-keys),
[Cloudflare Email Routing](https://developers.cloudflare.com/email-routing/),
[Cloudflare Queues retries](https://developers.cloudflare.com/queues/configuration/batching-retries/).
