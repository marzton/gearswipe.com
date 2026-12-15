# GearSwipe Inventory Manager — Plan & Spec

**Status:** Plan for review (Dec 10, 2026). Owner: Robert Marston.
**What it is:** a *private*, operator-only tool that pulls products from
supplier/dropship sources into GearSwipe-owned inventory records, holds them
in a review queue, and — only on approval — pushes them out as Medusa drafts
and storefront-ready data.
**What it is not:** a public surface, an auto-lister, or a second canonical
catalog. Per `AGENTS.md`, external providers are replaceable evidence
sources; GearSwipe owns the records (`gs_id` is the canonical identity).
Medusa is a downstream target, never the source of truth.

Companion docs: `docs/ESTORE-BUILD-GUIDE.md` (commerce rules — MAP floor, no
live quantities before supply is confirmed), `docs/SHOP-UX-PLAN.md`
(storefront, on main), `docs/COMMERCE-INTEGRATION-SPEC.md` (integration
contracts — lands on main with PR #257; until then it lives on that branch).

---

## 1. Why

Supplier data already flows in by hand: the Petra dealer feed (2,167 SKUs
with dealer cost, MSRP, MAP, quantity on hand, UPC) was pulled and analyzed
manually on Dec 10, 2026. Every future source (D&H, Ingram, a pasted product
URL) repeats that work. The inventory manager makes intake a pipeline with a
review gate, so what reaches the store is deliberate, priced correctly, and
traceable to its source row.

## 2. Principles

1. **Imported ≠ listed.** Everything lands in staging. Nothing reaches
   Medusa or the storefront without an explicit approval step.
2. **Provenance on every record** (repo canonical-data principle): source
   provider, source identifier, source URL where available, retrieval
   timestamp, normalization version, confidence. A price you cannot trace
   to a source row does not ship.
3. **Supplier content is evidence, not copy.** Source titles/descriptions
   are stored as source evidence. GearSwipe's own title/description are
   separate fields, written or approved by the operator.
4. **Freshness is a feature.** A feed is a snapshot. Re-pulls diff against
   the stored record (cost, MAP, stock) and surface changes for review;
   stale records are marked, never silently trusted.
5. **Fail closed.** A malformed feed, a missing MAP check, or an unknown
   source state blocks promotion — it never defaults to "list it."
6. **Private by construction.** Operator auth only (the repo's existing
   admin/operator auth), no public routes, no storefront reads from staging
   tables.

## 3. The record (data model)

One `inventory_records` row per source product, keyed by `gs_id`, unique on
`(source_provider, source_id)`:

| Field group | Fields |
|---|---|
| Identity | `gs_id`, `source_provider` (e.g. `petra`, `dh`, `ingram`, `url-intake`), `source_id` (supplier SKU), `upc` (nullable; primary dedupe key when present) |
| Source evidence (explicit, required) | `source_title`, `source_description`, `source_url`, `source_evidence_ref` (where the raw evidence is retained — feed file + row number, export file + line, or the stored payload blob key), `source_payload_hash` (hash of the raw source row/payload as received), `source_license_attribution` (the source's license/attribution requirements for its data and images, per the repo's canonical-data principle — e.g. feed terms, "dealer use only," image rights; a record with restrictive terms carries them into every downstream use), `retrieved_at`, `normalization_version`, `confidence`. A record with no `source_evidence_ref` cannot leave `imported` — every commercial on the record must trace to retained evidence, not to a memory of it |
| Commercials | `dealer_cost_cents`, `msrp_cents`, `map_cents` (nullable), `currency` |
| Availability | `qty_on_hand`, `po_eta_date` (nullable), `availability_checked_at` |
| Operator fields | `dropship_eligible` (`unknown` / `confirmed` / `no` — per-item, set by the operator from supplier confirmation; **no feed carries this**), `eligibility_note`, `eligibility_confirmed_at` |
| GearSwipe fields | `gs_title`, `gs_description`, `category`, `approved_selling_price_cents` (nullable until approval; set **only** by the operator at the `approved` transition — never computed from source fields, never auto-derived from cost/MSRP/MAP; every push and listing reads this field and no other price), `medusa_product_id` (nullable, set on push) |
| Lifecycle | `state` (see §4), `state_changed_at`, `approved_by`, `approved_at` |

Digital keys are **out of this table's scope**: the license pool
(`lib/license-pool.ts`) is already the digital inventory system. The manager
links to it from the operator UI; it does not duplicate it.

## 4. Lifecycle (the review queue)

`imported → needs_review → approved → pushed_draft → listed`, with
`rejected` as a side state. **Staleness is not a lifecycle state** — it is a
separate, derived dimension that can apply to a record in any state: a
record is stale for purchasing decisions when its `availability_checked_at`
is older than the freshness window (§6). Staleness never changes the
lifecycle state by itself, and a re-pull that refreshes availability clears
it automatically — with one exception: for a changed acted-on record, a
re-pull does not refresh `availability_checked_at` until the operator
accepts the diff proposal, so the record stays stale (fails closed) in the
meantime (§6). A record can be both `approved` and stale at once, and
the two facts are displayed independently.

- **imported:** adapter output, unexamined. Invisible everywhere else.
- **needs_review:** passed mechanical checks (parse, dedupe, price sanity);
  waiting on the operator for content, eligibility, and price decisions.
- **approved:** operator-approved GearSwipe fields + commercials. Eligible
  for push.
- **pushed_draft:** a Medusa **draft** exists (`medusa_product_id` set).
  Drafts are not purchasable and not public — consistent with the shop
  plan's cutover gates, which govern when anything becomes buyable.
- **listed:** the operator has promoted the product through the normal
  storefront path. The manager records it; it does not perform it.
- **rejected:** operator declined (reason kept). Re-imports of the same
  source row do not resurrect it without an explicit un-reject.
- A source row that **disappears** from a re-pull is flagged on the record
  (`source_missing_since`) for operator review — never an automatic state
  change. Listed products whose records go stale or missing raise an
  operator alert; they are never auto-delisted by the importer.

Mechanical checks at import: required fields present; `dealer_cost > 0`;
`map ≤ msrp` when both exist (violations flagged, not fixed); UPC format
sane; duplicate `(provider, source_id)` updates in place; duplicate UPC
across providers flagged for operator merge decision.

## 5. Source adapters (tiered by reliability)

- **Tier 1 — structured feed/API (build first).** Petra CSV is the reference
  implementation: the Dec 10 feed's real shape (header on line 3; columns
  include PRICE, MSRP, MAP, AVAILABLE, UPC, PO ETA DATE) is the fixture.
  D&H and Ingram adapters slot in here when their access lands. One adapter
  per source, each emitting the §3 record; adapters never write GearSwipe
  fields.
- **Tier 2 — portal export.** Where a supplier offers only a logged-in
  portal export, the adapter consumes the export file the operator
  downloads. **No credential-storing scrapers**: the manager never holds a
  supplier password, and no adapter logs into a portal autonomously.
- **Tier 3 — URL intake (build last).** Operator pastes a product URL; the
  adapter extracts what it can (title, images, public price) at **low
  confidence**, with no cost/MAP/stock claims — public pages do not carry
  dealer data. Tier 3 records always enter at `needs_review` with the
  missing-commercials gaps shown explicitly.

## 6. Re-pull & diff

- Scheduled or manual re-pull per Tier 1 source; each run stores a run
  record (source, timestamp, rows seen, rows changed).
- Diff per record: cost delta, MAP delta, stock delta, row disappeared.
  Changes land as a **review proposal** on the record — approved records
  keep their approved values until the operator accepts the change.
- Freshness window: availability older than 7 days makes the record stale
  for purchasing decisions (the derived dimension in §4; display-only data
  fields are exempt from the purchasing block).
- Metadata refresh on re-pull: for unchanged rows (and in-place updates to
  unapproved rows), a re-pull refreshes `retrieved_at` /
  `availability_checked_at` and recomputes staleness. For changed acted-on
  records, keep the last accepted `availability_checked_at` until the diff
  proposal is accepted — the record fails closed and stays stale for
  purchasing in the meantime (the §4 exception). This metadata refresh is
  the one change an otherwise-identical re-import is allowed to make, and
  it never touches lifecycle state, commercials, or GearSwipe fields (see
  the Phase 0 idempotence test in §9).

## 7. Push to Medusa

- Push acts only on `approved` records with `dropship_eligible=confirmed` for physical products; creates or updates a Medusa
  **draft** via the Medusa admin API; stores the returned product id.
- Prices pushed are the record's `approved_selling_price_cents` — never a
  raw source field and never a value computed at push time — and never
  below MAP (a below-MAP approved price blocks the push with an
  operator-visible error). A record with no approved selling price cannot
  be pushed.
- Push is idempotent: re-pushing updates the same draft, never duplicates.
- Rollback is trivial by design: drafts are invisible to the storefront
  until the separate cutover process promotes them.

## 8. Operator UI (private)

One queue screen, in the repo's existing operator surface style:
filterable by source/state/brand; record detail with source evidence beside
the GearSwipe fields; approve/reject; eligibility toggle with note;
diff-accept on re-pull changes; push-to-Medusa-draft action with result
shown. No bulk "approve all." Bulk import is fine; bulk approval is not.

## 9. Build phases (each verified against its acceptance)

**Scope control:** only Phase 0 is recommended at this time. Each later
phase requires its own explicit approval before work starts; approval of
this spec is approval of Phase 0's scope only.

- **Phase 0 — Data layer + Petra importer.** Table + importer CLI for the
  Petra feed; mechanical checks; run records; the lifecycle states exist
  at the data layer from day one (set directly or via CLI — the review UI
  is Phase 1, but the importer's respect for record states is a Phase 0
  property). *Acceptance:*
  1. Importing the real Dec 10 feed produces the expected record counts
     (2,167 rows in; dedupe and flag counts match the existing feed
     analysis).
  2. **Identical re-import test:** importing the same file a second time
     changes no record's lifecycle state, commercials, or GearSwipe
     fields, and the run record reports zero content diffs. (Retrieval
     metadata — `retrieved_at`, `availability_checked_at` — refreshes and
     staleness is recomputed, per §6; that refresh is not a content
     change.)
  3. **Changed-row re-import test:** with records pre-seeded in `approved`
     and `rejected` states, importing a feed in which those rows' source
     values changed must (a) record the changes as pending diff proposals,
     (b) leave the approved record's approved values untouched, and
     (c) leave the rejected record `rejected` — a changed supplier row
     never revives a rejected item and never overwrites an approved value.
     Genuinely new rows still enter as `imported`.
  4. **Changed-record freshness carve-out test:** with an `approved` record
     pre-seeded near the freshness boundary, importing a feed in which that
     row's source values changed must (a) leave the record's
     `availability_checked_at` at its last accepted value — no refresh —
     (b) keep the record stale for purchasing decisions once the window
     passes, and (c) refresh `availability_checked_at` and clear staleness
     only after the operator accepts the diff proposal. The same re-import
     applied to an unchanged approved row refreshes
     `availability_checked_at` normally (test 2).
- **Phase 1 — Review queue UI.** Queue + detail + approve/reject +
  eligibility fields. *Acceptance:* an operator can take one Petra record
  from `imported` to `approved` end to end, with provenance visible
  throughout, and a rejected record stays rejected across a re-import.
- **Phase 2 — Re-pull diff + Medusa draft push.** *Acceptance:* a modified
  feed (cost/MAP/stock changed on known rows) produces diff proposals on
  exactly those rows; pushing an approved record creates one Medusa draft
  (verified in Medusa admin), and re-pushing updates it in place; a
  below-MAP price blocks the push.
- **Phase 3 — URL intake adapter.** *Acceptance:* a pasted supplier URL
  creates a low-confidence `needs_review` record with its gaps itemized,
  and cannot reach `approved` until an operator supplies the missing
  commercials.

## 10. Out of scope (explicitly)

Autonomous portal scraping or stored supplier credentials; automatic
listing, pricing, or delisting; order placement with suppliers (the manager
stops at inventory — purchasing is the dropship flow's job); customer-facing
anything; replacing the license pool for digital keys.
