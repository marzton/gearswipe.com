import { isStripeCheckoutProductId, type StoreProduct } from "./store-catalog.ts";

/**
 * License-key products (Windows 11 Pro Key, Antivirus Suite) stay hidden
 * until the live key pool has a deliverable key (Robert, Dec 15, 2026).
 * /shop already hid their cards; their /shop/<id> pages and sitemap
 * entries stayed public, so search engines and direct links still reached
 * them. This applies the same rule to the page and the sitemap.
 */
export function isKeyDeliveryProduct(product: Pick<StoreProduct, "id" | "actionType">): boolean {
  return product.actionType === "buy" && isStripeCheckoutProductId(product.id);
}

/**
 * Whether a product may be shown publicly, given its offer availability
 * (lib/product-offer-availability.ts). Every non-key product is shown. A key
 * product is shown only when a key is in stock; "unknown" (null) hides it,
 * so a failed lookup never re-publishes the page.
 */
export function isPubliclyVisible(
  product: Pick<StoreProduct, "id" | "actionType">,
  availability: "InStock" | "OutOfStock" | null,
): boolean {
  if (!isKeyDeliveryProduct(product)) return true;
  return availability === "InStock";
}
