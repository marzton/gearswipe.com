import Link from "next/link";

import { getRuntimeEnv } from "@/db";
import { AdminDropshipOrderActions } from "@/components/admin-dropship-order-actions";
import type { D1Like } from "@/lib/license-pool";
import {
  DROPSHIP_ORDER_STATUSES,
  isDropshipOrderStatus,
  listDropshipOrders,
  type DropshipOrderAdminRow,
} from "@/lib/dropship-orders-admin";
import { normalizeCarrier, orderNumber, trackingUrlFor } from "@/lib/dropship-notifications";

// Operator-only surface (the /admin layout enforces requireAdminAuth).
export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

const STATUS_STYLES: Record<string, string> = {
  pending: "border-[#deded7] text-[#5f5f59]",
  paid: "border-[#111111] bg-[#111111] text-white",
  ordered_with_supplier: "border-[#111111] text-[#111111]",
  shipped: "border-[#deded7] bg-[#fafaf8] text-[#111111]",
  expired: "border-[#deded7] text-[#5f5f59]",
  refunded: "border-[#deded7] text-[#5f5f59] line-through",
  cancelled: "border-[#deded7] text-[#5f5f59] line-through",
};

const CARRIER_LABELS: Record<string, string> = {
  ups: "UPS",
  usps: "USPS",
  fedex: "FedEx",
  dhl: "DHL",
  other: "Other",
};

type ShipTo = {
  name?: string | null;
  phone?: string | null;
  address?: {
    line1?: string | null;
    line2?: string | null;
    city?: string | null;
    state?: string | null;
    postal_code?: string | null;
    country?: string | null;
  } | null;
};

function shipToLines(order: DropshipOrderAdminRow): string[] {
  if (!order.shipping_json) return [];
  try {
    const parsed = JSON.parse(order.shipping_json) as ShipTo;
    const a = parsed.address ?? {};
    return [
      parsed.name ?? "",
      a.line1 ?? "",
      a.line2 ?? "",
      [a.city, a.state, a.postal_code].filter(Boolean).join(" "),
      a.country ?? "",
      parsed.phone ? `Phone: ${parsed.phone}` : "",
    ].filter((line) => line.trim() !== "");
  } catch {
    return ["(shipping address unreadable; see the Stripe session)"];
  }
}

function formatDate(ms: number | null | undefined): string {
  if (!ms) return "";
  return new Date(ms).toLocaleString("en-US", {
    timeZone: "America/New_York",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatAmount(cents: number, currency: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(
    cents / 100,
  );
}

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status: statusParam } = await searchParams;
  const status = isDropshipOrderStatus(statusParam) ? statusParam : undefined;
  const db = (getRuntimeEnv()?.DB as unknown as D1Like | undefined) ?? null;
  const orders = db ? await listDropshipOrders(db, { status, limit: 200 }) : [];

  return (
    <main className="mx-auto max-w-6xl p-6 text-[#111111]">
      <Link href="/admin" className="text-sm underline">
        Back to admin
      </Link>
      <h1 className="mt-4 text-3xl font-semibold">Dropship orders</h1>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-[#5f5f59]">
        Paid orders wait here to be placed with Petra (blind dropship). Record the Petra
        reference, then the carrier and tracking once it ships; the buyer is emailed on ship and
        on cancel. Orders marked TEST were paid with a Stripe test card: don&apos;t order those
        from Petra.
      </p>

      <nav className="mt-4 flex flex-wrap gap-2 text-xs uppercase tracking-[0.18em]">
        <Link
          href="/admin/orders"
          className={`border px-2 py-1 ${!status ? "border-[#111111]" : "border-[#deded7] text-[#5f5f59]"}`}
        >
          All
        </Link>
        {DROPSHIP_ORDER_STATUSES.map((s) => (
          <Link
            key={s}
            href={`/admin/orders?status=${s}`}
            className={`border px-2 py-1 ${status === s ? "border-[#111111]" : "border-[#deded7] text-[#5f5f59]"}`}
          >
            {s.replace(/_/g, " ")}
          </Link>
        ))}
      </nav>

      {!db ? (
        <p className="mt-6 border border-[#deded7] bg-[#fafaf8] p-4 text-sm">
          The database isn&apos;t available, so orders can&apos;t be shown.
        </p>
      ) : orders.length === 0 ? (
        <p className="mt-6 border border-[#deded7] bg-[#fafaf8] p-4 text-sm">No orders{status ? ` with status ${status.replace(/_/g, " ")}` : ""}.</p>
      ) : (
        <ul className="mt-6 space-y-4">
          {orders.map((order) => {
            const carrier = order.tracking_carrier ? normalizeCarrier(order.tracking_carrier) : null;
            const trackingUrl =
              carrier && order.tracking_ref ? trackingUrlFor(carrier, order.tracking_ref) : null;
            const shipTo = shipToLines(order);
            const label = orderNumber(order);
            return (
              <li key={order.id} className="border border-[#deded7] bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-lg font-semibold">{label}</span>
                    <span
                      className={`border px-2 py-0.5 text-[11px] font-medium uppercase tracking-[0.2em] ${STATUS_STYLES[order.status] ?? "border-[#deded7]"}`}
                    >
                      {order.status.replace(/_/g, " ")}
                    </span>
                    {order.livemode !== 1 ? (
                      <span className="border border-[#f0b75e] bg-[#fff4e5] px-2 py-0.5 text-[11px] font-medium uppercase tracking-[0.2em] text-[#7a4a00]">
                        Test
                      </span>
                    ) : null}
                  </div>
                  <span className="text-sm text-[#5f5f59]">{formatDate(order.created_at)}</span>
                </div>

                <div className="mt-3 grid gap-4 text-sm md:grid-cols-3">
                  <dl className="space-y-1">
                    <div>
                      <dt className="text-xs text-[#5f5f59]">Item</dt>
                      <dd>
                        {order.product_name} × {order.quantity}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-[#5f5f59]">Amount</dt>
                      <dd>{formatAmount(order.amount_cents, order.currency)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-[#5f5f59]">Supplier SKU</dt>
                      <dd>
                        {order.source_provider} {order.source_sku}
                      </dd>
                    </div>
                  </dl>

                  <dl className="space-y-1">
                    <div>
                      <dt className="text-xs text-[#5f5f59]">Buyer</dt>
                      <dd>
                        {order.buyer_name ?? "(no name)"}
                        {order.buyer_email ? (
                          <span className="block text-[#5f5f59]">{order.buyer_email}</span>
                        ) : null}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-[#5f5f59]">Ship to</dt>
                      <dd>
                        {shipTo.length ? (
                          shipTo.map((line, index) => (
                            <span key={index} className="block">
                              {line}
                            </span>
                          ))
                        ) : (
                          <span className="text-[#5f5f59]">(none recorded)</span>
                        )}
                      </dd>
                    </div>
                  </dl>

                  <dl className="space-y-1">
                    <div>
                      <dt className="text-xs text-[#5f5f59]">Petra reference</dt>
                      <dd>{order.supplier_order_ref ?? <span className="text-[#5f5f59]">—</span>}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-[#5f5f59]">Tracking</dt>
                      <dd>
                        {order.tracking_ref ? (
                          <>
                            {carrier ? `${CARRIER_LABELS[carrier] ?? carrier} ` : ""}
                            {trackingUrl ? (
                              <a href={trackingUrl} target="_blank" rel="noopener noreferrer" className="underline">
                                {order.tracking_ref}
                              </a>
                            ) : (
                              order.tracking_ref
                            )}
                          </>
                        ) : (
                          <span className="text-[#5f5f59]">—</span>
                        )}
                      </dd>
                    </div>
                    {order.paid_at || order.ordered_at || order.shipped_at || order.cancelled_at ? (
                      <div>
                        <dt className="text-xs text-[#5f5f59]">Timeline</dt>
                        <dd className="text-xs text-[#5f5f59]">
                          {order.paid_at ? <span className="block">Paid {formatDate(order.paid_at)}</span> : null}
                          {order.ordered_at ? <span className="block">Placed {formatDate(order.ordered_at)}</span> : null}
                          {order.shipped_at ? <span className="block">Shipped {formatDate(order.shipped_at)}</span> : null}
                          {order.cancelled_at ? <span className="block">Cancelled {formatDate(order.cancelled_at)}</span> : null}
                        </dd>
                      </div>
                    ) : null}
                    {order.stripe_refund_id ? (
                      <div>
                        <dt className="text-xs text-[#5f5f59]">Stripe refund</dt>
                        <dd className="text-xs">{order.stripe_refund_id}</dd>
                      </div>
                    ) : null}
                  </dl>
                </div>

                {order.operator_note ? (
                  <p className="mt-3 whitespace-pre-line border-t border-[#ededeb] pt-2 text-xs text-[#5f5f59]">
                    {order.operator_note}
                  </p>
                ) : null}

                <AdminDropshipOrderActions
                  orderId={order.id}
                  orderLabel={label}
                  status={order.status}
                  currentCarrier={carrier}
                  currentTracking={order.tracking_ref}
                />
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
