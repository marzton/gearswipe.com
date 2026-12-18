import { orderNumber } from "./dropship-notifications.ts";
import type { D1Like } from "./license-pool.ts";
import { findStoreProduct } from "./store-catalog.ts";
import {
  getStripeEnv,
  isStripeCheckoutConfigured,
  type StripeEnv,
} from "./stripe-checkout.ts";

/**
 * Read-only Stripe operator panel data (/admin/stripe).
 *
 * Two halves, both evidence-only:
 *
 * 1. Configuration presence. Which Stripe (and Resend) settings exist in
 *    the Worker's environment, read the same way the code that consumes
 *    them reads them (lib/stripe-checkout.ts for Stripe, process.env /
 *    runtime env for RESEND_API_KEY as in lib/email-service.ts). Only
 *    presence and key *kind* (test vs live, from the documented prefix)
 *    are ever derived — a key value or fragment never leaves this module.
 *
 * 2. Commerce recorded by the store itself in D1: dropship orders
 *    (gearswipe_dropship_orders) and digital license orders
 *    (gearswipe_orders), plus the refunds recorded on dropship orders.
 *    Nothing here calls the Stripe API, and nothing is simulated: an
 *    empty table renders as an empty state on the page.
 *
 * The webhook handler (app/api/stripe/webhook/route.ts) refuses every
 * event with 503 while STRIPE_WEBHOOK_SECRET is unset, so "webhook
 * ready" below is exactly "the signing secret is configured". The most
 * recent payment event is the newest payment timestamp the webhook has
 * written onto an order row (paid_at on dropship orders, updated_at on
 * digital orders that reached a paid state) — there is no separate
 * event log table.
 */

export type StripeAdminEnv = StripeEnv & {
  STRIPE_LIVE_MODE?: string;
  RESEND_API_KEY?: string;
};

function readEnvValue(name: string): string | undefined {
  const runtimeEnv = (
    globalThis as typeof globalThis & { __GEARSWIPE_ENV__?: Record<string, unknown> }
  ).__GEARSWIPE_ENV__;
  const value = runtimeEnv?.[name] ?? process.env[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** The panel's view of the environment, read like the consumers read it. */
export function getStripeAdminEnv(): StripeAdminEnv {
  const stripe = getStripeEnv();
  return {
    ...stripe,
    STRIPE_LIVE_MODE: readEnvValue("STRIPE_LIVE_MODE"),
    RESEND_API_KEY: readEnvValue("RESEND_API_KEY"),
  };
}

export type StripeKeyKind = "test" | "live" | "unrecognized";

const TEST_KEY_PREFIX = /^(sk|rk|pk)_test_/;
const LIVE_KEY_PREFIX = /^(sk|rk|pk)_live_/;

/** Key kind from the documented prefix only; never returns any part of the key. */
export function stripeKeyKind(key: string | null | undefined): StripeKeyKind | null {
  if (typeof key !== "string" || !key.trim()) return null;
  const value = key.trim();
  if (TEST_KEY_PREFIX.test(value)) return "test";
  if (LIVE_KEY_PREFIX.test(value)) return "live";
  return "unrecognized";
}

export type StripeMode = "test" | "live" | "live_key_blocked" | "not_configured";

export type StripeConfigSummary = {
  secretKey: { configured: boolean; kind: StripeKeyKind | null };
  publishableKey: { configured: boolean; kind: StripeKeyKind | null };
  webhookSecretConfigured: boolean;
  /** The webhook route 503s every event until the signing secret exists. */
  webhookHandlerReady: boolean;
  liveModeEnabled: boolean;
  /** Whether checkout would accept this configuration (lib/stripe-checkout.ts). */
  checkoutConfigured: boolean;
  mode: StripeMode;
  resendConfigured: boolean;
};

export function summarizeStripeConfig(env: StripeAdminEnv): StripeConfigSummary {
  const secretKind = stripeKeyKind(env.STRIPE_SECRET_KEY);
  const publishableKind = stripeKeyKind(env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY);
  const liveModeEnabled = env.STRIPE_LIVE_MODE?.trim() === "1";
  const checkoutConfigured = isStripeCheckoutConfigured(
    {
      STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY,
      STRIPE_WEBHOOK_SECRET: env.STRIPE_WEBHOOK_SECRET,
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
    },
    liveModeEnabled,
  );

  let mode: StripeMode;
  if (secretKind === "test") mode = "test";
  else if (secretKind === "live") mode = liveModeEnabled ? "live" : "live_key_blocked";
  else mode = "not_configured";

  const webhookSecretConfigured = Boolean(env.STRIPE_WEBHOOK_SECRET?.trim());
  return {
    secretKey: { configured: secretKind !== null, kind: secretKind },
    publishableKey: { configured: publishableKind !== null, kind: publishableKind },
    webhookSecretConfigured,
    webhookHandlerReady: webhookSecretConfigured,
    liveModeEnabled,
    checkoutConfigured,
    mode,
    resendConfigured: Boolean(env.RESEND_API_KEY?.trim()),
  };
}

export type WebhookActivity = "not_configured" | "no_events" | "recent" | "stale";

/** Two weeks without a recorded payment makes a configured webhook "stale". */
export const WEBHOOK_STALE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

export function webhookActivityState(args: {
  webhookHandlerReady: boolean;
  lastPaymentEventAt: number | null;
  now: number;
}): WebhookActivity {
  if (!args.webhookHandlerReady) return "not_configured";
  if (args.lastPaymentEventAt === null) return "no_events";
  return args.now - args.lastPaymentEventAt <= WEBHOOK_STALE_AFTER_MS ? "recent" : "stale";
}

/**
 * D1 timestamps arrive in two shapes: epoch milliseconds (dropship
 * orders) and CURRENT_TIMESTAMP text ("YYYY-MM-DD HH:MM:SS", UTC) on the
 * digital orders table. Normalize both to epoch milliseconds.
 */
export function parseDbTimestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const parsed = Date.parse(
    trimmed.includes("T") ? trimmed : `${trimmed.replace(" ", "T")}Z`,
  );
  return Number.isNaN(parsed) ? null : parsed;
}

export type StripeAdminOrder = {
  lane: "dropship" | "digital";
  id: string;
  /** Buyer-facing order number (GS-XXXXXXXX), same derivation as /admin/orders. */
  label: string;
  productName: string;
  quantity: number | null;
  amountCents: number;
  currency: string | null;
  status: string;
  /** Dropship rows only; digital orders record no livemode. */
  livemode: boolean | null;
  stripeRefundId: string | null;
  disputeStatus: string | null;
  createdAt: number | null;
  paidAt: number | null;
};

export type StripeCommerce = {
  orders: StripeAdminOrder[];
  /** Orders carrying refund evidence (refunded status or a Stripe refund id). */
  refunds: StripeAdminOrder[];
  /** Newest payment timestamp the webhook has written onto any order row. */
  lastPaymentEventAt: number | null;
  counts: { dropship: number; digital: number; refunded: number };
};

type DropshipStripeRow = {
  id: string;
  product_name: string;
  quantity: number;
  amount_cents: number;
  total_cents: number | null;
  currency: string;
  status: string;
  livemode: number;
  stripe_refund_id: string | null;
  dispute_status: string | null;
  created_at: number;
  paid_at: number | null;
};

type DigitalStripeRow = {
  id: string;
  product_id: string;
  amount_cents: number;
  status: string;
  created_at: unknown;
  updated_at: unknown;
};

const DROPSHIP_COLUMNS =
  "id, product_name, quantity, amount_cents, total_cents, currency, status, livemode, stripe_refund_id, dispute_status, created_at, paid_at";

function toDropshipOrder(row: DropshipStripeRow): StripeAdminOrder {
  return {
    lane: "dropship",
    id: row.id,
    label: orderNumber(row),
    productName: row.product_name,
    quantity: row.quantity,
    amountCents: row.total_cents ?? row.amount_cents,
    currency: row.currency,
    status: row.status,
    livemode: row.livemode === 1,
    stripeRefundId: row.stripe_refund_id,
    disputeStatus: row.dispute_status,
    createdAt: parseDbTimestamp(row.created_at),
    paidAt: parseDbTimestamp(row.paid_at),
  };
}

function toDigitalOrder(row: DigitalStripeRow): StripeAdminOrder {
  return {
    lane: "digital",
    id: row.id,
    label: orderNumber(row),
    productName: findStoreProduct(row.product_id)?.name ?? row.product_id,
    quantity: null,
    amountCents: row.amount_cents,
    // Digital orders record no currency; their Checkout sessions are
    // created in USD (buildCheckoutSessionParams in lib/stripe-checkout.ts).
    currency: "usd",
    status: row.status,
    livemode: null,
    stripeRefundId: null,
    disputeStatus: null,
    createdAt: parseDbTimestamp(row.created_at),
    // Digital orders have no paid_at; reaching a paid state is what last
    // updated the row (markOrderPaid / markOrderFulfilled in license-pool).
    paidAt:
      row.status === "paid" || row.status === "fulfilled" || row.status === "fulfillment_failed"
        ? parseDbTimestamp(row.updated_at)
        : null,
  };
}

const DEFAULT_COMMERCE_LIMIT = 50;
const MAX_COMMERCE_LIMIT = 200;

export async function loadStripeCommerce(
  db: D1Like,
  options: { limit?: number } = {},
): Promise<StripeCommerce> {
  const requested = Number.isFinite(options.limit) ? Math.floor(options.limit as number) : DEFAULT_COMMERCE_LIMIT;
  const limit = Math.min(Math.max(requested, 1), MAX_COMMERCE_LIMIT);

  const [dropshipResult, digitalResult, refundResult, dropshipPaid, digitalPaid, dropshipCount, digitalCount, refundCount] =
    await Promise.all([
      db
        .prepare(
          `SELECT ${DROPSHIP_COLUMNS} FROM gearswipe_dropship_orders ORDER BY created_at DESC, id DESC LIMIT ?`,
        )
        .bind(limit)
        .all<DropshipStripeRow>(),
      db
        .prepare(
          "SELECT id, product_id, amount_cents, status, created_at, updated_at FROM gearswipe_orders ORDER BY created_at DESC, id DESC LIMIT ?",
        )
        .bind(limit)
        .all<DigitalStripeRow>(),
      db
        .prepare(
          `SELECT ${DROPSHIP_COLUMNS} FROM gearswipe_dropship_orders WHERE status = 'refunded' OR stripe_refund_id IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT ?`,
        )
        .bind(limit)
        .all<DropshipStripeRow>(),
      db
        .prepare(
          "SELECT MAX(paid_at) AS latest FROM gearswipe_dropship_orders WHERE paid_at IS NOT NULL",
        )
        .first<{ latest: number | null }>(),
      db
        .prepare(
          "SELECT MAX(updated_at) AS latest FROM gearswipe_orders WHERE status IN ('paid', 'fulfilled', 'fulfillment_failed')",
        )
        .first<{ latest: unknown }>(),
      db.prepare("SELECT COUNT(*) AS count FROM gearswipe_dropship_orders").first<{ count: number }>(),
      db.prepare("SELECT COUNT(*) AS count FROM gearswipe_orders").first<{ count: number }>(),
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM gearswipe_dropship_orders WHERE status = 'refunded' OR stripe_refund_id IS NOT NULL",
        )
        .first<{ count: number }>(),
    ]);

  const orders = [
    ...dropshipResult.results.map(toDropshipOrder),
    ...digitalResult.results.map(toDigitalOrder),
  ].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || (a.id < b.id ? 1 : -1));

  const refunds = refundResult.results.map(toDropshipOrder);

  const paymentCandidates = [
    parseDbTimestamp(dropshipPaid?.latest),
    parseDbTimestamp(digitalPaid?.latest),
  ].filter((value): value is number => value !== null);

  return {
    orders: orders.slice(0, limit),
    refunds,
    lastPaymentEventAt: paymentCandidates.length ? Math.max(...paymentCandidates) : null,
    counts: {
      dropship: dropshipCount?.count ?? 0,
      digital: digitalCount?.count ?? 0,
      refunded: refundCount?.count ?? 0,
    },
  };
}
