import type { MetadataRoute } from "next";

export const SITE_URL = "https://gearswipe.com";

/** Public, indexable pages that are not products. */
export const STATIC_SITEMAP_PATHS = [
  "",
  "/shop",
  "/blog",
  "/build/custom-pc",
  "/cart",
  "/rewards",
  "/signup",
  "/accessibility",
  "/legal",
  "/privacy",
  "/terms",
] as const;

/**
 * Builds sitemap entries from the static pages plus one entry per product
 * that /shop shows. Callers pass the same product list /shop and
 * /shop/[slug] resolve (`loadShopProducts`), so a URL is listed exactly
 * when its page is live. Duplicate ids are listed once.
 */
export function buildSitemapEntries(products: ReadonlyArray<{ id: string }>): MetadataRoute.Sitemap {
  const seen = new Set<string>();
  const productEntries: MetadataRoute.Sitemap = [];
  for (const product of products) {
    if (!product.id || seen.has(product.id)) continue;
    seen.add(product.id);
    productEntries.push({ url: `${SITE_URL}/shop/${encodeURIComponent(product.id)}` });
  }

  return [...STATIC_SITEMAP_PATHS.map((path) => ({ url: `${SITE_URL}${path}` })), ...productEntries];
}
