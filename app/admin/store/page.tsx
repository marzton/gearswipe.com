import Link from "next/link";

import { getRuntimeEnv } from "@/db";
import { AdminInventoryActions } from "@/components/admin-inventory-actions";
import type { D1Like } from "@/lib/license-pool";
import {
  INVENTORY_BLOCKER_LABELS,
  PAID_ORDER_WARN_MS,
  STOCK_CHECK_WARN_DAYS,
  listOrdersNeedingOwner,
  loadInventoryRows,
  loadSalesSummary,
  type InventoryDashboardRow,
  type SalesBucket,
  type SalesTotal,
} from "@/lib/admin-store-dashboard";
import { DROPSHIP_STOCK_MAX_AGE_DAYS } from "@/lib/dropship-checkout";
import { orderNumber } from "@/lib/dropship-notifications";

// Operator-only surface (the /admin layout enforces requireAdminAuth).
export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function formatCents(cents: number | null | undefined): string {
  return cents === null || cents === undefined ? "—" : money.format(cents / 100);
}

function formatWait(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return `${Math.max(1, Math.floor(ms / 60_000))} min`;
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

function formatDate(ms: number | null | undefined): string {
  if (!ms) return "";
  return new Date(ms).toLocaleString("en-US", {
    timeZone: "America/New_York",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function Stat({ label, total }: { label: string; total: SalesTotal }) {
  return (
    <div className="border border-[#deded7] bg-white p-4">
      <p className="text-xs uppercase tracking-[0.18em] text-[#5f5f59]">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{formatCents(total.amountCents)}</p>
      <p className="text-sm text-[#5f5f59]">
        {total.orders} order{total.orders === 1 ? "" : "s"}
      </p>
    </div>
  );
}

function SalesStrip({ bucket }: { bucket: SalesBucket }) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Stat label="Today" total={bucket.today} />
      <Stat label="Last 7 days" total={bucket.last7Days} />
      <Stat label="All time" total={bucket.allTime} />
    </div>
  );
}

function canListNow(row: InventoryDashboardRow): boolean {
  return row.blockers.every((b) => b === "not_listed" || b === "external_link");
}

export default async function AdminStorePage() {
  const db = (getRuntimeEnv()?.DB as unknown as D1Like | undefined) ?? null;
  const now = Date.now();

  if (!db) {
    return (
      <main className="mx-auto max-w-6xl p-6 text-[#111111]">
        <Link href="/admin" className="text-sm underline">
          Back to admin
        </Link>
        <h1 className="mt-4 text-3xl font-semibold">Store</h1>
        <p className="mt-6 border border-[#deded7] bg-[#fafaf8] p-4 text-sm">
          The database isn&apos;t available, so the store can&apos;t be shown.
        </p>
      </main>
    );
  }

  const [summary, waiting, inventory] = await Promise.all([
    loadSalesSummary(db, { now }),
    listOrdersNeedingOwner(db),
    loadInventoryRows(db, { now }),
  ]);

  const agingListed = inventory.filter(
    (row) => row.state === "listed" && row.stock_check_age_days > STOCK_CHECK_WARN_DAYS,
  );
  const liveWaiting = waiting.filter((order) => order.livemode === 1);
  const testWaiting = waiting.filter((order) => order.livemode !== 1);
  const overdue = liveWaiting.some(
    (order) => order.status === "paid" && order.paid_at !== null && now - order.paid_at > PAID_ORDER_WARN_MS,
  );
  const test = summary.test;
  const hasTestOrders =
    test !== null && Object.values(test.byStatus).some((total) => total.orders > 0);

  return (
    <main className="mx-auto max-w-6xl p-6 text-[#111111]">
      <nav className="flex gap-4 text-sm">
        <Link href="/admin" className="underline">
          Back to admin
        </Link>
        <Link href="/admin/orders" className="underline">
          All orders
        </Link>
      </nav>
      <h1 className="mt-4 text-3xl font-semibold">Store</h1>

      {agingListed.length > 0 ? (
        <div className="mt-4 border border-[#f0b75e] bg-[#fff4e5] p-4 text-sm text-[#7a4a00]" role="status">
          <p className="font-medium">
            {agingListed.length} listed item{agingListed.length === 1 ? " has" : "s have"} a stock check
            older than {STOCK_CHECK_WARN_DAYS} days.
          </p>
          <p className="mt-1">
            Import a fresh Petra stock list before it reaches {DROPSHIP_STOCK_MAX_AGE_DAYS} days. After that,
            checkout stops for {agingListed.length === 1 ? "it" : "them"}.
          </p>
        </div>
      ) : null}

      {/* (a) Sales */}
      <section className="mt-6">
        <h2 className="text-xl font-semibold">Sales</h2>
        <p className="mt-1 text-xs text-[#5f5f59]">
          Live orders paid and not cancelled or refunded. Today starts at midnight New York time.
        </p>
        <div className="mt-3">
          <SalesStrip bucket={summary.live} />
        </div>
        {test && hasTestOrders ? (
          <div className="mt-4">
            <p className="text-xs uppercase tracking-[0.18em] text-[#7a4a00]">
              Test orders (Stripe test mode, not real money)
            </p>
            <p className="mt-1 text-sm text-[#5f5f59]">
              Today {formatCents(test.today.amountCents)} ({test.today.orders}) · 7 days{" "}
              {formatCents(test.last7Days.amountCents)} ({test.last7Days.orders}) · All time{" "}
              {formatCents(test.allTime.amountCents)} ({test.allTime.orders})
            </p>
          </div>
        ) : null}
        <p className="mt-3 text-xs text-[#5f5f59]">
          Live by status:{" "}
          {Object.entries(summary.live.byStatus)
            .filter(([, total]) => total.orders > 0)
            .map(([status, total]) => `${status.replace(/_/g, " ")} ${total.orders}`)
            .join(" · ") || "no orders yet"}
        </p>
      </section>

      {/* (b) Needs you */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">Needs you</h2>
        <p className="mt-1 text-sm text-[#5f5f59]">
          {summary.needsYou.toPlace.count} to place with Petra · {summary.needsYou.awaitingTracking.count} waiting
          for tracking
        </p>
        {overdue ? (
          <p className="mt-3 border border-[#f0b75e] bg-[#fff4e5] p-3 text-sm text-[#7a4a00]" role="status">
            A paid order has waited over 24 hours. Ship within the time you stated, or offer the buyer the
            choice to cancel for a full refund (FTC Mail Order Rule).
          </p>
        ) : null}
        {liveWaiting.length === 0 && testWaiting.length === 0 ? (
          <p className="mt-3 border border-[#deded7] bg-[#fafaf8] p-4 text-sm">Nothing waiting.</p>
        ) : (
          <ul className="mt-3 divide-y divide-[#ededeb] border border-[#deded7] bg-white">
            {[...liveWaiting, ...testWaiting].map((order) => {
              const waitedMs = now - (order.paid_at ?? order.created_at);
              const late = order.livemode === 1 && order.status === "paid" && waitedMs > PAID_ORDER_WARN_MS;
              return (
                <li key={order.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
                  <div>
                    <Link href="/admin/orders" className="font-medium underline">
                      {orderNumber(order)}
                    </Link>{" "}
                    <span>{order.product_name}</span>
                    <span className="block text-xs text-[#5f5f59]">
                      {order.status === "paid"
                        ? "Place with Petra"
                        : `Placed${order.supplier_order_ref ? ` (${order.supplier_order_ref})` : ""}: add tracking`}{" "}
                      · SKU {order.source_sku} · {formatCents(order.amount_cents)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {order.livemode !== 1 ? (
                      <span className="border border-[#f0b75e] bg-[#fff4e5] px-2 py-0.5 text-[11px] font-medium uppercase tracking-[0.2em] text-[#7a4a00]">
                        Test: don&apos;t order
                      </span>
                    ) : null}
                    <span className={late ? "font-medium text-[#7a4a00]" : "text-[#5f5f59]"}>
                      Paid {formatWait(waitedMs)} ago
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* (c) Inventory */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">Inventory</h2>
        <p className="mt-1 text-sm text-[#5f5f59]">
          Approved, draft and listed items. Buyable means a shopper can check out now.
        </p>
        {inventory.length === 0 ? (
          <p className="mt-3 border border-[#deded7] bg-[#fafaf8] p-4 text-sm">No approved items yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto border border-[#deded7] bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#deded7] text-xs uppercase tracking-[0.12em] text-[#5f5f59]">
                <tr>
                  <th className="p-2">Item</th>
                  <th className="p-2">SKU</th>
                  <th className="p-2 text-right">Price</th>
                  <th className="p-2 text-right">MAP</th>
                  <th className="p-2 text-right">Stock</th>
                  <th className="p-2 text-right">Open orders</th>
                  <th className="p-2 text-right">Stock check</th>
                  <th className="p-2">Status</th>
                  <th className="p-2">Blockers</th>
                  <th className="p-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ededeb]">
                {inventory.map((row) => {
                  const age = row.stock_check_age_days;
                  const ageClass =
                    age > STOCK_CHECK_WARN_DAYS ? "font-medium text-[#b42318]" : "text-[#111111]";
                  const blockers = row.blockers.filter((b) => b !== "not_listed");
                  return (
                    <tr key={row.gs_id} className="align-top">
                      <td className="p-2">{row.title}</td>
                      <td className="p-2 text-xs text-[#5f5f59]">
                        {row.source_provider} {row.source_sku}
                      </td>
                      <td className="p-2 text-right">{formatCents(row.approved_selling_price_cents)}</td>
                      <td className="p-2 text-right">{formatCents(row.map_cents)}</td>
                      <td className="p-2 text-right">{row.qty_on_hand}</td>
                      <td className="p-2 text-right">{row.open_orders}</td>
                      <td className={`p-2 text-right ${ageClass}`} title={formatDate(row.availability_checked_at)}>
                        {age.toFixed(1)} d
                        {age > DROPSHIP_STOCK_MAX_AGE_DAYS ? <span className="block text-xs">blocked</span> : null}
                      </td>
                      <td className="p-2">
                        {row.state === "listed" ? "Listed" : row.state === "pushed_draft" ? "Draft" : "Approved"}
                        <span
                          className={`block text-xs ${row.sellable ? "text-[#067647]" : "text-[#5f5f59]"}`}
                        >
                          {row.sellable ? "Buyable" : "Not buyable"}
                        </span>
                      </td>
                      <td className="p-2 text-xs">
                        {blockers.length === 0
                          ? "—"
                          : blockers.map((b) => (
                              <span key={b} className="block">
                                {INVENTORY_BLOCKER_LABELS[b]}
                              </span>
                            ))}
                      </td>
                      <td className="p-2">
                        <AdminInventoryActions
                          gsId={row.gs_id}
                          title={row.title}
                          state={row.state}
                          canList={canListNow(row)}
                          openOrders={row.open_orders}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
