import type { MetadataRoute } from "next";
import { storeProducts } from "../lib/store-catalog";

const SITE_URL = "https://gearswipe.com";

/**
 * Sitemap for the public storefront: the static public pages plus one
 * entry per public catalog product. Product URLs come from the same
 * `storeProducts` data that /shop/[slug] resolves, so a product appears
 * here exactly when its page is live — preview products are not public
 * and are never listed.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const staticPaths = [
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
  ];

  return [
    ...staticPaths.map((path) => ({
      url: `${SITE_URL}${path}`,
    })),
    ...storeProducts.map((product) => ({
      url: `${SITE_URL}/shop/${product.id}`,
    })),
  ];
}
