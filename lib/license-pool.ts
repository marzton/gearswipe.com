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
 * matches zero rows.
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

export async function attachStripeSession(
  db: D1Like,
  orderId: string,
  stripeSessionId: string,
): Promise<void> {
  await db
    .prepare(
      "UPDATE gearswipe_orders SET stripe_session_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    )
    .bind(stripeSessionId, orderId)
    .run();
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
 * Atomically claim the oldest available key for an order. Returns the
 * claimed key, or null when the pool is empty (or a concurrent claim won).
 */
export async function claimKeyForOrder(
  db: D1Like,
  orderId: string,
  productId: string,
): Promise<LicenseKeyRow | null> {
  const result = await db
    .prepare(
      `UPDATE gearswipe_license_keys
       SET status = 'sold', order_id = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = (
         SELECT id FROM gearswipe_license_keys
         WHERE product_id = ? AND status = 'available'
         ORDER BY rowid ASC
         LIMIT 1
       ) AND status = 'available'`,
    )
    .bind(orderId, productId)
    .run();

  if ((result.meta?.changes ?? 0) === 0) return null;

  const row = await db
    .prepare(
      "SELECT id, product_id, key_value, status, order_id FROM gearswipe_license_keys WHERE order_id = ?",
    )
    .bind(orderId)
    .first<LicenseKeyRow>();
  return row;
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

export async function markOrderFulfillmentFailed(db: D1Like, orderId: string): Promise<void> {
  await db
    .prepare(
      "UPDATE gearswipe_orders SET status = 'fulfillment_failed', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status != 'fulfilled'",
    )
    .bind(orderId)
    .run();
}
