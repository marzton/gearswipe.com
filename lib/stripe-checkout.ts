import Stripe from "stripe";

import { GEARSWIPE_STATEMENT_DESCRIPTOR_SUFFIX } from "./statement-descriptor.ts";

import {
  claimKeyForOrder,
  createOrderWithReservation,
  attachStripeSession,
  getLicenseKeyById,
  getLicenseKeyByOrderId,
  getOrderById,
  getOrderByStripeSessionId,
  markOrderExpired,
  markOrderFulfilled,
  markOrderFulfillmentFailed,
  markOrderPaid,
  reservationCutoff,
  type D1Like,
  type StoreOrderRow,
} from "./license-pool.ts";
import {
  findStoreProduct,
  isStripeCheckoutProductId,
  type StoreProduct,
} from "./store-catalog.ts";

/**
 * Stripe Checkout for the two instant-delivery digital products.
 *
 * Test mode by default: a live key is rejected unless STRIPE_LIVE_MODE is
 * exactly "1" (Robert's go-live switch), so a key alone can never start
 * real charges. Keys come from the runtime environment (Cloudflare
 * secrets / .env), never from source.
 *
 * Required environment variables:
 * - STRIPE_SECRET_KEY (sk_test_... / rk_test_...; a live sk_live_... /
 *   rk_live_... key is accepted only while STRIPE_LIVE_MODE is "1")
 * - STRIPE_WEBHOOK_SECRET (whsec_...)
 * - NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY (pk_test_..., or pk_live_... in live mode; reserved for the
 *   storefront; the hosted Checkout redirect does not need it yet)
 */

export type StripeEnv = {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?: string;
};

export function getStripeEnv(): StripeEnv {
  const runtimeEnv = (
    globalThis as typeof globalThis & { __GEARSWIPE_ENV__?: Record<string, unknown> }
  ).__GEARSWIPE_ENV__;
  const read = (name: keyof StripeEnv): string | undefined => {
    const value = runtimeEnv?.[name] ?? process.env[name];
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  };
  return {
    STRIPE_SECRET_KEY: read("STRIPE_SECRET_KEY"),
    STRIPE_WEBHOOK_SECRET: read("STRIPE_WEBHOOK_SECRET"),
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: read("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"),
  };
}

export class StripeCheckoutError extends Error {
  readonly code:
    | "stripe_not_configured"
    | "live_key_rejected"
    | "unknown_product"
    | "product_not_eligible"
    | "sold_out";

  constructor(code: StripeCheckoutError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

const TEST_KEY_PATTERN = /^(sk|rk)_test_/;
const LIVE_KEY_PATTERN = /^(sk|rk)_live_/;

/**
 * Live payments are a deliberate, separate switch: STRIPE_LIVE_MODE must be
 * exactly "1" before a live key is accepted. Without it, only test keys work,
 * so adding a live key alone can never start taking real money.
 */
export function isStripeLiveModeEnabled(): boolean {
  const runtimeEnv = (
    globalThis as typeof globalThis & { __GEARSWIPE_ENV__?: Record<string, unknown> }
  ).__GEARSWIPE_ENV__;
  const value = runtimeEnv?.STRIPE_LIVE_MODE ?? process.env.STRIPE_LIVE_MODE;
  return typeof value === "string" && value.trim() === "1";
}

/**
 * Stripe Tax at checkout: on only when STRIPE_TAX_ENABLED is exactly "1".
 * Turn it on after the Stripe account's tax settings (head office address)
 * and at least one tax registration are in place, or Checkout refuses it.
 */
export function isStripeTaxEnabled(): boolean {
  const runtimeEnv = (
    globalThis as typeof globalThis & { __GEARSWIPE_ENV__?: Record<string, unknown> }
  ).__GEARSWIPE_ENV__;
  const value = runtimeEnv?.STRIPE_TAX_ENABLED ?? process.env.STRIPE_TAX_ENABLED;
  return typeof value === "string" && value.trim() === "1";
}

/** True for a live secret or restricted key (sk_live_ / rk_live_). */
export function isLiveSecretKey(secretKey: string | null | undefined): boolean {
  return typeof secretKey === "string" && LIVE_KEY_PATTERN.test(secretKey.trim());
}

export function assertTestModeSecretKey(
  secretKey: string,
  options: { allowLive?: boolean } = {},
): void {
  if (TEST_KEY_PATTERN.test(secretKey)) return;
  if (options.allowLive === true && LIVE_KEY_PATTERN.test(secretKey)) return;
  throw new StripeCheckoutError(
    "live_key_rejected",
    options.allowLive
      ? "Stripe secret key is not a recognized test or live key."
      : "Stripe secret key is not a test key, and live mode is off (STRIPE_LIVE_MODE).",
  );
}

/**
 * Whether createStripeClient would accept this configuration: a secret key
 * is set, and it is a test key, or a live key while STRIPE_LIVE_MODE is on.
 * Lets read-only callers (such as product markup) tell, without creating a
 * client, that checkout would be refused before a session is made.
 */
export function isStripeCheckoutConfigured(
  env: StripeEnv = getStripeEnv(),
  liveModeEnabled: boolean = isStripeLiveModeEnabled(),
): boolean {
  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) return false;
  return TEST_KEY_PATTERN.test(secretKey) || (liveModeEnabled && LIVE_KEY_PATTERN.test(secretKey));
}

/** The minimal Stripe surface this module uses; the real SDK satisfies it. */
export type StripeClientLike = {
  checkout: {
    sessions: {
      create(
        params: Stripe.Checkout.SessionCreateParams,
      ): Promise<{ id: string; url: string | null; livemode?: boolean }>;
      expire?(sessionId: string): Promise<unknown>;
    };
  };
  webhooks: {
    constructEventAsync(payload: string, signature: string, secret: string): Promise<Stripe.Event>;
  };
};

export function createStripeClient(env: StripeEnv = getStripeEnv()): StripeClientLike {
  const secretKey = env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    throw new StripeCheckoutError(
      "stripe_not_configured",
      "STRIPE_SECRET_KEY is not configured.",
    );
  }
  assertTestModeSecretKey(secretKey, { allowLive: isStripeLiveModeEnabled() });
  // Both API routes run on the Cloudflare Edge runtime, which has Fetch
  // and Web Crypto but no Node HTTP stack or Node crypto. Stripe's
  // Cloudflare guidance: the Fetch HTTP client for API calls and the
  // SubtleCrypto provider (with constructEventAsync) for webhook
  // signature verification.
  const stripe = new Stripe(secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
  });
  const cryptoProvider = Stripe.createSubtleCryptoProvider();
  return {
    checkout: {
      sessions: {
        create: (params) => stripe.checkout.sessions.create(params),
        expire: (sessionId) => stripe.checkout.sessions.expire(sessionId),
      },
    },
    webhooks: {
      constructEventAsync: (payload, signature, secret) =>
        stripe.webhooks.constructEventAsync(payload, signature, secret, undefined, cryptoProvider),
    },
  };
}

export function isStripeCheckoutProduct(
  product: StoreProduct | null,
): product is StoreProduct {
  return (
    product !== null &&
    product.actionType === "buy" &&
    typeof product.priceCents === "number" &&
    isStripeCheckoutProductId(product.id)
  );
}

export function buildCheckoutSessionParams(input: {
  product: StoreProduct;
  orderId: string;
  origin: string;
  /** Unix seconds; the session (and its key reservation) ends here. */
  sessionExpiresAt?: number;
}): Stripe.Checkout.SessionCreateParams {
  const { product, orderId, origin } = input;
  return {
    mode: "payment",
    // No coupon or promotion code box: the price is the catalog price.
    allow_promotion_codes: false,
    ...(input.sessionExpiresAt ? { expires_at: input.sessionExpiresAt } : {}),
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: product.priceCents ?? 0,
          product_data: {
            name: product.name,
            description: product.description,
          },
        },
      },
    ],
    metadata: {
      gearswipe_order_id: orderId,
      gearswipe_product_id: product.id,
    },
    // Card statements read "GOLDSHORE* GEARSWIPE" (see statement-descriptor.ts).
    payment_intent_data: { statement_descriptor_suffix: GEARSWIPE_STATEMENT_DESCRIPTOR_SUFFIX },
    success_url: `${origin}/store/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/store`,
  };
}

export type CheckoutSessionResult = {
  order: StoreOrderRow;
  sessionId: string;
  url: string;
};

/**
 * How long a Checkout session stays payable. Stripe's minimum is 30
 * minutes; the key reservation outlives the session by a few minutes so
 * a payment made at the deadline still finds its key held while the
 * webhook is in flight.
 */
export const CHECKOUT_SESSION_TTL_MINUTES = 30;
export const CHECKOUT_RESERVATION_TTL_MINUTES = 35;

async function expireStripeSessionQuietly(
  stripe: StripeClientLike,
  sessionId: string,
): Promise<void> {
  try {
    await stripe.checkout.sessions.expire?.(sessionId);
  } catch (error) {
    console.error("Failed to expire orphaned Stripe session:", sessionId, error);
  }
}

/**
 * Start checkout for one digital product. The order row is created first
 * through a conditional insert that reserves a key atomically: with no
 * unreserved key, no order and no Stripe session are created and the
 * caller surfaces "sold out" instead of taking money that cannot be
 * fulfilled. The session is bound to the order before its URL is handed
 * out; if the bind fails, the session is expired again so no payable URL
 * can outlive its order.
 */
export async function createCheckoutSessionForProduct(input: {
  db: D1Like;
  stripe: StripeClientLike;
  productId: string;
  origin: string;
}): Promise<CheckoutSessionResult> {
  const product = findStoreProduct(input.productId);
  if (!product) {
    throw new StripeCheckoutError("unknown_product", `Unknown product: ${input.productId}`);
  }
  if (!isStripeCheckoutProduct(product)) {
    throw new StripeCheckoutError(
      "product_not_eligible",
      `Product ${input.productId} is not sold through Stripe Checkout.`,
    );
  }

  const order = await createOrderWithReservation(input.db, {
    productId: product.id,
    amountCents: product.priceCents ?? 0,
    reservedAfter: reservationCutoff(CHECKOUT_RESERVATION_TTL_MINUTES),
  });
  if (!order) {
    throw new StripeCheckoutError("sold_out", `${product.name} is sold out.`);
  }

  let session: { id: string; url: string | null };
  try {
    session = await input.stripe.checkout.sessions.create(
      buildCheckoutSessionParams({
        product,
        orderId: order.id,
        origin: input.origin,
        sessionExpiresAt:
          Math.ceil(Date.now() / 1000) + CHECKOUT_SESSION_TTL_MINUTES * 60 + 60,
      })
    );
  } catch (error) {
    // No session exists; release the reservation immediately.
    await markOrderExpired(input.db, order.id);
    throw error;
  }
  if (!session.url) {
    await expireStripeSessionQuietly(input.stripe, session.id);
    await markOrderExpired(input.db, order.id);
    throw new Error("Stripe did not return a Checkout URL.");
  }

  const attached = await attachStripeSession(input.db, order.id, session.id);
  if (attached === 0) {
    // The session exists at Stripe but could not be bound to the order;
    // a payment on it could never be matched by the webhook. Kill the
    // payable URL and release the reservation instead of returning it.
    await expireStripeSessionQuietly(input.stripe, session.id);
    await markOrderExpired(input.db, order.id);
    throw new Error(
      `Failed to bind Stripe session ${session.id} to order ${order.id}.`,
    );
  }

  return { order: { ...order, stripe_session_id: session.id }, sessionId: session.id, url: session.url };
}

export type FulfillmentResult =
  | { status: "fulfilled"; order: StoreOrderRow; keyValue: string }
  | { status: "fulfillment_failed"; order: StoreOrderRow }
  | { status: "awaiting_payment"; order: StoreOrderRow }
  | { status: "order_not_found" };

type CompletedSession = {
  id: string;
  payment_status?: string | null;
  metadata?: { gearswipe_order_id?: string | null } | null;
  customer_details?: { email?: string | null } | null;
  customer_email?: string | null;
};

/**
 * Resolve the order for a session. Primary key is the session binding;
 * if that is missing (the bind write was lost after Stripe issued the
 * session), fall back to the order id carried in the session metadata
 * and bind the session now — the durable reconciliation path that keeps
 * a paid session deliverable instead of an acknowledged miss.
 */
async function resolveOrderForSession(
  db: D1Like,
  session: CompletedSession,
): Promise<StoreOrderRow | null> {
  const bound = await getOrderByStripeSessionId(db, session.id);
  if (bound) return bound;

  const metadataOrderId = session.metadata?.gearswipe_order_id;
  if (!metadataOrderId) return null;

  const candidate = await getOrderById(db, metadataOrderId);
  if (!candidate) return null;
  if (candidate.stripe_session_id === session.id) return candidate;
  if (candidate.stripe_session_id) return null; // bound to another session

  const attached = await attachStripeSession(db, candidate.id, session.id);
  if (attached === 0) return null;
  return { ...candidate, stripe_session_id: session.id };
}

/**
 * Fulfill one paid Checkout session. Idempotent: a duplicate webhook for
 * an already-fulfilled order returns the originally delivered key and
 * never claims a second one; a delivery retried after a crash between
 * claiming and marking fulfillment recovers the order's existing
 * allocation instead of consuming another key. Delivery is gated on the
 * session actually being paid — checkout.session.completed can arrive
 * with payment_status "unpaid" for delayed payment methods, in which
 * case nothing is delivered and the later async_payment_succeeded event
 * performs the delivery. When the pool has run dry between payment and
 * delivery, the order is marked fulfillment_failed for operator follow-up
 * instead of failing silently.
 */
export async function fulfillCheckoutSession(
  db: D1Like,
  session: CompletedSession,
): Promise<FulfillmentResult> {
  const order = await resolveOrderForSession(db, session);
  if (!order) return { status: "order_not_found" };

  if (order.status === "fulfilled" && order.key_id) {
    const key = await getLicenseKeyById(db, order.key_id);
    if (key) return { status: "fulfilled", order, keyValue: key.key_value };
  }

if (
  session.payment_status !== "paid" &&
  session.payment_status !== "no_payment_required"
) {
  return { status: "awaiting_payment", order };
}

  const buyerEmail = session.customer_details?.email ?? session.customer_email ?? null;
  await markOrderPaid(db, order.id, buyerEmail);

  const existing = await getLicenseKeyByOrderId(db, order.id);
  if (existing) {
    await markOrderFulfilled(db, order.id, existing.id);
    return {
      status: "fulfilled",
      order: { ...order, status: "fulfilled", key_id: existing.id },
      keyValue: existing.key_value,
    };
  }

  const claimed = await claimKeyForOrder(db, order.id, order.product_id);
  if (!claimed) {
    await markOrderFulfillmentFailed(db, order.id);
    return { status: "fulfillment_failed", order: { ...order, status: "fulfillment_failed" } };
  }

  await markOrderFulfilled(db, order.id, claimed.id);
  return {
    status: "fulfilled",
    order: { ...order, status: "fulfilled", key_id: claimed.id },
    keyValue: claimed.key_value,
  };
}

/**
 * A session ended without payment (async payment failed, or the session
 * expired): release the order's key reservation so the key can be sold
 * to someone else. Returns true when an order was found for the session.
 */
export async function expireOrderForUnpaidSession(
  db: D1Like,
  session: CompletedSession,
): Promise<boolean> {
  const order = await resolveOrderForSession(db, session);
  if (!order) return false;
  await markOrderExpired(db, order.id);
  return true;
}

/**
 * Verify a webhook payload with the real Stripe signature scheme. Async:
 * the Edge runtime has no Node crypto, so verification goes through
 * Stripe's SubtleCrypto (Web Crypto) provider via constructEventAsync.
 */
/**
 * Verify a webhook signature with only the endpoint's signing secret.
 * No API key is needed, so the webhook keeps answering Stripe (and Stripe
 * keeps the endpoint enabled) even while live mode is switched off and the
 * secret key would be refused for API calls.
 */
export async function verifyStripeWebhookSignature(
  payload: string,
  signature: string,
  webhookSecret: string,
): Promise<Stripe.Event> {
  return Stripe.webhooks.constructEventAsync(
    payload,
    signature,
    webhookSecret,
    undefined,
    Stripe.createSubtleCryptoProvider(),
  );
}

export async function verifyWebhookEvent(
  stripe: StripeClientLike,
  payload: string,
  signature: string,
  webhookSecret: string,
): Promise<Stripe.Event> {
  return stripe.webhooks.constructEventAsync(payload, signature, webhookSecret);
}
