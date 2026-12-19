'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Header } from '@/components/Header';
import { pilotOrigin } from '@/lib/ad-pilot/rules';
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
  const [showAdPilot, setShowAdPilot] = useState(false);

  useEffect(() => {
    setShowAdPilot(window.location.origin === pilotOrigin);
    async function loadStats() {
      try {
        const [fieldTests, products, comparisons, subscribers] = await Promise.all([
          fetch('/api/admin/field-tests').then((r) => r.json()),
          fetch('/api/admin/products').then((r) => r.json()),
          fetch('/api/admin/comparisons').then((r) => r.json()),
          fetch('/api/admin/subscribers').then((r) => r.json()),
        ]);

        const confirmedSubs = Array.isArray(subscribers)
          ? subscribers.filter((s: { confirmed?: boolean }) => s.confirmed).length
          : 0;

        setContent({
          fieldTests: Array.isArray(fieldTests) ? fieldTests.length : 0,
          products: Array.isArray(products) ? products.length : 0,
          comparisons: Array.isArray(comparisons) ? comparisons.length : 0,
          subscribers: Array.isArray(subscribers) ? subscribers.length : 0,
          confirmedSubscribers: confirmedSubs,
        });
      } catch (err) {
        console.error('Failed to load content stats:', err);
      } finally {
        setLoading(false);
      }
    }

    loadStats();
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

              <section className="gs-admin-card">
                <h2>MANAGEMENT</h2>
                <nav className="gs-admin-nav">
                  {showAdPilot && (
                    <Link href="/ad-pilot" className="gs-admin-link">Ad Studio pilot →</Link>
                  )}
                  <Link href="/admin/store" className="gs-admin-link">
                    Store →
                  </Link>
                  <Link href="/admin/orders" className="gs-admin-link">
                    Orders →
                  </Link>
                  <Link href="/admin/stripe" className="gs-admin-link">
                    Stripe →
                  </Link>
                  <Link href="/admin/field-tests" className="gs-admin-link">
                    Field Tests →
                  </Link>
                  <Link href="/admin/products" className="gs-admin-link">
                    Products →
                  </Link>
                  <Link href="/admin/comparisons" className="gs-admin-link">
                    Comparisons →
                  </Link>
                  <Link href="/admin/subscribers" className="gs-admin-link">
                    Subscribers →
                  </Link>
                  <Link href="/admin/campaigns" className="gs-admin-link">
                    Email Campaigns →
                  </Link>
                  <Link href="/admin/research" className="gs-admin-link">
                    Research Workspace →
                  </Link>
                  <Link href="/admin/production" className="gs-admin-link">
                    Production Desk →
                  </Link>
                  <Link href="/admin/articles" className="gs-admin-link">
                    Editorial CMS →
                  </Link>
                  <Link href="/admin/articles" className="gs-admin-link">
                    Editorial CMS →
                  </Link>
                </nav>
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
