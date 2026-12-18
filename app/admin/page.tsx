'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { AdminOverview } from '@/lib/admin-overview';

interface ContentStats {
  fieldTests: number;
  products: number;
  comparisons: number;
  subscribers: number;
  confirmedSubscribers: number;
}

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function formatCents(cents: number): string {
  return money.format(cents / 100);
}

function formatWait(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return `${Math.max(1, Math.floor(ms / 60_000))} min`;
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

async function fetchJson(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} -> ${response.status}`);
  return response.json();
}

export default function AdminDashboard() {
  const [content, setContent] = useState<ContentStats | null>(null);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [overviewFailed, setOverviewFailed] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      // The store overview and the content counts fail independently: one
      // being down must not blank the whole dashboard.
      const [overviewResult, contentResult] = await Promise.allSettled([
        fetchJson('/api/admin/overview'),
        Promise.all([
          fetchJson('/api/admin/field-tests'),
          fetchJson('/api/admin/products'),
          fetchJson('/api/admin/comparisons'),
          // The subscribers endpoint defaults to a 50-row page; ask for the
          // full list (its max) so the count is the real count.
          fetchJson('/api/admin/subscribers?limit=500'),
        ]),
      ]);

      if (overviewResult.status === 'fulfilled') {
        setOverview(overviewResult.value as AdminOverview);
      } else {
        console.error('Failed to load store overview:', overviewResult.reason);
        setOverviewFailed(true);
      }

      if (contentResult.status === 'fulfilled') {
        const [fieldTests, products, comparisons, subscribers] = contentResult.value;
        const subs = Array.isArray(subscribers) ? subscribers : [];
        setContent({
          fieldTests: Array.isArray(fieldTests) ? fieldTests.length : 0,
          products: Array.isArray(products) ? products.length : 0,
          comparisons: Array.isArray(comparisons) ? comparisons.length : 0,
          subscribers: subs.length,
          confirmedSubscribers: subs.filter(
            (s: { confirmed?: boolean }) => s.confirmed,
          ).length,
        });
      } else {
        console.error('Failed to load content stats:', contentResult.reason);
      }

      setLoading(false);
    }

    load();
  }, []);

  const today = new Date().toLocaleDateString('en-US', {
    timeZone: 'America/New_York',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

  return (
    <main className="mx-auto max-w-6xl p-6 text-[#111111]">
      <h1 className="text-3xl font-semibold">Admin dashboard</h1>
      <p className="mt-1 text-base text-[#5f5f59]">{today}</p>
      {overview ? (
        <p className="mt-3 text-lg font-semibold">
          {overview.needsYou.total} order{overview.needsYou.total === 1 ? '' : 's'} need
          {overview.needsYou.total === 1 ? 's' : ''} you · {formatCents(overview.sales.today.amountCents)}{' '}
          sold today · {overview.inventory.sellableNow} of {overview.inventory.listed} listed
          items sellable now
        </p>
      ) : null}

      <nav className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-base">
        <Link href="/admin/store" className="underline">Store</Link>
        <Link href="/admin/orders" className="underline">Orders</Link>
        <Link href="/admin/products" className="underline">Products</Link>
        <Link href="/admin/articles" className="underline">Articles</Link>
        <Link href="/admin/research" className="underline">Research</Link>
        <Link href="/admin/production" className="underline">Production</Link>
        <Link href="/admin/launch-preview" className="underline">Launch preview</Link>
      </nav>

      {loading ? (
        <p className="mt-8 text-base">Loading dashboard…</p>
      ) : (
        <div className="mt-8 grid gap-4 lg:grid-cols-2">
          {/* Store overview: sales, the orders waiting on the owner, and the
              state of the shop. Source: /api/admin/overview, which runs the
              same D1 reads as /admin/store. */}
          {overview ? (
            <>
              <section className="border border-[#deded7] bg-white p-5">
                <h2 className="text-xl font-semibold">Needs you</h2>
                {overview.needsYou.total === 0 ? (
                  <p className="mt-3 text-base text-[#5f5f59]">Nothing is waiting on you.</p>
                ) : (
                  <>
                    <div className="mt-3 grid grid-cols-2 gap-3">
                      <div>
                        <p className="text-sm font-semibold uppercase tracking-[0.14em] text-[#5f5f59]">
                          To place with supplier
                        </p>
                        <p className="mt-1 text-3xl font-semibold">{overview.needsYou.toPlace.count}</p>
                      </div>
                      <div>
                        <p className="text-sm font-semibold uppercase tracking-[0.14em] text-[#5f5f59]">
                          Awaiting tracking
                        </p>
                        <p className="mt-1 text-3xl font-semibold">
                          {overview.needsYou.awaitingTracking.count}
                        </p>
                      </div>
                    </div>
                    <ul className="mt-4 divide-y divide-[#deded7]">
                      {overview.waitingOrders.map((order) => {
                        const overdue = order.overdue;
                        return (
                          <li key={order.id} className="py-3">
                            <div className="flex items-baseline justify-between gap-4">
                              <span className="text-base font-semibold">{order.productName}</span>
                              <span className="text-base">{formatCents(order.amountCents)}</span>
                            </div>
                            <p className="mt-0.5 text-sm text-[#5f5f59]">
                              {order.status === 'paid'
                                ? 'Paid — place it with the supplier'
                                : 'Placed — add tracking when it ships'}{' '}
                              · waiting {formatWait(order.waitMs)}
                              {overdue ? (
                                <span className="font-bold text-[#cc0001]"> · overdue</span>
                              ) : null}
                            </p>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
                <Link href="/admin/orders" className="mt-4 inline-block text-base font-semibold underline">
                  All orders →
                </Link>
              </section>

              <section className="border border-[#deded7] bg-white p-5">
                <h2 className="text-xl font-semibold">Sales</h2>
                <div className="mt-3 grid grid-cols-3 gap-3">
                  {(
                    [
                      ['Today', overview.sales.today],
                      ['Last 7 days', overview.sales.last7Days],
                      ['All time', overview.sales.allTime],
                    ] as const
                  ).map(([label, total]) => (
                    <div key={label}>
                      <p className="text-sm font-semibold uppercase tracking-[0.14em] text-[#5f5f59]">
                        {label}
                      </p>
                      <p className="mt-1 text-2xl font-semibold">{formatCents(total.amountCents)}</p>
                      <p className="text-sm text-[#5f5f59]">
                        {total.orders} order{total.orders === 1 ? '' : 's'}
                      </p>
                    </div>
                  ))}
                </div>
                {overview.sales.test ? (
                  <p className="mt-4 text-sm text-[#5f5f59]">
                    Test mode: {formatCents(overview.sales.test.amountCents)} across{' '}
                    {overview.sales.test.orders} orders — not counted above.
                  </p>
                ) : null}
                <Link href="/admin/store" className="mt-4 inline-block text-base font-semibold underline">
                  Store dashboard →
                </Link>
              </section>

              <section className="border border-[#deded7] bg-white p-5">
                <h2 className="text-xl font-semibold">Shop &amp; stock</h2>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <div>
                    <p className="text-sm font-semibold uppercase tracking-[0.14em] text-[#5f5f59]">
                      Listed
                    </p>
                    <p className="mt-1 text-3xl font-semibold">{overview.inventory.listed}</p>
                  </div>
                  <div>
                    <p className="text-sm font-semibold uppercase tracking-[0.14em] text-[#5f5f59]">
                      Sellable now
                    </p>
                    <p className="mt-1 text-3xl font-semibold">{overview.inventory.sellableNow}</p>
                  </div>
                  <div>
                    <p className="text-sm font-semibold uppercase tracking-[0.14em] text-[#5f5f59]">
                      Out of stock
                    </p>
                    <p className="mt-1 text-3xl font-semibold">{overview.inventory.outOfStock}</p>
                  </div>
                  <div>
                    <p className="text-sm font-semibold uppercase tracking-[0.14em] text-[#5f5f59]">
                      Listed, stock check old
                    </p>
                    <p className="mt-1 text-3xl font-semibold">
                      {overview.inventory.listedWithStaleCheck}
                    </p>
                  </div>
                </div>
                {overview.inventory.blocked.length > 0 ? (
                  <>
                    <h3 className="mt-5 text-base font-semibold">Can&apos;t be bought</h3>
                    <ul className="mt-2 divide-y divide-[#deded7]">
                      {overview.inventory.blocked.map((item) => (
                        <li key={item.gsId} className="py-3">
                          <p className="text-base font-semibold">{item.title}</p>
                          <p className="mt-0.5 text-sm text-[#5f5f59]">
                            {item.reasons.join(' · ')}
                          </p>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                <Link href="/admin/products" className="mt-4 inline-block text-base font-semibold underline">
                  Review queue →
                </Link>
              </section>
            </>
          ) : overviewFailed ? (
            <section className="border border-[#deded7] bg-white p-5">
              <h2 className="text-xl font-semibold">Store overview</h2>
              <p className="mt-3 text-base text-[#5f5f59]">
                Store data couldn&apos;t be loaded. The store dashboard itself is at{' '}
                <Link href="/admin/store" className="underline">/admin/store</Link>.
              </p>
            </section>
          ) : null}

          {/* Content & audience counts: the endpoints this page already used. */}
          <section className="border border-[#deded7] bg-white p-5">
            <h2 className="text-xl font-semibold">Content &amp; audience</h2>
            {content ? (
              <ul className="mt-3 divide-y divide-[#deded7]">
                {(
                  [
                    ['Field tests', content.fieldTests],
                    ['Products', content.products],
                    ['Comparisons', content.comparisons],
                    ['Subscribers', content.subscribers],
                    ['Confirmed subscribers', content.confirmedSubscribers],
                  ] as const
                ).map(([label, value]) => (
                  <li key={label} className="flex items-baseline justify-between py-3">
                    <span className="text-base">{label}</span>
                    <span className="text-xl font-semibold">{value}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-base text-[#5f5f59]">Content counts couldn&apos;t be loaded.</p>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
