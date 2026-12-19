import type { MailSender } from "../dropship-notifications.ts";
import { resolveMailRoute } from "../mail-routing.ts";
import {
  loadListedFromDb,
  stockFreshness,
  type StockFreshness,
} from "./petra-stock-refresh.ts";

/**
 * Daily check (worker scheduled handler): when the listed Petra items' stock
 * check is within two days of the checkout limit, or past it, email the
 * GearSwipe support inbox with the deadline and where to upload Petra's file.
 * Nothing is changed; this only warns.
 */

function formatTime(ms: number | null): string {
  if (!ms) return "unknown";
  return new Date(ms).toLocaleString("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

export function buildStockAlertEmail(
  freshness: StockFreshness,
  stockPageUrl: string,
): { subject: string; text: string; html: string } | null {
  if (freshness.level !== "soon" && freshness.level !== "expired") return null;
  const deadline = formatTime(freshness.expiresAt);
  const subject =
    freshness.level === "expired"
      ? `GearSwipe: checkout is refusing ${freshness.staleCount} of ${freshness.listedCount} Petra items`
      : `GearSwipe: Petra stock check runs out ${deadline}`;
  const lead =
    freshness.level === "expired"
      ? `Checkout is refusing ${freshness.staleCount} of the ${freshness.listedCount} listed Petra items because their stock check is over 7 days old. The oldest ran out ${deadline}.`
      : `Checkout starts refusing listed Petra items at ${deadline}, when the oldest of the ${freshness.listedCount} stock checks turns 7 days old.`;
  const text = [
    lead,
    "",
    `Upload Petra's latest product list (prodlist.csv) at ${stockPageUrl} and apply the stock update.`,
  ].join("\n");
  const html =
    `<p>${lead}</p>` +
    `<p>Upload Petra's latest product list (prodlist.csv) on the <a href="${stockPageUrl}">Petra stock page</a> and apply the stock update.</p>`;
  return { subject, text, html };
}

export async function runStockAlert(
  db: Parameters<typeof loadListedFromDb>[0],
  send: MailSender,
  opts: { siteOrigin: string; now?: number },
): Promise<{ level: StockFreshness["level"]; sent: boolean }> {
  const freshness = stockFreshness(
    await loadListedFromDb(db),
    opts.now ?? Date.now(),
  );
  const built = buildStockAlertEmail(
    freshness,
    `${opts.siteOrigin}/admin/stock`,
  );
  if (!built) return { level: freshness.level, sent: false };
  const route = resolveMailRoute("Gearswipe", "support");
  if (!route.to.length) return { level: freshness.level, sent: false };
  const result = await send({
    to: [...route.to],
    cc: [...route.cc],
    from: route.from,
    ...built,
  });
  return { level: freshness.level, sent: result.success };
}
