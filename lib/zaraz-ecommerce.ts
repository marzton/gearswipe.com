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

/** Hands one event to Zaraz. True only when zaraz.ecommerce was called. */
function send(event: string, payload: Record<string, unknown>): boolean {
  const ecommerce = zaraz();
  if (!ecommerce) return false;
  try {
    ecommerce(event, payload);
    return true;
  } catch {
    // Tracking must never break the shop.
    return false;
  }
}

export function trackProductAdded(item: Item) {
  send("Product Added", productAddedPayload(item));
}

function readMarker(key: string): boolean {
  try {
    return Boolean(window.localStorage.getItem(key));
  } catch {
    return false;
  }
}

function writeMarker(key: string) {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    // Storage blocked: a refresh may count the sale again; a duplicate
    // beats a missing sale.
  }
}

/**
 * Sends "Order Completed" once per order number in this browser, so a
 * refresh of the success page is not counted as a second sale. The
 * once-only marker is written only after Zaraz took the event: if Zaraz
 * hasn't loaded yet, this waits for it (up to `waitMs`), and if it never
 * loads, nothing is marked, so a later visit still sends the sale.
 * Resolves true when the event was handed to Zaraz.
 */
export async function trackOrderCompleted(
  order: Parameters<typeof orderCompletedPayload>[0] & { status: string },
  options: { waitMs?: number; stepMs?: number } = {},
): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (!PAID_ORDER_STATUSES.includes(order.status)) return false;
  const payload = orderCompletedPayload(order);
  if (!payload) return false;
  const key = `${TRACKED_PREFIX}${String(payload.order_id)}`;
  if (readMarker(key)) return false;

  const waitMs = options.waitMs ?? 10_000;
  const stepMs = options.stepMs ?? 250;
  for (let waited = 0; !zaraz() && waited < waitMs; waited += stepMs) {
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  // Another tab may have sent it while this one waited.
  if (readMarker(key)) return false;
  if (!send("Order Completed", payload)) return false;
  writeMarker(key);
  return true;
}
