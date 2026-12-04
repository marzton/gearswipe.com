import Stripe from "stripe";

import {
  claimKeyForOrder,
  countAvailableKeys,
  createOrder,
  attachStripeSession,
  getLicenseKeyById,
  getOrderByStripeSessionId,
  markOrderFulfilled,
  markOrderFulfillmentFailed,
  markOrderPaid,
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
 * TEST MODE ONLY: the secret key must be a Stripe test key. A live key is
 * rejected so this lane can never take a real charge before Robert's
 * go-live decision. Keys come from the runtime environment (Cloudflare
 * secrets / .env), never from source.
 *
 * Required environment variables:
 * - STRIPE_SECRET_KEY (test key, sk_test_... or rk_test_...)
 * - STRIPE_WEBHOOK_SECRET (whsec_...)
 * - NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY (pk_test_..., reserved for the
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

export function assertTestModeSecretKey(secretKey: string): void {
  if (!TEST_KEY_PATTERN.test(secretKey)) {
    throw new StripeCheckoutError(
      "live_key_rejected",
      "Stripe secret key is not a test key. This checkout lane is test-mode only.",
    );
  }
}

/** The minimal Stripe surface this module uses; the real SDK satisfies it. */
export type StripeClientLike = {
  checkout: {
    sessions: {
      create(params: Stripe.Checkout.SessionCreateParams): Promise<{ id: string; url: string | null }>;
    };
  };
  webhooks: {
    constructEvent(payload: string, signature: string, secret: string): Stripe.Event;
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
  assertTestModeSecretKey(secretKey);
  return new Stripe(secretKey) as unknown as StripeClientLike;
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
}): Stripe.Checkout.SessionCreateParams {
  const { product, orderId, origin } = input;
  return {
    mode: "payment",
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
 * Start checkout for one digital product. The pool is checked first: with
 * no available key, no Stripe session is created and the caller surfaces
 * "sold out" instead of taking money that cannot be fulfilled.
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

  const available = await countAvailableKeys(input.db, product.id);
  if (available === 0) {
    throw new StripeCheckoutError("sold_out", `${product.name} is sold out.`);
  }

  const order = await createOrder(input.db, {
    productId: product.id,
    amountCents: product.priceCents ?? 0,
  });

  const session = await input.stripe.checkout.sessions.create(
    buildCheckoutSessionParams({ product, orderId: order.id, origin: input.origin }),
  );
  if (!session.url) throw new Error("Stripe did not return a Checkout URL.");

  await attachStripeSession(input.db, order.id, session.id);
  return { order: { ...order, stripe_session_id: session.id }, sessionId: session.id, url: session.url };
}

export type FulfillmentResult =
  | { status: "fulfilled"; order: StoreOrderRow; keyValue: string }
  | { status: "fulfillment_failed"; order: StoreOrderRow }
  | { status: "order_not_found" };

type CompletedSession = {
  id: string;
  customer_details?: { email?: string | null } | null;
  customer_email?: string | null;
};

/**
 * Fulfill one paid Checkout session. Idempotent: a duplicate webhook for an
 * already-fulfilled order returns the originally delivered key and never
 * claims a second one. When the pool has run dry between payment and
 * delivery, the order is marked fulfillment_failed for operator follow-up
 * instead of failing silently.
 */
export async function fulfillCheckoutSession(
  db: D1Like,
  session: CompletedSession,
): Promise<FulfillmentResult> {
  const order = await getOrderByStripeSessionId(db, session.id);
  if (!order) return { status: "order_not_found" };

  if (order.status === "fulfilled" && order.key_id) {
    const key = await getLicenseKeyById(db, order.key_id);
    if (key) return { status: "fulfilled", order, keyValue: key.key_value };
  }

  const buyerEmail = session.customer_details?.email ?? session.customer_email ?? null;
  await markOrderPaid(db, order.id, buyerEmail);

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

/** Verify a webhook payload with the real Stripe signature scheme. */
export function verifyWebhookEvent(
  stripe: StripeClientLike,
  payload: string,
  signature: string,
  webhookSecret: string,
): Stripe.Event {
  return stripe.webhooks.constructEvent(payload, signature, webhookSecret);
}
