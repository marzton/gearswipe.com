# GearSwipe commerce pilot: Medusa
- Backend: the MIT-licensed [Medusa source](https://github.com/medusajs/medusa).
- Start a separate Node and PostgreSQL sandbox from the [official Medusa starter](https://github.com/medusajs/medusa-starter-default/tree/9565d9d5487e470137c63824fe58c59a2098bde8). Follow its setup directions and use test data only. The Cloudflare Worker continues serving GearSwipe; it does not run Medusa or PostgreSQL.
- In Medusa Admin, create a dedicated test sales channel. Create a publishable Store API key for that channel; do not use an admin key. Create two test product records with different handles and variants, publish only one, and assign it to the test channel. Keep the sandbox private behind access control.
- On the **preview storefront only**, set GEARSWIPE_CATALOG_PROVIDER=medusa-preview, GEARSWIPE_CATALOG_PREVIEW_HOST to the Access-protected preview hostname (include a port for local development), MEDUSA_STORE_ORIGIN to the sandbox origin, and MEDUSA_STORE_PUBLISHABLE_KEY to its channel key. These are runtime settings, not values to commit. Leave the provider unset in production.
- Verify /shop lists the published record, /products/<handle> shows its description and variants, the unpublished handle returns 404, an edit appears without a code change, and the preview never invokes checkout.
- The pilot is read-only. It does not migrate orders or inventory, assign prices, activate payments, or make product-specific routes. Keep the existing checkout and digital key fulfillment untouched. The later cutover requires an ID mapping, approved pricing and inventory, one test order with refunds, and agreement on which system owns each order and webhook.
- Rollback: unset GEARSWIPE_CATALOG_PROVIDER. The existing shop is restored and the generic Medusa product route returns 404.

## Delivery scorecard
Use 100 milestone points as a delivery score, not currency or a reason to spend
more model tokens. Award points only for recorded evidence; partial demos do not
count as production work. Do not pay or enable services without an approved budget.

| Gate | Points | Proof required |
| --- | ---: | --- |
| Retire the one-off page | 15 | Old public path no longer serves the page, and shop still loads. |
| Catalog adapter | 20 | Build and contract tests pass; pilot is off for production hosts. |
| Editorial workflow | 25 | A live sandbox admin edit appears on the shared template without a deploy, and a draft stays private. |
| Order lifecycle | 25 | One sandbox payment, fulfillment, refund, webhook retry and audit trail are verified. |
| Production acceptance | 15 | Owner approves cutover, production smoke checks pass, and rollback is proven. |

Each gate needs a pull request or run, output that proves it, and a brief note
on what remains unverified. Work in small batches. Escalate only for an actual
decision or access blocker; don't use retries to disguise a failed gate.
