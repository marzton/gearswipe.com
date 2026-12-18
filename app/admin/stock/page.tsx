import { getRuntimeEnv } from "@/db";
import { AdminPetraRefresh } from "@/components/admin-petra-refresh";
import {
  loadListedFromDb,
  stockFreshness,
  STOCK_CHECK_MAX_AGE_DAYS,
} from "@/lib/inventory/petra-stock-refresh";

// Operator-only surface (the /admin layout enforces requireAdminAuth).
// Checkout refuses a listed dropship item once its supplier stock check is
// older than STOCK_CHECK_MAX_AGE_DAYS. This page shows how long the listed
// Petra items have left, and refreshes their stock from Petra's prodlist.csv.
export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

function formatTime(ms: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

const LEVEL_TEXT: Record<string, string> = {
  ok: "Checkout is selling these items.",
  soon: "The stock check runs out soon. Upload Petra's latest file.",
  expired:
    "Checkout is refusing these items until the stock check is refreshed.",
  none: "No Petra items are listed.",
};

export default async function AdminStockPage() {
  const db = getRuntimeEnv()?.DB as unknown as
    | Parameters<typeof loadListedFromDb>[0]
    | undefined;
  const freshness = db
    ? stockFreshness(await loadListedFromDb(db), Date.now())
    : null;

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">Petra stock</h1>
        <p className="text-sm text-[#55554f]">
          Checkout sells a listed Petra item only while its stock check is under{" "}
          {STOCK_CHECK_MAX_AGE_DAYS} days old. Upload Petra&apos;s product list
          here to refresh stock. Prices, titles and listings never change here;
          an item whose new cost or MAP no longer fits its price is held for you
          to re-price.
        </p>
      </header>

      <section className="space-y-1 border border-[#deded7] bg-white p-4 text-sm">
        {freshness ? (
          <>
            <p className="font-medium">{LEVEL_TEXT[freshness.level]}</p>
            <p>Listed Petra items: {freshness.listedCount}</p>
            <p>Refused by checkout now: {freshness.staleCount}</p>
            <p>Oldest stock check: {formatTime(freshness.oldestCheckedAt)}</p>
            <p>
              Oldest item&apos;s check runs out: {formatTime(freshness.expiresAt)}
            </p>
          </>
        ) : (
          <p>The database isn&apos;t available in this runtime.</p>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">
          Refresh from Petra&apos;s file
        </h2>
        <AdminPetraRefresh />
      </section>
    </div>
  );
}
