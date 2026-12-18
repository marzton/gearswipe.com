import type { StoreProduct } from "./store-catalog.ts";

/** One slide of the home page going-live slider (components/launch-slider.tsx). */
export type LaunchSlide = {
  id: string;
  name: string;
  category: string;
  priceLabel: string;
  imageUrl?: string;
};

/**
 * Slides for the going-live campaign: every listed product a shopper can
 * buy now (same gates as /shop), taking one from each category in turn so
 * the first few slides show the whole range.
 */
export function launchSlides(products: ReadonlyArray<StoreProduct>): LaunchSlide[] {
  const buyable = products.filter(
    (product) =>
      product.actionType === "dropship" ||
      (product.actionType === "external" && Boolean(product.externalPurchaseUrl)),
  );
  const byCategory = new Map<string, StoreProduct[]>();
  for (const product of buyable) {
    byCategory.set(product.category, [...(byCategory.get(product.category) ?? []), product]);
  }
  const queues = [...byCategory.keys()].sort((a, b) => a.localeCompare(b)).map((key) =>
    [...(byCategory.get(key) ?? [])].sort((a, b) => (a.priceCents ?? 0) - (b.priceCents ?? 0)),
  );
  const slides: LaunchSlide[] = [];
  while (queues.some((queue) => queue.length > 0)) {
    for (const queue of queues) {
      const product = queue.shift();
      if (product) {
        slides.push({
          id: product.id,
          name: product.name,
          category: product.category,
          priceLabel: product.priceLabel,
          ...(product.imageUrl ? { imageUrl: product.imageUrl } : {}),
        });
      }
    }
  }
  return slides;
}


/**
 * Campaign headline built from the categories on sale, so it stays true as
 * listings change: "Car stereos, car subwoofers and cell signal boosters."
 */
export function launchHeadline(slides: ReadonlyArray<LaunchSlide>): string {
  const categories = [...new Set(slides.map((slide) => slide.category))].map((category, index) =>
    index === 0 ? category : category.charAt(0).toLowerCase() + category.slice(1),
  );
  if (categories.length === 0) return "";
  if (categories.length === 1) return `${categories[0]}.`;
  return `${categories.slice(0, -1).join(", ")} and ${categories[categories.length - 1]}.`;
}
