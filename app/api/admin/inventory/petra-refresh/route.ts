export const runtime = "edge";

import { getRuntimeEnv } from "@/db";
import { authorizeOperator, operatorApiFailure } from "@/lib/operator-auth";
import { parsePetraFeed } from "@/lib/inventory/petra";
import {
  FUTURE_STAMP_TOLERANCE_MS,
  STOCK_CHECK_MAX_AGE_DAYS,
  applyStockRefresh,
  decodePetraBytes,
  generatedStampToEpochMs,
  loadListedFromDb,
  planStockRefresh,
  stockFreshness,
  type RefreshDb,
} from "@/lib/inventory/petra-stock-refresh";

// Operator-only. Plans a stock-only refresh of the listed Petra items from an
// uploaded prodlist.csv, and applies it when the operator asks. The apply
// re-plans from the same file against the live records, so what is written
// is what the guards allow at that moment, never a stale plan from the page.

const MAX_FILE_BYTES = 20 * 1024 * 1024;

type Db = RefreshDb & Parameters<typeof loadListedFromDb>[0];

function getDb(): Db | null {
  return (getRuntimeEnv()?.DB as unknown as Db | undefined) ?? null;
}

export async function GET() {
  const authorization = await authorizeOperator();
  if (!authorization.authorized) return operatorApiFailure(authorization);
  const db = getDb();
  if (!db)
    return Response.json(
      { error: "Database is not configured." },
      { status: 503 },
    );
  const listed = await loadListedFromDb(db);
  return Response.json({ freshness: stockFreshness(listed, Date.now()) });
}

export async function POST(request: Request) {
  const authorization = await authorizeOperator();
  if (!authorization.authorized) return operatorApiFailure(authorization);
  const requestOrigin = request.headers.get("origin");
  if (!requestOrigin || requestOrigin !== new URL(request.url).origin) {
    return Response.json(
      { error: "Request not allowed." },
      { status: 403 },
    );
  }
  const db = getDb();
  if (!db)
    return Response.json(
      { error: "Database is not configured." },
      { status: 503 },
    );

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const action = String(form?.get("action") ?? "plan");
  if (!(file instanceof File)) {
    return Response.json(
      { error: "Choose Petra's prodlist.csv file." },
      { status: 400 },
    );
  }
  if (action !== "plan" && action !== "apply") {
    return Response.json({ error: "Unknown action." }, { status: 400 });
  }
  if (file.size <= 0 || file.size > MAX_FILE_BYTES) {
    return Response.json(
      { error: "The file must be between 1 byte and 20 MB." },
      { status: 413 },
    );
  }

  const feedRef =
    file.name.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 120) || "prodlist.csv";
  let feed;
  try {
    feed = parsePetraFeed(decodePetraBytes(await file.arrayBuffer()), feedRef);
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "This doesn't look like a Petra product list.",
      },
      { status: 422 },
    );
  }
  // The file's own Generated stamp is the stock check time. Without one there
  // is no way to know how fresh the stock is, so nothing is applied.
  const checkedAt = generatedStampToEpochMs(feed.generatedStamp);
  if (!checkedAt) {
    return Response.json(
      {
        error:
          "The file has no readable 'Generated' date, so its stock can't be dated.",
      },
      { status: 422 },
    );
  }

  const retrievedAt = Date.now();
  // A future stamp would keep checkout selling this snapshot past its time
  // and block correctly dated files from replacing it.
  if (checkedAt > retrievedAt + FUTURE_STAMP_TOLERANCE_MS) {
    return Response.json(
      {
        error:
          "The file's 'Generated' date is in the future, so its stock can't be trusted.",
      },
      { status: 422 },
    );
  }
  // Checkout refuses a stock check over the limit, so applying an older file
  // would report a refresh that sells nothing.
  if (retrievedAt - checkedAt > STOCK_CHECK_MAX_AGE_DAYS * 24 * 60 * 60 * 1000) {
    return Response.json(
      {
        error: `The file is more than ${STOCK_CHECK_MAX_AGE_DAYS} days old, so checkout would still refuse these items. Download a new one from Petra.`,
      },
      { status: 422 },
    );
  }
  const listed = await loadListedFromDb(db);
  const plan = planStockRefresh(feed.rows, listed, checkedAt, retrievedAt);
  const summary = {
    file: feedRef,
    generated: feed.generatedStamp,
    checkedAt,
    refresh: plan.updates.map((u) => ({
      sku: u.record.source_id,
      qtyBefore: u.record.qty_on_hand,
      qtyAfter: u.qty,
      notes: u.notes,
    })),
    held: plan.held.map((h) => ({ sku: h.record.source_id, reason: h.reason })),
  };

  if (action === "plan") return Response.json({ ok: true, plan: summary });

  const result = await applyStockRefresh(
    db,
    plan.updates,
    checkedAt,
    retrievedAt,
    plan.held.length,
  );
  console.log(
    `petra stock refresh by ${authorization.identity.email}: ${result.applied.length} applied, ` +
      `${result.skipped.length} skipped, ${plan.held.length} held, file ${feedRef} (${feed.generatedStamp})`,
  );
  const after = await loadListedFromDb(db);
  return Response.json({
    ok: true,
    plan: summary,
    applied: result.applied,
    skipped: result.skipped,
    freshness: stockFreshness(after, Date.now()),
  });
}
