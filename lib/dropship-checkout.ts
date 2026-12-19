import type Stripe from "stripe";

import type { D1Like } from "./license-pool.ts";
import { GEARSWIPE_STATEMENT_DESCRIPTOR_SUFFIX } from "./statement-descriptor.ts";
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
 *   rejects live keys unless STRIPE_LIVE_MODE is "1" (Robert's go-live
 *   switch).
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
/**
 * Open (unpaid) checkouts one network address may hold at once, across all
 * items. Generous enough for a household or office sharing one address.
 */
export const DROPSHIP_MAX_OPEN_HOLDS_PER_SHOPPER = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

const GS_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export class DropshipCheckoutError extends Error {
  readonly code:
    | "checkout_disabled"
    | "unknown_product"
    | "product_not_eligible"
    | "stock_check_stale"
    | "sold_out"
    | "too_many_holds";

  /** The cart item that failed, when a cart checkout names one. */
  readonly productId: string | null;

  constructor(code: DropshipCheckoutError["code"], message: string, productId: string | null = null) {
    super(message);
    this.code = code;
    this.productId = productId;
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
   AND (dealer_cost_cents IS NULL OR approved_selling_price_cents > dealer_cost_cents)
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
  /** 1 for a live Stripe session, 0 for test; set when the session is created. */
  livemode?: number | null;
  /** Sales tax Stripe Tax added, and price + tax; null before tax was on. */
  tax_cents?: number | null;
  total_cents?: number | null;
  /** Shared by the lines of one cart paid in one Stripe Checkout (migration 0018). */
  checkout_id?: string | null;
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
 * Orders that hold a unit of one record in one Stripe mode: sold, sent to
 * the supplier, shipped, or pending inside the reservation window. Binds
 * gs_id, livemode (0/1) and the pending cutoff, in that order. Shared by
 * reserveDropshipOrder and countDropshipUnitsLeft so stock shown elsewhere
 * can never disagree with what checkout will sell.
 */
const DROPSHIP_ACTIVE_HOLD_WHERE = `COALESCE(livemode, 0) = ?
                  AND (status IN ('paid', 'ordered_with_supplier', 'shipped')
                       OR (status = 'pending' AND created_at > ?))`;
const DROPSHIP_UNITS_HELD_WHERE = `gs_id = ? AND ${DROPSHIP_ACTIVE_HOLD_WHERE}`;

export function hasFreshDropshipStockCheck(checkedAt: number, now: number): boolean {
  return Number.isFinite(checkedAt) && checkedAt > 0 &&
    now - checkedAt <= DROPSHIP_STOCK_MAX_AGE_DAYS * DAY_MS;
}

/** One read for the storefront, using the same hold predicate as checkout. */
export async function countHeldDropshipUnitsByProduct(
  db: D1Like,
  input: { now: number; livemode: boolean },
): Promise<ReadonlyMap<string, number>> {
  const cutoff = input.now - DROPSHIP_RESERVATION_TTL_MINUTES * 60 * 1000;
  const { results } = await db.prepare(
    `SELECT gs_id, COUNT(*) AS held FROM gearswipe_dropship_orders
      WHERE ${DROPSHIP_ACTIVE_HOLD_WHERE} GROUP BY gs_id`,
  ).bind(input.livemode ? 1 : 0, cutoff).all<{ gs_id: string; held: number }>();
  return new Map(results.map(row => [row.gs_id, Number(row.held)]));
}

/**
 * Units of a record a new checkout could still reserve: the supplier's
 * stock on hand minus the units held by orders in the same Stripe mode
 * (DROPSHIP_UNITS_HELD_WHERE). Never negative.
 */
export async function countDropshipUnitsLeft(
  db: D1Like,
  product: Pick<DropshipProductRow, "gs_id" | "qty_on_hand">,
  input: { now: number; livemode?: boolean },
): Promise<number> {
  const pendingCutoff = input.now - DROPSHIP_RESERVATION_TTL_MINUTES * 60 * 1000;
  const row = await db
    .prepare(`SELECT COUNT(*) AS held FROM gearswipe_dropship_orders WHERE ${DROPSHIP_UNITS_HELD_WHERE}`)
    .bind(product.gs_id, input.livemode === true ? 1 : 0, pendingCutoff)
    .first<{ held: number }>();
  return Math.max(0, product.qty_on_hand - Number(row?.held ?? 0));
}

/**
 * Insert a pending order only while sold or held units for this record
 * stay below the supplier's stock on hand. Shipped orders still count:
 * qty_on_hand is a feed snapshot and isn't decremented when a unit ships. One statement, so two buyers can't
 * both take the last unit. Returns null when nothing is left to sell.
 */
/**
 * Open checkouts on one network, each cart counting once. Binds hold_key,
 * the pending cutoff, and the checkout being built twice (or NULL twice),
 * which is left out so a cart's own lines never count against it.
 */
const OPEN_HOLDS_COUNT_SQL = `SELECT COUNT(DISTINCT COALESCE(checkout_id, id)) AS n FROM gearswipe_dropship_orders
                    WHERE hold_key = ? AND status = 'pending' AND created_at > ?
                      AND (? IS NULL OR checkout_id IS NULL OR checkout_id <> ?)`;

export async function reserveDropshipOrder(
  db: D1Like,
  input: {
    product: DropshipProductRow;
    now: number;
    livemode?: boolean;
    holdKey?: string | null;
    holdOwner?: string | null;
    /** Set for a line of a cart checkout (see createDropshipCartCheckoutSession). */
    checkoutId?: string | null;
  },
): Promise<DropshipOrderRow | null> {
  const { product, now } = input;
  // Test and live orders are counted apart, so test purchases on the same
  // database never hold live stock (and the reverse).
  const mode = input.livemode === true ? 1 : 0;
  const id = newOrderId();
  const pendingCutoff = now - DROPSHIP_RESERVATION_TTL_MINUTES * 60 * 1000;
  const result = await db
    .prepare(
      `INSERT INTO gearswipe_dropship_orders
         (id, gs_id, source_provider, source_sku, product_name, quantity,
          amount_cents, currency, status, livemode, hold_key, hold_owner, checkout_id, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, 1, ?, 'usd', 'pending', ?, ?, ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM gearswipe_dropship_orders
                WHERE ${DROPSHIP_UNITS_HELD_WHERE}) < ?
          AND (? IS NULL OR (${OPEN_HOLDS_COUNT_SQL}) < ?)`,
    )
    .bind(
      id,
      product.gs_id,
      product.source_provider,
      product.source_id,
      productName(product),
      product.approved_selling_price_cents,
      mode,
      input.holdKey ?? null,
      input.holdOwner ?? null,
      input.checkoutId ?? null,
      now,
      now,
      product.gs_id,
      mode,
      pendingCutoff,
      product.qty_on_hand,
      input.holdKey ?? null,
      input.holdKey ?? null,
      pendingCutoff,
      input.checkoutId ?? null,
      input.checkoutId ?? null,
      DROPSHIP_MAX_OPEN_HOLDS_PER_SHOPPER,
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

/**
 * Every line of the order: the lines sharing its checkout_id (lead line,
 * the one holding the Stripe session, first), or just the order itself.
 */
export async function getDropshipOrderLines(
  db: D1Like,
  order: DropshipOrderRow,
): Promise<DropshipOrderRow[]> {
  if (!order.checkout_id) return [order];
  const { results } = await db
    .prepare(
      `SELECT * FROM gearswipe_dropship_orders WHERE checkout_id = ?
        ORDER BY (stripe_session_id IS NULL), created_at, rowid`,
    )
    .bind(order.checkout_id)
    .all<DropshipOrderRow>();
  return results?.length ? results : [order];
}

/** Free every still-pending line of the order's checkout (or the order alone). */
async function markOrderPendingExpired(
  db: D1Like,
  order: Pick<DropshipOrderRow, "id" | "checkout_id">,
  now: number,
): Promise<number> {
  if (!order.checkout_id) return markPendingExpired(db, order.id, now);
  const result = await db
    .prepare(
      "UPDATE gearswipe_dropship_orders SET status = 'expired', updated_at = ? WHERE checkout_id = ? AND status = 'pending'",
    )
    .bind(now, order.checkout_id)
    .run();
  return result.meta?.changes ?? 0;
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

/** Stripe's tax code for general tangible goods. */
export const DROPSHIP_TAX_CODE = "txcd_99999999";

function dropshipLineItem(
  product: DropshipProductRow,
  automaticTax: boolean,
): Stripe.Checkout.SessionCreateParams.LineItem {
  const description = (product.gs_description ?? "").trim();
  return {
    quantity: 1,
    price_data: {
      currency: "usd",
      unit_amount: product.approved_selling_price_cents,
      // With Stripe Tax, tax is added on top of the listed price.
      ...(automaticTax ? { tax_behavior: "exclusive" as const } : {}),
      product_data: {
        name: productName(product),
        ...(automaticTax ? { tax_code: DROPSHIP_TAX_CODE } : {}),
        ...(description ? { description: description.slice(0, 500) } : {}),
      },
    },
  };
}

function dropshipSessionBase(input: {
  products: DropshipProductRow[];
  metadata: Record<string, string>;
  origin: string;
  cancelUrl: string;
  sessionExpiresAt: number;
  automaticTax: boolean;
}): Stripe.Checkout.SessionCreateParams {
  const { automaticTax, origin, metadata } = input;
  return {
    mode: "payment",
    // Payment methods come from the Stripe Dashboard. Bank debits are left
    // out: they settle days later and can be returned after the supplier has
    // already shipped. Cards, Apple Pay, Google Pay and Link stay available.
    excluded_payment_method_types: ["us_bank_account", "acss_debit", "pay_by_bank", "customer_balance"],
    // No coupon or promotion code box, ever: the price is the database price.
    // Any total Stripe reports that differs is flagged by paymentMismatch().
    allow_promotion_codes: false,
    // Shown under Stripe's Pay button so the policy is in front of the buyer.
    custom_text: {
      submit: {
        message:
          "Ships within 3 business days. 30-day returns; returns not for a defect have a 15% restocking fee. Full policies: gearswipe.com/returns and gearswipe.com/shipping.",
      },
    },
    ...(automaticTax ? { automatic_tax: { enabled: true } } : {}),
    expires_at: input.sessionExpiresAt,
    line_items: input.products.map((product) => dropshipLineItem(product, automaticTax)),
    // The supplier ships straight to the buyer, so Checkout collects the
    // address. US only: the supplier's blind dropship covers the US.
    shipping_address_collection: { allowed_countries: ["US"] },
    phone_number_collection: { enabled: true },
    metadata,
    // Card statements read "GOLDSHORE* GEARSWIPE": shared account prefix
    // from the Stripe Dashboard plus this GearSwipe suffix.
    payment_intent_data: { metadata, statement_descriptor_suffix: GEARSWIPE_STATEMENT_DESCRIPTOR_SUFFIX },
    success_url: `${origin}/shop/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: input.cancelUrl,
  };
}

export function buildDropshipSessionParams(input: {
  product: DropshipProductRow;
  orderId: string;
  origin: string;
  sessionExpiresAt: number;
  /** Add sales tax with Stripe Tax, based on the shipping address. */
  automaticTax?: boolean;
  /** Where Stripe's Back link returns: the cart, or the item's own page (default). */
  returnTo?: "cart" | "product";
}): Stripe.Checkout.SessionCreateParams {
  const { product, orderId, origin } = input;
  return dropshipSessionBase({
    products: [product],
    metadata: { gearswipe_dropship_order_id: orderId, gearswipe_gs_id: product.gs_id },
    origin,
    cancelUrl:
      input.returnTo === "cart" ? `${origin}/cart` : `${origin}/shop/${encodeURIComponent(product.gs_id)}`,
    sessionExpiresAt: input.sessionExpiresAt,
    automaticTax: input.automaticTax === true,
  });
}

/**
 * One Stripe Checkout for a whole cart: one line item per item, one
 * payment. The lead order id is the session's order id (what the webhook
 * resolves first); the checkout id ties the other lines to it.
 */
export function buildDropshipCartSessionParams(input: {
  products: DropshipProductRow[];
  checkoutId: string;
  leadOrderId: string;
  origin: string;
  sessionExpiresAt: number;
  automaticTax?: boolean;
}): Stripe.Checkout.SessionCreateParams {
  return dropshipSessionBase({
    products: input.products,
    metadata: {
      gearswipe_dropship_order_id: input.leadOrderId,
      gearswipe_dropship_checkout_id: input.checkoutId,
    },
    origin: input.origin,
    cancelUrl: `${input.origin}/cart`,
    sessionExpiresAt: input.sessionExpiresAt,
    automaticTax: input.automaticTax === true,
  });
}

async function expireStripeSessionQuietly(stripe: StripeClientLike, sessionId: string) {
  try {
    await stripe.checkout.sessions.expire?.(sessionId);
  } catch (error) {
    console.error("Failed to expire orphaned dropship Stripe session:", sessionId, error);
  }
}

function hex(bytes: ArrayBuffer, length = 16): string {
  return Array.from(new Uint8Array(bytes).slice(0, length), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The network a shopper is on: the IPv4 address, or the IPv6 /64. */
export function holdNetwork(ip: string | null | undefined): string | null {
  const value = (ip ?? "").trim().toLowerCase();
  if (!value) return null;
  if (!value.includes(":")) return value;
  const [head, tail = ""] = value.split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = value.includes("::") && tail ? tail.split(":") : [];
  const missing = Math.max(0, 8 - headParts.length - tailParts.length);
  const groups = value.includes("::")
    ? [...headParts, ...Array(missing).fill("0"), ...tailParts]
    : headParts;
  return `${groups.slice(0, 4).map((g) => (g || "0").replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * A keyed one-way hash (HMAC) of the shopper's network address. Only the
 * hash is stored; it caps how many unpaid checkouts one network can hold.
 */
export async function shopperHoldKey(
  ip: string | null | undefined,
  secret: string,
): Promise<string | null> {
  const network = holdNetwork(ip);
  if (!network) return null;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`gearswipe-hold:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(network)));
}

/** Name of the first-party cookie that marks one browser's checkouts. */
export const CHECKOUT_COOKIE = "gs_checkout";
const CHECKOUT_COOKIE_PATTERN = /^[0-9a-f]{32}$/;

/** The cookie value from a Cookie header, if it is well formed. */
export function readCheckoutCookie(cookieHeader: string | null | undefined): string | null {
  for (const part of (cookieHeader ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === CHECKOUT_COOKIE) {
      const value = rest.join("=").trim();
      return CHECKOUT_COOKIE_PATTERN.test(value) ? value : null;
    }
  }
  return null;
}

export function newCheckoutCookieValue(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Stored form of the browser cookie, so the database never holds the cookie itself. */
export async function checkoutHoldOwner(cookieValue: string | null | undefined): Promise<string | null> {
  if (!cookieValue || !CHECKOUT_COOKIE_PATTERN.test(cookieValue)) return null;
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`gearswipe-owner:${cookieValue}`)));
}

/**
 * A shopper who comes back to the same item in the same browser (for
 * example after pressing Back on Stripe's page) frees their own earlier hold
 * on it first, so a cancelled checkout doesn't keep the unit for half an
 * hour. Only holds made by this browser's cookie are touched, never another
 * shopper's on the same network. The old Stripe session is closed first, so
 * it can't be paid later; a hold whose session can't be closed is left alone.
 */
async function releaseOwnHolds(
  db: D1Like,
  stripe: StripeClientLike,
  input: { holdOwner: string; gsId: string; now: number },
): Promise<void> {
  const expire = stripe.checkout.sessions.expire;
  if (!expire) return;
  const pendingCutoff = input.now - DROPSHIP_RESERVATION_TTL_MINUTES * 60 * 1000;
  // A line of a cart checkout has no session id of its own; its lead
  // line holds the checkout's session.
  const { results } = await db
    .prepare(
      `SELECT o.id, o.checkout_id,
              COALESCE(o.stripe_session_id,
                       (SELECT l.stripe_session_id FROM gearswipe_dropship_orders l
                         WHERE l.checkout_id = o.checkout_id AND l.stripe_session_id IS NOT NULL)) AS session_id
         FROM gearswipe_dropship_orders o
        WHERE o.hold_owner = ? AND o.gs_id = ? AND o.status = 'pending' AND o.created_at > ?`,
    )
    .bind(input.holdOwner, input.gsId, pendingCutoff)
    .all<{ id: string; checkout_id: string | null; session_id: string | null }>();
  for (const row of results ?? []) {
    if (!row.session_id) continue;
    try {
      await expire.call(stripe.checkout.sessions, row.session_id);
    } catch {
      // Already paid or already closed: leave the row for the webhook.
      continue;
    }
    await markOrderPendingExpired(db, row, input.now);
  }
}

export type DropshipBuyable = {
  gsId: string;
  name: string;
  priceCents: number;
};

/**
 * The same gates checkout applies (listing, fresh supplier stock check,
 * units left in this Stripe mode), without reserving anything. Used by
 * Buy now, which only adds the item to the cart: checkout still re-runs
 * every gate and reserves the unit then. Throws DropshipCheckoutError.
 */
export async function checkDropshipBuyable(
  db: D1Like,
  gsId: string,
  input: { now?: number; livemode?: boolean } = {},
): Promise<DropshipBuyable> {
  const now = input.now ?? Date.now();
  const product = await findDropshipProduct(db, gsId);
  if (!product) {
    // A listed item whose supplier stock ran out fails the listing gate;
    // tell the shopper it's sold out rather than unavailable.
    const empty = GS_ID_PATTERN.test(gsId)
      ? await db
          .prepare(
            "SELECT gs_title, source_title FROM inventory_records WHERE gs_id = ? AND state = 'listed' AND qty_on_hand <= 0",
          )
          .bind(gsId)
          .first<{ gs_title: string | null; source_title: string }>()
      : null;
    if (empty) {
      const name = (empty.gs_title ?? "").trim() || empty.source_title;
      throw new DropshipCheckoutError("sold_out", `${name} is sold out.`);
    }
    throw new DropshipCheckoutError("unknown_product", "This item isn't available to buy right now.");
  }
  if (!hasFreshDropshipStockCheck(product.availability_checked_at, now)) {
    throw new DropshipCheckoutError(
      "stock_check_stale",
      "We're confirming stock for this item. Please check back soon.",
    );
  }
  const left = await countDropshipUnitsLeft(db, product, { now, livemode: input.livemode === true });
  if (left < 1) {
    throw new DropshipCheckoutError("sold_out", `${productName(product)} is sold out.`);
  }
  return { gsId: product.gs_id, name: productName(product), priceCents: product.approved_selling_price_cents };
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
  /** Whether the Stripe key in use is live; decides which stock count applies. */
  livemode?: boolean;
  /** Keyed hash of the shopper's network (see shopperHoldKey); caps open holds. */
  holdKey?: string | null;
  /** Hash of this browser's checkout cookie (see checkoutHoldOwner). */
  holdOwner?: string | null;
  /** Add sales tax with Stripe Tax (see isStripeTaxEnabled). */
  automaticTax?: boolean;
  /** Where Stripe's Back link returns (see buildDropshipSessionParams). */
  returnTo?: "cart" | "product";
}): Promise<DropshipCheckoutResult> {
  const now = input.now ?? Date.now();
  const product = await findDropshipProduct(input.db, input.gsId);
  if (!product) {
    throw new DropshipCheckoutError(
      "unknown_product",
      "This item isn't available to buy right now.",
    );
  }
  if (!hasFreshDropshipStockCheck(product.availability_checked_at, now)) {
    throw new DropshipCheckoutError(
      "stock_check_stale",
      "We're confirming stock for this item. Please check back soon.",
    );
  }

  const holdKey = input.holdKey ?? null;
  const holdOwner = input.holdOwner ?? null;
  if (holdOwner) {
    await releaseOwnHolds(input.db, input.stripe, { holdOwner, gsId: product.gs_id, now });
  }

  const order = await reserveDropshipOrder(input.db, {
    product,
    now,
    livemode: input.livemode === true,
    holdKey,
    holdOwner,
  });
  if (!order) {
    if (holdKey) {
      const pendingCutoff = now - DROPSHIP_RESERVATION_TTL_MINUTES * 60 * 1000;
      const open = await input.db
        .prepare(OPEN_HOLDS_COUNT_SQL)
        .bind(holdKey, pendingCutoff, null, null)
        .first<{ n: number }>();
      if (Number(open?.n ?? 0) >= DROPSHIP_MAX_OPEN_HOLDS_PER_SHOPPER) {
        throw new DropshipCheckoutError(
          "too_many_holds",
          "There are already several checkouts open from your network. Finish or close one, then try again in a few minutes.",
        );
      }
    }
    throw new DropshipCheckoutError("sold_out", `${productName(product)} is sold out.`);
  }

  let session: { id: string; url: string | null; livemode?: boolean };
  try {
    session = await input.stripe.checkout.sessions.create(
      buildDropshipSessionParams({
        product,
        orderId: order.id,
        origin: input.origin,
        sessionExpiresAt: Math.ceil(now / 1000) + DROPSHIP_SESSION_TTL_MINUTES * 60 + 60,
        automaticTax: input.automaticTax === true,
        returnTo: input.returnTo,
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
      "UPDATE gearswipe_dropship_orders SET stripe_session_id = ?, livemode = ?, updated_at = ? WHERE id = ? AND stripe_session_id IS NULL AND status = 'pending'",
    )
    // Stripe's own word on the mode wins, so a live buyer never sees the
    // test-order banner while the payment is still being confirmed.
    .bind(session.id, (session.livemode ?? input.livemode === true) ? 1 : 0, now, order.id)
    .run();
  if ((bound.meta?.changes ?? 0) === 0) {
    await expireStripeSessionQuietly(input.stripe, session.id);
    await markPendingExpired(input.db, order.id, now);
    throw new Error(`Failed to bind Stripe session ${session.id} to dropship order ${order.id}.`);
  }

  return {
    order: {
      ...order,
      stripe_session_id: session.id,
      livemode: (session.livemode ?? input.livemode === true) ? 1 : 0,
    },
    sessionId: session.id,
    url: session.url,
  };
}

/** Most items one cart checkout takes; each is one unit of one listed record. */
export const DROPSHIP_CART_MAX_ITEMS = 10;

function newCheckoutId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `dsc_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * One Stripe Checkout for every gear item in a cart. Each item is checked
 * with the same gates as a single checkout and reserved as its own order
 * line (one unit), all sharing one checkout id; if any line can't be
 * reserved, every line reserved so far is freed and nothing reaches
 * Stripe. A cart with one item takes the single-item path unchanged.
 * Prices come from the database, never from the request.
 */
export async function createDropshipCartCheckoutSession(input: {
  db: D1Like;
  stripe: StripeClientLike;
  gsIds: string[];
  origin: string;
  now?: number;
  livemode?: boolean;
  holdKey?: string | null;
  holdOwner?: string | null;
  automaticTax?: boolean;
}): Promise<DropshipCheckoutResult & { lines: DropshipOrderRow[] }> {
  const now = input.now ?? Date.now();
  const gsIds = [...new Set(input.gsIds.filter((id) => typeof id === "string" && id))];
  if (gsIds.length === 0 || gsIds.length > DROPSHIP_CART_MAX_ITEMS) {
    throw new DropshipCheckoutError(
      "product_not_eligible",
      `A cart checkout takes 1 to ${DROPSHIP_CART_MAX_ITEMS} items.`,
    );
  }
  if (gsIds.length === 1) {
    const single = await createDropshipCheckoutSession({ ...input, gsId: gsIds[0], now, returnTo: "cart" });
    return { ...single, lines: [single.order] };
  }

  const products: DropshipProductRow[] = [];
  for (const gsId of gsIds) {
    const product = await findDropshipProduct(input.db, gsId);
    if (!product) {
      throw new DropshipCheckoutError(
        "unknown_product",
        "One item in your cart isn't available to buy right now. Remove it and try again.",
        gsId,
      );
    }
    if (!hasFreshDropshipStockCheck(product.availability_checked_at, now)) {
      throw new DropshipCheckoutError(
        "stock_check_stale",
        `We're confirming stock for ${productName(product)}. Remove it to check out the rest, or try again soon.`,
        gsId,
      );
    }
    products.push(product);
  }

  const holdKey = input.holdKey ?? null;
  const holdOwner = input.holdOwner ?? null;
  if (holdOwner) {
    for (const product of products) {
      await releaseOwnHolds(input.db, input.stripe, { holdOwner, gsId: product.gs_id, now });
    }
  }

  const checkoutId = newCheckoutId();
  const lines: DropshipOrderRow[] = [];
  for (const product of products) {
    const line = await reserveDropshipOrder(input.db, {
      product,
      now,
      livemode: input.livemode === true,
      holdKey,
      holdOwner,
      checkoutId,
    });
    if (line) {
      lines.push(line);
      continue;
    }
    await markOrderPendingExpired(input.db, { id: checkoutId, checkout_id: checkoutId }, now);
    if (holdKey) {
      const pendingCutoff = now - DROPSHIP_RESERVATION_TTL_MINUTES * 60 * 1000;
      const open = await input.db
        .prepare(OPEN_HOLDS_COUNT_SQL)
        .bind(holdKey, pendingCutoff, null, null)
        .first<{ n: number }>();
      if (Number(open?.n ?? 0) >= DROPSHIP_MAX_OPEN_HOLDS_PER_SHOPPER) {
        throw new DropshipCheckoutError(
          "too_many_holds",
          "There are already several checkouts open from your network. Finish or close one, then try again in a few minutes.",
        );
      }
    }
    throw new DropshipCheckoutError(
      "sold_out",
      `${productName(product)} is sold out. Remove it to check out the rest.`,
      product.gs_id,
    );
  }

  const lead = lines[0];
  let session: { id: string; url: string | null; livemode?: boolean };
  try {
    session = await input.stripe.checkout.sessions.create(
      buildDropshipCartSessionParams({
        products,
        checkoutId,
        leadOrderId: lead.id,
        origin: input.origin,
        sessionExpiresAt: Math.ceil(now / 1000) + DROPSHIP_SESSION_TTL_MINUTES * 60 + 60,
        automaticTax: input.automaticTax === true,
      }),
    );
  } catch (error) {
    await markOrderPendingExpired(input.db, lead, now);
    throw error;
  }
  if (!session.url) {
    await expireStripeSessionQuietly(input.stripe, session.id);
    await markOrderPendingExpired(input.db, lead, now);
    throw new Error("Stripe did not return a Checkout URL.");
  }

  const mode = (session.livemode ?? input.livemode === true) ? 1 : 0;
  const bound = await input.db
    .prepare(
      "UPDATE gearswipe_dropship_orders SET stripe_session_id = ?, livemode = ?, updated_at = ? WHERE id = ? AND stripe_session_id IS NULL AND status = 'pending'",
    )
    .bind(session.id, mode, now, lead.id)
    .run();
  const pendingLines = await input.db
    .prepare("SELECT COUNT(*) AS n FROM gearswipe_dropship_orders WHERE checkout_id = ? AND status = 'pending'")
    .bind(checkoutId)
    .first<{ n: number }>();
  if ((bound.meta?.changes ?? 0) === 0 || Number(pendingLines?.n ?? 0) !== lines.length) {
    // A line was freed while Stripe was answering: never leave a payable
    // page for a cart that no longer holds every item.
    await expireStripeSessionQuietly(input.stripe, session.id);
    await markOrderPendingExpired(input.db, lead, now);
    throw new Error(`Failed to bind Stripe session ${session.id} to dropship checkout ${checkoutId}.`);
  }
  await input.db
    .prepare("UPDATE gearswipe_dropship_orders SET livemode = ?, updated_at = ? WHERE checkout_id = ?")
    .bind(mode, now, checkoutId)
    .run();

  const boundLines = lines.map((line, index) => ({
    ...line,
    livemode: mode,
    ...(index === 0 ? { stripe_session_id: session.id } : {}),
  }));
  return { order: boundLines[0], sessionId: session.id, url: session.url, lines: boundLines };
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
  amount_total?: number | null;
  amount_subtotal?: number | null;
  total_details?: { amount_tax?: number | null } | null;
  currency?: string | null;
  livemode?: boolean | null;
  metadata?: {
    gearswipe_dropship_order_id?: string | null;
    gearswipe_dropship_checkout_id?: string | null;
  } | null;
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
  | {
      status: "paid";
      /** The lead line: the one holding the Stripe session. */
      order: DropshipOrderRow;
      /** Every line paid in this session, lead first (one for a single item). */
      lines: DropshipOrderRow[];
      firstTime: boolean;
      /** Set when what Stripe collected differs from the order's price. */
      paymentWarning?: string | null;
    }
  | { status: "awaiting_payment"; order: DropshipOrderRow }
  | { status: "expired"; order: DropshipOrderRow }
  | { status: "order_not_found" };

/**
 * Split the session's sales tax across the lines in proportion to their
 * prices, to the cent; the last line takes the rounding remainder. Each
 * line's share is what a refund of that line gives back with its price.
 */
export function allocateTaxCents(amounts: number[], taxCents: number): number[] {
  const total = amounts.reduce((sum, amount) => sum + amount, 0);
  if (amounts.length === 0) return [];
  if (total <= 0 || taxCents <= 0) return amounts.map(() => 0);
  const shares = amounts.map((amount) => Math.floor((taxCents * amount) / total));
  const given = shares.reduce((sum, share) => sum + share, 0);
  shares[shares.length - 1] += taxCents - given;
  return shares;
}

/**
 * Record a paid dropship session, on every line it paid for. Idempotent:
 * a repeated webhook for an order that's already past pending changes
 * nothing and reports firstTime false. (Emails go out once because of
 * their claim columns in lib/dropship-notifications.ts; a repeat webhook
 * doesn't retry a failed email, the admin "resend" action does.) A paid
 * session is recorded even if a late expiry already marked the order
 * expired, because the money arrived and the buyer must be served or
 * refunded.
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
  const sessionTax =
    typeof session.total_details?.amount_tax === "number" ? session.total_details.amount_tax : null;

  const lines = await getDropshipOrderLines(db, order);
  const taxShares =
    sessionTax === null ? lines.map(() => null) : allocateTaxCents(lines.map((line) => line.amount_cents), sessionTax);
  const single = lines.length === 1;

  let firstTime = false;
  for (const [index, line] of lines.entries()) {
    const tax = taxShares[index];
    // A single item keeps Stripe's own total; a cart line stores its share.
    const total = single
      ? typeof session.amount_total === "number"
        ? session.amount_total
        : null
      : tax === null
        ? null
        : line.amount_cents + tax;
    const result = await db
      .prepare(
        `UPDATE gearswipe_dropship_orders
            SET status = 'paid', paid_at = ?, updated_at = ?,
                buyer_email = ?, buyer_name = ?, shipping_json = ?,
                stripe_payment_intent = ?, livemode = ?,
                tax_cents = ?, total_cents = ?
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
        tax,
        total,
        line.id,
      )
      .run();
    if (line.id === order.id) firstTime = (result.meta?.changes ?? 0) > 0;
  }

  const updatedLines = await getDropshipOrderLines(db, (await getDropshipOrderById(db, order.id)) ?? order);
  const lead = updatedLines.find((line) => line.id === order.id) ?? order;
  const priced = {
    amount_cents: lines.reduce((sum, line) => sum + line.amount_cents, 0),
    currency: order.currency,
  };
  return {
    status: "paid",
    order: lead,
    lines: updatedLines,
    firstTime,
    paymentWarning: paymentMismatch(priced, session),
  };
}

/**
 * Compare what Stripe collected with the order's price and currency. The
 * order is still recorded as paid (the money arrived), but the owner is told
 * to check before placing it with the supplier.
 */
export function paymentMismatch(
  order: { amount_cents: number; currency: string },
  session: Pick<DropshipWebhookSession, "amount_total" | "amount_subtotal" | "total_details" | "currency">,
): string | null {
  const problems: string[] = [];
  // Compare the price before tax: sales tax is added on top by Stripe Tax.
  const tax = typeof session.total_details?.amount_tax === "number" ? session.total_details.amount_tax : 0;
  const beforeTax =
    typeof session.amount_subtotal === "number"
      ? session.amount_subtotal
      : typeof session.amount_total === "number"
        ? session.amount_total - tax
        : null;
  const currency = (session.currency ?? "").toLowerCase();
  if (currency && currency !== order.currency.toLowerCase()) {
    problems.push(`Stripe collected ${currency.toUpperCase()}, but the order is in ${order.currency.toUpperCase()}.`);
  }
  if (beforeTax !== null && beforeTax !== order.amount_cents) {
    problems.push(
      `Stripe charged ${beforeTax} cents before tax, but the order's price is ${order.amount_cents} cents.`,
    );
  }
  return problems.length ? problems.join(" ") : null;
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
  await markOrderPendingExpired(db, order, now);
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
