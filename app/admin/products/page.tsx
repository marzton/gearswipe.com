import { getRuntimeEnv } from "@/db";
import type { D1Like } from "@/lib/license-pool";
import { loadReviewQueueRows, type ReviewQueueRow } from "@/lib/inventory/review-queue";
import type { MerchandisingTag } from "@/lib/inventory/merchandising";
import { AdminProductActions } from "@/components/admin-product-actions";
import { AdminProductAdd } from "@/components/admin-product-add";
import {
  INVENTORY_BLOCKER_LABELS,
  loadInventoryRows,
} from "@/lib/admin-store-dashboard";
import {
  STOCK_CHECK_LABELS,
  canListNow,
  mergeProductRows,
  type CombinedProductRow,
} from "@/lib/admin-products";

// Operator-only surface (the /admin layout enforces requireAdminAuth). This is
// the combined Products + Inventory home: the Phase 1 review queue
// (docs/INVENTORY-MANAGER-PLAN.md §8) and the store inventory dashboard were
// two views of the same inventory_records table, so they live in one table
// now — curation fields and sales signals beside stock quantity, stock-check
// freshness, buyability, and the list/unlist controls for the same record.
// Pushing to Medusa (plan §7) requires MEDUSA_STORE_ORIGIN and
// MEDUSA_ADMIN_SECRET_KEY to be set (see lib/inventory/medusa-admin.ts); the
// push button reports "not configured" clearly when they aren't.
export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function formatCents(cents: number | null | undefined): string {
  return cents === null || cents === undefined ? "—" : money.format(cents / 100);
}

function formatDate(ms: number | null | undefined): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
  });
}

const STATE_LABELS: Record<string, string> = {
  imported: "Imported",
  needs_review: "Needs review",
  approved: "Approved",
  pushed_draft: "Draft",
  listed: "Listed",
  rejected: "Rejected",
};

const TAG_LABELS: Record<MerchandisingTag, { label: string; className: string }> = {
  hot: { label: "Hot", className: "bg-[#fdecea] text-[#b42318]" },
  new: { label: "New", className: "bg-[#eef4ff] text-[#1849a9]" },
  deal: { label: "Deal", className: "bg-[#fff6e5] text-[#7a4a00]" },
  holiday_potential: { label: "Holiday pick", className: "bg-[#eafaf0] text-[#067647]" },
};

function TagBadges({ tags }: { tags: MerchandisingTag[] }) {
  if (tags.length === 0) return <span className="text-xs text-[#8b8d8f]">—</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {tags.map((tag) => (
        <span
          key={tag}
          className={`rounded-sm px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-[0.08em] ${TAG_LABELS[tag].className}`}
        >
          {TAG_LABELS[tag].label}
        </span>
      ))}
    </div>
  );
}

function RowImage({ row }: { row: ReviewQueueRow }) {
  if (row.imagePath) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={row.imagePath} alt="" className="h-12 w-12 border border-[#deded7] object-cover" />;
  }
  if (row.sourceUrl) {
    return (
      <a
        href={row.sourceUrl}
        target="_blank"
        rel="noreferrer"
        className="flex h-12 w-12 items-center justify-center border border-dashed border-[#deded7] text-[9px] uppercase text-[#8b8d8f] hover:border-[#111111] hover:text-[#111111]"
        title="View source evidence image — not yet listed, so it isn't served from GearSwipe's own storage"
      >
        Source ↗
      </a>
    );
  }
  return <div className="h-12 w-12 border border-dashed border-[#deded7]" />;
}

function getInventoryDb(): D1Like | null {
  return (getRuntimeEnv()?.DB as unknown as D1Like | undefined) ?? null;
}

export default async function ProductsPage() {
  const db = getInventoryDb();
  if (!db) {
    return (
      <main className="mx-auto max-w-6xl p-6 text-[#111111]">
        <h1 className="text-3xl font-bold">Products</h1>
        <p className="mt-3 border border-[#deded7] bg-[#fafaf8] p-4 text-sm">
          Database unavailable. Check the DB binding.
        </p>
      </main>
    );
  }

  const now = Date.now();
  const [reviewRows, inventoryRows] = await Promise.all([
    loadReviewQueueRows(db, { now }),
    loadInventoryRows(db, { now }),
  ]);
  const rows = mergeProductRows(reviewRows, inventoryRows, now);

  const counts = reviewRows.reduce<Record<string, number>>((acc, row) => {
    acc[row.state] = (acc[row.state] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <main className="mx-auto max-w-[1400px] p-6 text-[#111111]">
      <div>
        <h1 className="text-3xl font-bold">Products &amp; inventory</h1>
        <p className="mt-1 text-sm text-[#5f5f59]">
          One home for every product and its inventory record: supplier intake → review → approval →
          Medusa draft → list, per docs/INVENTORY-MANAGER-PLAN.md. Stock quantity, stock-check
          freshness, buyability, and the list/unlist controls act on the same record shown here.
          Nothing reaches Medusa or /shop without an explicit operator step at each stage.
        </p>
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs uppercase tracking-[0.1em] text-[#8b8d8f]">
          {Object.entries(STATE_LABELS).map(([state, label]) =>
            counts[state] ? (
              <span key={state}>
                {label}: <span className="font-semibold text-[#111111]">{counts[state]}</span>
              </span>
            ) : null,
          )}
        </p>
      </div>

      <AdminProductAdd />

      {rows.length === 0 ? (
        <p className="mt-6 border border-[#deded7] bg-[#fafaf8] p-4 text-sm">
          No inventory records yet. Add one with the form above, or run an importer (e.g.
          scripts/inventory-import.mjs for Petra) to pull supplier rows in.
        </p>
      ) : (
        <div className="mt-6 overflow-x-auto border border-[#deded7] bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-[#deded7] text-xs uppercase tracking-[0.12em] text-[#5f5f59]">
              <tr>
                <th className="p-2" />
                <th className="p-2">Item</th>
                <th className="p-2">State</th>
                <th className="p-2 text-right">Cost</th>
                <th className="p-2 text-right">MSRP / MAP</th>
                <th className="p-2 text-right">Approved price</th>
                <th className="p-2 text-right">Lead time</th>
                <th className="p-2 text-right">Stock / check</th>
                <th className="p-2">Buyable</th>
                <th className="p-2 text-right">Open orders</th>
                <th className="p-2">Tags</th>
                <th className="p-2 text-right">7d sales</th>
                <th className="p-2 text-right">7d PnL</th>
                <th className="p-2 text-right">All-time PnL</th>
                <th className="p-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ededeb]">
              {rows.map((combined: CombinedProductRow) => {
                const row = combined.review;
                const inventory = combined.inventory;
                const title = (row.gsTitle ?? "").trim() || row.sourceTitle;
                const description = row.gsDescription ?? row.sourceDescription;
                const blockers = inventory
                  ? inventory.blockers.filter((b) => b !== "not_listed")
                  : [];
                return (
                  <tr key={row.gsId} className="align-top">
                    <td className="p-2">
                      <RowImage row={row} />
                    </td>
                    <td className="max-w-[22rem] p-2">
                      <p className="font-medium">{title}</p>
                      {description ? (
                        <p className="mt-0.5 line-clamp-2 text-xs text-[#5f5f59]">{description}</p>
                      ) : null}
                      <p className="mt-0.5 text-xs text-[#8b8d8f]">
                        {row.sourceProvider} · {row.sourceId}
                        {row.category ? ` · ${row.category}` : ""}
                      </p>
                      {row.rejectionReason ? (
                        <p className="mt-0.5 text-xs text-[#b42318]">Rejected: {row.rejectionReason}</p>
                      ) : null}
                    </td>
                    <td className="p-2">
                      {STATE_LABELS[row.state] ?? row.state}
                      <span className="block text-xs text-[#8b8d8f]">
                        since {formatDate(row.stateChangedAt)}
                      </span>
                      {row.medusaProductId ? (
                        <span className="block text-xs text-[#8b8d8f]">Medusa: {row.medusaProductId}</span>
                      ) : null}
                    </td>
                    <td className="p-2 text-right">{formatCents(row.dealerCostCents)}</td>
                    <td className="p-2 text-right">
                      {formatCents(row.msrpCents)}
                      <span className="block text-xs text-[#8b8d8f]">{formatCents(row.mapCents)}</span>
                    </td>
                    <td className="p-2 text-right">{formatCents(row.approvedSellingPriceCents)}</td>
                    <td className="p-2 text-right">{row.poEtaDate ?? "—"}</td>
                    <td className="p-2 text-right">
                      {row.qtyOnHand}
                      <span
                        className={`block text-xs ${
                          combined.stockCheck === "expired"
                            ? "font-medium text-[#b42318]"
                            : combined.stockCheck === "aging"
                              ? "font-medium text-[#7a4a00]"
                              : "text-[#8b8d8f]"
                        }`}
                      >
                        {STOCK_CHECK_LABELS[combined.stockCheck]} ·{" "}
                        {combined.stockCheckAgeDays.toFixed(1)} d ago
                      </span>
                    </td>
                    <td className="p-2">
                      {inventory ? (
                        <>
                          <span className={inventory.sellable ? "font-medium text-[#067647]" : ""}>
                            {inventory.sellable ? "Buyable" : "Not buyable"}
                          </span>
                          {blockers.map((b) => (
                            <span key={b} className="block text-xs text-[#5f5f59]">
                              {INVENTORY_BLOCKER_LABELS[b]}
                            </span>
                          ))}
                        </>
                      ) : (
                        <span className="text-xs text-[#8b8d8f]">After approval</span>
                      )}
                    </td>
                    <td className="p-2 text-right">{inventory ? inventory.open_orders : "—"}</td>
                    <td className="p-2">
                      <TagBadges tags={row.signals.tags} />
                    </td>
                    <td className="p-2 text-right">
                      {row.signals.unitsSold7d}
                      <span className="block text-xs text-[#8b8d8f]">{row.signals.salesRatio7d.toFixed(2)}/day</span>
                    </td>
                    <td className="p-2 text-right">{formatCents(row.signals.pnlCents7d)}</td>
                    <td className="p-2 text-right">{formatCents(row.signals.pnlCentsAllTime)}</td>
                    <td className="p-2">
                      <AdminProductActions
                        gsId={row.gsId}
                        title={title}
                        state={row.state}
                        dropshipEligible={row.dropshipEligible}
                        suggestedPriceCents={row.approvedSellingPriceCents ?? row.mapCents ?? row.msrpCents}
                        canList={inventory ? canListNow(inventory) : false}
                        openOrders={inventory ? inventory.open_orders : 0}
                        gsTitle={row.gsTitle}
                        gsDescription={row.gsDescription}
                        category={row.category}
                        dealerCostCents={row.dealerCostCents}
                        msrpCents={row.msrpCents}
                        mapCents={row.mapCents}
                        qtyOnHand={row.qtyOnHand}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-6 border border-[#deded7] bg-[#fafaf8] p-4 text-xs text-[#5f5f59]">
        <p className="font-semibold text-[#111111]">How the tags and figures are computed</p>
        <ul className="mt-2 space-y-1">
          <li>
            <strong>New</strong> — moved to its current state within the last 14 days.
          </li>
          <li>
            <strong>Hot</strong> — 3 or more units sold in the trailing 7 days.
          </li>
          <li>
            <strong>Deal</strong> — approved price at least 10% below MSRP.
          </li>
          <li>
            <strong>Holiday pick</strong> — priced $15–$200 with at least $5 margin over dealer cost; a
            gift-price-band heuristic, not a seasonality model.
          </li>
          <li>
            <strong>PnL</strong> — (revenue − dealer cost × units) on sold orders, using the record&apos;s
            <em> current</em> dealer cost. Not an accounting figure if cost has changed since a past sale.
          </li>
          <li>
            <strong>Stock check</strong> — the last time stock was verified for the record. Past 5 days
            it shows “Check getting old”; past 7 days checkout stops for the item. Saving an edit with
            “I checked the stock just now” restamps it.
          </li>
          <li>
            <strong>Delete</strong> — removes the record for good. It is refused while the record has
            open orders; unlist instead. Order history is never deleted.
          </li>
          <li>
            Pushing to Medusa (API action <code>push_to_medusa</code>) creates a <strong>draft</strong>{" "}
            product (never published, never public) and records its id. Re-pushing updates the same
            draft — it never creates a second one. Listing does not require it: List takes an approved
            record straight to /shop once every buy gate passes.
          </li>
        </ul>
      </div>
    </main>
  );
}
