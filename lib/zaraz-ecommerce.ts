/**
 * Sales events for Cloudflare Zaraz (GA4, Meta Pixel, TikTok Pixel are set
 * up in the gearswipe.com Zaraz dashboard). Tags stay in Zaraz (Robert,
 * Dec 15: "Keep Zaraz"); this file only hands Zaraz the e-commerce events
 * its tools turn into each platform's add-to-cart and purchase events.
 *
 * Nothing here sends buyer details: no name, email, phone or address,
 * only the order number, items and amounts.
 */

type ZarazEcommerce = (event: string, parameters: Record<string, unknown>) => void;

type Item = { productId: string; productName: string; amountCents: number };

const CURRENCY = "USD";
const TRACKED_PREFIX = "gearswipe-zaraz-order:";

function dollars(cents: number): number {
  return Math.round(cents) / 100;
}

function productParams(item: Item) {
  return {
    product_id: item.productId,
    sku: item.productId,
    name: item.productName,
    price: dollars(item.amountCents),
    quantity: 1,
  };
}

/** Zaraz "Product Added" payload for one item added to the cart. */
export function productAddedPayload(item: Item): Record<string, unknown> {
  return { ...productParams(item), currency: CURRENCY, value: dollars(item.amountCents) };
}

/**
 * Zaraz "Order Completed" payload for a paid order, or null when the order
 * must not be counted as a sale: a Stripe test-mode order, or no order
 * number to deduplicate on.
 */
export function orderCompletedPayload(order: {
  number?: string | null;
  testMode?: boolean;
  amountCents: number;
  productId?: string | null;
  productName: string;
  items?: Item[] | null;
}): Record<string, unknown> | null {
  if (order.testMode || !order.number) return null;
  const items: Item[] = order.items?.length
    ? order.items
    : [{ productId: order.productId ?? order.number, productName: order.productName, amountCents: order.amountCents }];
  return {
    order_id: order.number,
    checkout_id: order.number,
    total: dollars(order.amountCents),
    revenue: dollars(order.amountCents),
    value: dollars(order.amountCents),
    currency: CURRENCY,
    products: items.map(productParams),
  };
}

/** Order statuses that mean the buyer has paid. */
export const PAID_ORDER_STATUSES: ReadonlyArray<string> = ["paid", "ordered_with_supplier", "shipped"];

function zaraz(): ZarazEcommerce | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as unknown as { zaraz?: { ecommerce?: ZarazEcommerce } }).zaraz;
  return typeof candidate?.ecommerce === "function" ? candidate.ecommerce.bind(candidate) : null;
}

function send(event: string, payload: Record<string, unknown>) {
  try {
    zaraz()?.(event, payload);
  } catch {
    // Tracking must never break the shop.
  }
}

export function trackProductAdded(item: Item) {
  send("Product Added", productAddedPayload(item));
}

/**
 * Sends "Order Completed" once per order number in this browser, so a
 * refresh of the success page is not counted as a second sale.
 */
export function trackOrderCompleted(order: Parameters<typeof orderCompletedPayload>[0] & { status: string }) {
  if (!PAID_ORDER_STATUSES.includes(order.status)) return;
  const payload = orderCompletedPayload(order);
  if (!payload) return;
  const key = `${TRACKED_PREFIX}${String(payload.order_id)}`;
  try {
    if (window.localStorage.getItem(key)) return;
    window.localStorage.setItem(key, "1");
  } catch {
    // Storage blocked: send anyway; a duplicate beats a missing sale.
  }
  send("Order Completed", payload);
}
