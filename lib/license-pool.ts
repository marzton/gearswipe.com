/**
 * License key pool + store orders, backed by Cloudflare D1.
 *
 * The functions here take a minimal D1-shaped handle so the exact SQL that
 * runs in production can be exercised in tests against a local SQLite
 * database with the same semantics.
 *
 * Atomicity: claiming a key is a single conditional UPDATE. The row is
 * claimed only while its status is still 'available', so two concurrent
 * webhook deliveries can never claim the same key — the loser's UPDATE
 * matches zero rows. The claim is also idempotent per order: the UPDATE
 * only fires while the order has no key yet, and the caller re-reads the
 * order's allocation afterwards, so duplicate deliveries for one order
 * converge on the single key that order already holds instead of
 * consuming a second one.
 *
 * Reservations: a pending order IS the reservation. Checkout creation
 * inserts its order through a single conditional INSERT that only
 * succeeds while unreserved keys remain (see createOrderWithReservation),
 * so concurrent checkouts can never oversell the pool. Pending orders
 * stop counting once they are older than the reservation window, which
 * releases keys held by abandoned checkouts.
 */

export type SqlValue = string | number | null;

export interface PreparedStatementLike {
  bind(...values: SqlValue[]): PreparedStatementLike;
  run(): Promise<{ meta?: { changes?: number } }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}

export interface D1Like {
  prepare(sql: string): PreparedStatementLike;
}

export type LicenseKeyStatus = "available" | "sold";

export type LicenseKeyRow = {
  id: string;
  product_id: string;
  key_value: string;
  status: LicenseKeyStatus;
  order_id: string | null;
};

export type StoreOrderStatus =
  | "pending"
  | "paid"
  | "fulfilled"
  | "fulfillment_failed"
  | "expired";

export type StoreOrderRow = {
  id: string;
  product_id: string;
  key_id: string | null;
  amount_cents: number;
  stripe_session_id: string | null;
  status: StoreOrderStatus;
  buyer_email: string | null;
};

export async function countAvailableKeys(db: D1Like, productId: string): Promise<number> {
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS count FROM gearswipe_license_keys WHERE product_id = ? AND status = 'available'",
    )
    .bind(productId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** Insert operator-supplied keys. Duplicates are ignored, never overwritten. */
export async function insertLicenseKeys(
  db: D1Like,
  productId: string,
  keyValues: string[],
): Promise<{ inserted: number; skipped: number }> {
  let inserted = 0;
  for (const keyValue of keyValues) {
    const result = await db
      .prepare(
        "INSERT OR IGNORE INTO gearswipe_license_keys (product_id, key_value) VALUES (?, ?)",
      )
      .bind(productId, keyValue)
      .run();
    if ((result.meta?.changes ?? 0) > 0) inserted += 1;
  }
  return { inserted, skipped: keyValues.length - inserted };
}

export async function createOrder(
  db: D1Like,
  input: { productId: string; amountCents: number },
): Promise<StoreOrderRow> {
  const row = await db
    .prepare(
      `INSERT INTO gearswipe_orders (product_id, amount_cents)
       VALUES (?, ?)
       RETURNING id, product_id, key_id, amount_cents, stripe_session_id, status, buyer_email`,
    )
    .bind(input.productId, input.amountCents)
    .first<StoreOrderRow>();
  if (!row) throw new Error("Failed to create order row.");
  return row;
}

/**
 * Bind a Stripe Checkout session to an order. Returns the number of rows
 * updated: 0 means the order did not exist, and the caller must treat the
 * session as orphaned (expire it) rather than leaving a payable Checkout
 * URL whose payment no webhook could ever match to an order.
 */
export async function attachStripeSession(
  db: D1Like,
  orderId: string,
  stripeSessionId: string,
): Promise<number> {
  const result = await db
    .prepare(
      "UPDATE gearswipe_orders SET stripe_session_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .bind(stripeSessionId, orderId)
    .run();
  return result.meta?.changes ?? 0;
}

/**
 * Format a reservation cutoff the same way CURRENT_TIMESTAMP renders in
 * SQLite/D1 ("YYYY-MM-DD HH:MM:SS", UTC) so created_at string comparison
 * is a correct age check. Pending orders created at or after the cutoff
 * still hold their reservation.
 */
export function reservationCutoff(windowMinutes: number, now: Date = new Date()): string {
  return new Date(now.getTime() - windowMinutes * 60_000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
}

const RESERVATION_HOLD_SQL = `(
  NOT EXISTS (
    SELECT 1 FROM gearswipe_license_keys AS held_key WHERE held_key.order_id = gearswipe_orders.id
  ) AND (
    status IN ('paid', 'fulfillment_failed')
    OR (status = 'pending' AND created_at >= ?)
  )
)`;

/**
 * Keys a new checkout may still claim: pool keys minus the orders already
 * holding one — orders that have paid and await delivery, and pending
 * orders inside their reservation window. Never negative.
 */
export async function countAvailableKeysForCheckout(
  db: D1Like,
  productId: string,
  reservedAfter: string,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM gearswipe_license_keys WHERE product_id = ? AND status = 'available')
         - (SELECT COUNT(*) FROM gearswipe_orders WHERE product_id = ? AND ${RESERVATION_HOLD_SQL})
         AS count`,
    )
    .bind(productId, productId, reservedAfter)
    .first<{ count: number }>();
  return Math.max(0, row?.count ?? 0);
}

/**
 * Create an order only while an unreserved key remains. The availability
 * arithmetic lives inside the single INSERT statement, so two concurrent
 * checkouts serialize on it: the loser matches no row and gets null
 * (sold out / fully reserved) instead of a payable session that can never
 * be fulfilled. The inserted pending order is itself the reservation.
 */
export async function createOrderWithReservation(
  db: D1Like,
  input: { productId: string; amountCents: number; reservedAfter: string },
): Promise<StoreOrderRow | null> {
  return db
    .prepare(
      `INSERT INTO gearswipe_orders (product_id, amount_cents)
       SELECT ?, ?
       WHERE (
         SELECT COUNT(*) FROM gearswipe_license_keys WHERE product_id = ? AND status = 'available'
       ) - (
         SELECT COUNT(*) FROM gearswipe_orders WHERE product_id = ? AND ${RESERVATION_HOLD_SQL}
       ) > 0
       RETURNING id, product_id, key_id, amount_cents, stripe_session_id, status, buyer_email`,
    )
    .bind(input.productId, input.amountCents, input.productId, input.productId, input.reservedAfter)
    .first<StoreOrderRow>();
}

export async function getOrderById(db: D1Like, orderId: string): Promise<StoreOrderRow | null> {
  return db
    .prepare(
      "SELECT id, product_id, key_id, amount_cents, stripe_session_id, status, buyer_email FROM gearswipe_orders WHERE id = ?",
    )
    .bind(orderId)
    .first<StoreOrderRow>();
}

export async function getOrderByStripeSessionId(
  db: D1Like,
  stripeSessionId: string,
): Promise<StoreOrderRow | null> {
  return db
    .prepare(
      "SELECT id, product_id, key_id, amount_cents, stripe_session_id, status, buyer_email FROM gearswipe_orders WHERE stripe_session_id = ?",
    )
    .bind(stripeSessionId)
    .first<StoreOrderRow>();
}

export async function getLicenseKeyById(
  db: D1Like,
  keyId: string,
): Promise<LicenseKeyRow | null> {
  return db
    .prepare(
      "SELECT id, product_id, key_value, status, order_id FROM gearswipe_license_keys WHERE id = ?",
    )
    .bind(keyId)
    .first<LicenseKeyRow>();
}

/** The key already allocated to an order, if any (its delivery record). */
export async function getLicenseKeyByOrderId(
  db: D1Like,
  orderId: string,
): Promise<LicenseKeyRow | null> {
  return db
    .prepare(
      "SELECT id, product_id, key_value, status, order_id FROM gearswipe_license_keys WHERE order_id = ? LIMIT 1",
    )
    .bind(orderId)
    .first<LicenseKeyRow>();
}

export async function markOrderPaid(
  db: D1Like,
  orderId: string,
  buyerEmail: string | null,
): Promise<void> {
  await db
    .prepare(
      `UPDATE gearswipe_orders
       SET status = 'paid', buyer_email = COALESCE(?, buyer_email), updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(buyerEmail, orderId)
    .run();
}

/**
 * Atomically claim the oldest available key for an order. Idempotent per
 * order: the UPDATE only fires while the order holds no key (the NOT
 * EXISTS guard), and the order's allocation is re-read afterwards, so a
 * duplicate or retried claim returns the key the order already has
 * instead of consuming a second one. Returns null only when the pool is
 * empty and the order holds nothing.
 */
export async function claimKeyForOrder(
  db: D1Like,
  orderId: string,
  productId: string,
): Promise<LicenseKeyRow | null> {
  await db
    .prepare(
      `UPDATE gearswipe_license_keys
       SET status = 'sold', order_id = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = (
         SELECT id FROM gearswipe_license_keys
         WHERE product_id = ? AND status = 'available'
           AND NOT EXISTS (
             SELECT 1 FROM gearswipe_license_keys WHERE order_id = ?
           )
         ORDER BY rowid ASC
         LIMIT 1
       ) AND status = 'available'`,
    )
    .bind(orderId, productId, orderId)
    .run();

  return getLicenseKeyByOrderId(db, orderId);
}

export async function markOrderFulfilled(
  db: D1Like,
  orderId: string,
  keyId: string,
): Promise<void> {
  await db
    .prepare(
      "UPDATE gearswipe_orders SET status = 'fulfilled', key_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .bind(keyId, orderId)
    .run();
}

/**
 * Release a pending order's reservation (abandoned checkout, expired
 * Stripe session, or failed async payment). Only pending orders can
 * expire; a paid or fulfilled order is never touched.
 */
export async function markOrderExpired(db: D1Like, orderId: string): Promise<void> {
  await db
    .prepare(
      "UPDATE gearswipe_orders SET status = 'expired', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'",
    )
    .bind(orderId)
    .run();
}

export async function markOrderFulfillmentFailed(db: D1Like, orderId: string): Promise<void> {
  await db
    .prepare(
      "UPDATE gearswipe_orders SET status = 'fulfillment_failed', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status != 'fulfilled'",
    )
    .bind(orderId)
    .run();
}
