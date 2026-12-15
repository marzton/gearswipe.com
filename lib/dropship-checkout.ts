import type Stripe from "stripe";

import type { D1Like } from "./license-pool.ts";
import type { StripeClientLike } from "./stripe-checkout.ts";

/**
 * Stripe Checkout for listed dropship inventory (migrations 0011-0013).
 *
 * The buyer pays GearSwipe through Stripe's hosted Checkout; nothing is
 * ordered from the supplier automatically. A paid order lands in
 * `gearswipe_dropship_orders` as `paid` and an operator places it with
 * the supplier (Petra blind dropship), then records the supplier
 * reference and tracking.
 *
 * Safety gates, all enforced server side:
 * - OFF unless DROPSHIP_CHECKOUT_ENABLED is "1". With it off, listed items
 *   keep rendering as "Not yet available" and the API answers 503.
 * - The Stripe client is the shared one from stripe-checkout.ts, which
 *   rejects live keys: this lane is test mode only until Robert's
 *   go-live decision.
 * - Only a record that passes every /shop listing gate (listed, dropship
 *   confirmed, approved price at or above MAP, stock on hand) and has no
 *   external purchase link can be bought here.
 * - The supplier stock check must be fresh (DROPSHIP_STOCK_MAX_AGE_DAYS).
 * - Open orders (paid, or pending inside the session window) never exceed
 *   the supplier's stock on hand; the order row is reserved with one
 *   conditional insert before any Stripe session exists.
 * - Price comes from the database, never from the request.
 */

export const DROPSHIP_SESSION_TTL_MINUTES = 30;
export const DROPSHIP_RESERVATION_TTL_MINUTES = 35;
export const DROPSHIP_STOCK_MAX_AGE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const GS_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export class DropshipCheckoutError extends Error {
  readonly code:
    | "checkout_disabled"
    | "unknown_product"
    | "product_not_eligible"
    | "stock_check_stale"
    | "sold_out";

  constructor(code: DropshipCheckoutError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

function readEnv(name: string): string | undefined {
  const runtimeEnv = (
    globalThis as typeof globalThis & { __GEARSWIPE_ENV__?: Record<string, unknown> }
  ).__GEARSWIPE_ENV__;
  const value = runtimeEnv?.[name] ?? process.env[name];
  return typeof value === "string" ? value.trim() : undefined;
}

/** The single switch for this lane. Anything but "1" keeps it off. */
export function isDropshipCheckoutEnabled(): boolean {
  return readEnv("DROPSHIP_CHECKOUT_ENABLED") === "1";
}

export type DropshipProductRow = {
  gs_id: string;
  gs_title: string | null;
  source_title: string;
  gs_description: string | null;
  source_provider: string;
  source_id: string;
  approved_selling_price_cents: number;
  qty_on_hand: number;
  availability_checked_at: number;
};

/** The /shop listing gates for one record, plus "no external link". */
export const DROPSHIP_PRODUCT_SQL = `SELECT gs_id, gs_title, source_title, gs_description,
       source_provider, source_id, approved_selling_price_cents,
       qty_on_hand, availability_checked_at
  FROM inventory_records
 WHERE gs_id = ?
   AND state = 'listed'
   AND dropship_eligible = 'confirmed'
   AND approved_selling_price_cents IS NOT NULL
   AND approved_selling_price_cents > 0
   AND qty_on_hand > 0
   AND (map_cents IS NULL OR approved_selling_price_cents >= map_cents)
   AND (external_purchase_url IS NULL OR trim(external_purchase_url) = '')`;

export type DropshipOrderStatus =
  | "pending"
  | "paid"
  | "ordered_with_supplier"
  | "shipped"
  | "expired"
  | "refunded"
  | "cancelled";

export type DropshipOrderRow = {
  id: string;
  gs_id: string;
  source_provider: string;
  source_sku: string;
  product_name: string;
  quantity: number;
  amount_cents: number;
  currency: string;
  stripe_session_id: string | null;
  stripe_payment_intent: string | null;
  status: DropshipOrderStatus;
  buyer_email: string | null;
  buyer_name: string | null;
  shipping_json: string | null;
  created_at: number;
  updated_at: number;
  paid_at: number | null;
};

function productName(row: DropshipProductRow): string {
  return (row.gs_title ?? "").trim() || row.source_title;
}

function newOrderId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `dso_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export async function findDropshipProduct(
  db: D1Like,
  gsId: string,
): Promise<DropshipProductRow | null> {
  if (!GS_ID_PATTERN.test(gsId)) return null;
  return db.prepare(DROPSHIP_PRODUCT_SQL).bind(gsId).first<DropshipProductRow>();
}

/**
 * Insert a pending order only while sold or held units for this record
 * stay below the supplier's stock on hand. Shipped orders still count:
 * qty_on_hand is a feed snapshot and isn't decremented when a unit ships. One statement, so two buyers can't
 * both take the last unit. Returns null when nothing is left to sell.
 */
export async function reserveDropshipOrder(
  db: D1Like,
  input: { product: DropshipProductRow; now: number },
): Promise<DropshipOrderRow | null> {
  const { product, now } = input;
  const id = newOrderId();
  const pendingCutoff = now - DROPSHIP_RESERVATION_TTL_MINUTES * 60 * 1000;
  const result = await db
    .prepare(
      `INSERT INTO gearswipe_dropship_orders
         (id, gs_id, source_provider, source_sku, product_name, quantity,
          amount_cents, currency, status, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, 1, ?, 'usd', 'pending', ?, ?
        WHERE (SELECT COUNT(*) FROM gearswipe_dropship_orders
                WHERE gs_id = ?
                  AND (status IN ('paid', 'ordered_with_supplier', 'shipped')
                       OR (status = 'pending' AND created_at > ?))) < ?`,
    )
    .bind(
      id,
      product.gs_id,
      product.source_provider,
      product.source_id,
      productName(product),
      product.approved_selling_price_cents,
      now,
      now,
      product.gs_id,
      pendingCutoff,
      product.qty_on_hand,
    )
    .run();
  if ((result.meta?.changes ?? 0) === 0) return null;
  return getDropshipOrderById(db, id);
}

export async function getDropshipOrderById(
  db: D1Like,
  id: string,
): Promise<DropshipOrderRow | null> {
  return db
    .prepare("SELECT * FROM gearswipe_dropship_orders WHERE id = ?")
    .bind(id)
    .first<DropshipOrderRow>();
}

export async function getDropshipOrderBySessionId(
  db: D1Like,
  sessionId: string,
): Promise<DropshipOrderRow | null> {
  return db
    .prepare("SELECT * FROM gearswipe_dropship_orders WHERE stripe_session_id = ?")
    .bind(sessionId)
    .first<DropshipOrderRow>();
}

async function markPendingExpired(db: D1Like, id: string, now: number): Promise<number> {
  const result = await db
    .prepare(
      "UPDATE gearswipe_dropship_orders SET status = 'expired', updated_at = ? WHERE id = ? AND status = 'pending'",
    )
    .bind(now, id)
    .run();
  return result.meta?.changes ?? 0;
}

export function buildDropshipSessionParams(input: {
  product: DropshipProductRow;
  orderId: string;
  origin: string;
  sessionExpiresAt: number;
}): Stripe.Checkout.SessionCreateParams {
  const { product, orderId, origin } = input;
  const description = (product.gs_description ?? "").trim();
  return {
    mode: "payment",
    expires_at: input.sessionExpiresAt,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: product.approved_selling_price_cents,
          product_data: {
            name: productName(product),
            ...(description ? { description: description.slice(0, 500) } : {}),
          },
        },
      },
    ],
    // The supplier ships straight to the buyer, so Checkout collects the
    // address. US only: the supplier's blind dropship covers the US.
    shipping_address_collection: { allowed_countries: ["US"] },
    phone_number_collection: { enabled: true },
    metadata: {
      gearswipe_dropship_order_id: orderId,
      gearswipe_gs_id: product.gs_id,
    },
    payment_intent_data: {
      metadata: {
        gearswipe_dropship_order_id: orderId,
        gearswipe_gs_id: product.gs_id,
      },
    },
    success_url: `${origin}/shop/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/shop/${encodeURIComponent(product.gs_id)}`,
  };
}

async function expireStripeSessionQuietly(stripe: StripeClientLike, sessionId: string) {
  try {
    await stripe.checkout.sessions.expire?.(sessionId);
  } catch (error) {
    console.error("Failed to expire orphaned dropship Stripe session:", sessionId, error);
  }
}

export type DropshipCheckoutResult = {
  order: DropshipOrderRow;
  sessionId: string;
  url: string;
};

export async function createDropshipCheckoutSession(input: {
  db: D1Like;
  stripe: StripeClientLike;
  gsId: string;
  origin: string;
  now?: number;
}): Promise<DropshipCheckoutResult> {
  const now = input.now ?? Date.now();
  const product = await findDropshipProduct(input.db, input.gsId);
  if (!product) {
    throw new DropshipCheckoutError(
      "unknown_product",
      "This item isn't available to buy right now.",
    );
  }
  if (now - product.availability_checked_at > DROPSHIP_STOCK_MAX_AGE_DAYS * DAY_MS) {
    throw new DropshipCheckoutError(
      "stock_check_stale",
      "We're confirming stock for this item. Please check back soon.",
    );
  }

  const order = await reserveDropshipOrder(input.db, { product, now });
  if (!order) {
    throw new DropshipCheckoutError("sold_out", `${productName(product)} is sold out.`);
  }

  let session: { id: string; url: string | null };
  try {
    session = await input.stripe.checkout.sessions.create(
      buildDropshipSessionParams({
        product,
        orderId: order.id,
        origin: input.origin,
        sessionExpiresAt: Math.ceil(now / 1000) + DROPSHIP_SESSION_TTL_MINUTES * 60 + 60,
      }),
    );
  } catch (error) {
    await markPendingExpired(input.db, order.id, now);
    throw error;
  }
  if (!session.url) {
    await expireStripeSessionQuietly(input.stripe, session.id);
    await markPendingExpired(input.db, order.id, now);
    throw new Error("Stripe did not return a Checkout URL.");
  }

  const bound = await input.db
    .prepare(
      "UPDATE gearswipe_dropship_orders SET stripe_session_id = ?, updated_at = ? WHERE id = ? AND stripe_session_id IS NULL",
    )
    .bind(session.id, now, order.id)
    .run();
  if ((bound.meta?.changes ?? 0) === 0) {
    await expireStripeSessionQuietly(input.stripe, session.id);
    await markPendingExpired(input.db, order.id, now);
    throw new Error(`Failed to bind Stripe session ${session.id} to dropship order ${order.id}.`);
  }

  return {
    order: { ...order, stripe_session_id: session.id },
    sessionId: session.id,
    url: session.url,
  };
}

type Address = {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  country?: string | null;
};

export type DropshipWebhookSession = {
  id: string;
  payment_status?: string | null;
  payment_intent?: string | { id: string } | null;
  metadata?: { gearswipe_dropship_order_id?: string | null } | null;
  customer_details?: {
    email?: string | null;
    name?: string | null;
    phone?: string | null;
    address?: Address | null;
  } | null;
  customer_email?: string | null;
  collected_information?: {
    shipping_details?: { name?: string | null; address?: Address | null } | null;
  } | null;
  shipping_details?: { name?: string | null; address?: Address | null } | null;
};

export function isDropshipSession(session: DropshipWebhookSession): boolean {
  return Boolean(session.metadata?.gearswipe_dropship_order_id);
}

async function resolveDropshipOrder(
  db: D1Like,
  session: DropshipWebhookSession,
): Promise<DropshipOrderRow | null> {
  const bound = await getDropshipOrderBySessionId(db, session.id);
  if (bound) return bound;
  const orderId = session.metadata?.gearswipe_dropship_order_id;
  if (!orderId) return null;
  const candidate = await getDropshipOrderById(db, orderId);
  if (!candidate) return null;
  if (candidate.stripe_session_id === session.id) return candidate;
  if (candidate.stripe_session_id) return null;
  const result = await db
    .prepare(
      "UPDATE gearswipe_dropship_orders SET stripe_session_id = ? WHERE id = ? AND stripe_session_id IS NULL",
    )
    .bind(session.id, candidate.id)
    .run();
  if ((result.meta?.changes ?? 0) === 0) return null;
  return { ...candidate, stripe_session_id: session.id };
}

export type DropshipWebhookResult =
  | { status: "paid"; order: DropshipOrderRow; firstTime: boolean }
  | { status: "awaiting_payment"; order: DropshipOrderRow }
  | { status: "expired"; order: DropshipOrderRow }
  | { status: "order_not_found" };

/**
 * Record a paid dropship session. Idempotent: a repeated webhook for an
 * order that's already past pending changes nothing and reports
 * firstTime false, so the operator notice goes out once. A paid session
 * is recorded even if a late expiry already marked the order expired,
 * because the money arrived and the buyer must be served or refunded.
 */
export async function recordPaidDropshipSession(
  db: D1Like,
  session: DropshipWebhookSession,
  now: number = Date.now(),
  livemode = false,
): Promise<DropshipWebhookResult> {
  const order = await resolveDropshipOrder(db, session);
  if (!order) return { status: "order_not_found" };
  if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") {
    return { status: "awaiting_payment", order };
  }

  const shipping =
    session.collected_information?.shipping_details ?? session.shipping_details ?? null;
  const phone = session.customer_details?.phone ?? null;
  const paymentIntent =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id ?? null;

  const result = await db
    .prepare(
      `UPDATE gearswipe_dropship_orders
          SET status = 'paid', paid_at = ?, updated_at = ?,
              buyer_email = ?, buyer_name = ?, shipping_json = ?,
              stripe_payment_intent = ?, livemode = ?
        WHERE id = ? AND status IN ('pending', 'expired')`,
    )
    .bind(
      now,
      now,
      session.customer_details?.email ?? session.customer_email ?? null,
      shipping?.name ?? session.customer_details?.name ?? null,
      shipping ? JSON.stringify({ name: shipping.name ?? null, address: shipping.address ?? null, phone }) : null,
      paymentIntent,
      livemode ? 1 : 0,
      order.id,
    )
    .run();
  const updated = (await getDropshipOrderById(db, order.id)) ?? order;
  return { status: "paid", order: updated, firstTime: (result.meta?.changes ?? 0) > 0 };
}

/**
 * Order emails go out only while the order still waits to be placed. A
 * replayed payment event for an order that was since placed, shipped,
 * cancelled or refunded must not ask for it to be placed again.
 */
export function shouldSendPaidOrderEmails(order: { status: DropshipOrderStatus }): boolean {
  return order.status === "paid";
}

/** A session that ended without money: free the reservation. */
export async function expireDropshipSession(
  db: D1Like,
  session: DropshipWebhookSession,
  now: number = Date.now(),
): Promise<DropshipWebhookResult> {
  const order = await resolveDropshipOrder(db, session);
  if (!order) return { status: "order_not_found" };
  await markPendingExpired(db, order.id, now);
  return { status: "expired", order: (await getDropshipOrderById(db, order.id)) ?? order };
}

/** Plain-text operator notice for a newly paid order. No card data ever reaches this. */
export function formatDropshipOrderNotice(order: DropshipOrderRow): string {
  let shippingLines: string[] = [];
  if (order.shipping_json) {
    try {
      const parsed = JSON.parse(order.shipping_json) as {
        name?: string | null;
        phone?: string | null;
        address?: Address | null;
      };
      const a = parsed.address ?? {};
      shippingLines = [
        parsed.name ?? "",
        a.line1 ?? "",
        a.line2 ?? "",
        [a.city, a.state, a.postal_code].filter(Boolean).join(" "),
        a.country ?? "",
        parsed.phone ? `Phone: ${parsed.phone}` : "",
      ].filter((line) => line.trim() !== "");
    } catch {
      shippingLines = ["(shipping address could not be read; see the Stripe session)"];
    }
  }
  return [
    `Dropship order ${order.id} is paid and needs to be placed with ${order.source_provider}.`,
    "",
    `Item: ${order.product_name}`,
    `Supplier SKU: ${order.source_sku}`,
    `Quantity: ${order.quantity}`,
    `Paid: $${(order.amount_cents / 100).toFixed(2)} ${order.currency.toUpperCase()}`,
    `Stripe session: ${order.stripe_session_id ?? "unknown"}`,
    "",
    "Ship to:",
    ...(shippingLines.length ? shippingLines : ["(no shipping address recorded)"]),
  ].join("\n");
}
