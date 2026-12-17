import type { MetadataRoute } from "next";
import { getRuntimeEnv } from "../db";
import type { D1Like } from "../lib/license-pool";
import { loadShopProducts } from "../lib/shop-catalog";
import { buildSitemapEntries } from "../lib/sitemap-entries";

// Listed inventory lives in D1, which is only bound at request time; a
// build-time sitemap would list the static catalog only.
export const dynamic = "force-dynamic";

/**
 * Sitemap for the public storefront: the static public pages plus one
 * entry per product /shop shows — the static catalog and operator-listed
 * inventory, from the same `loadShopProducts` that /shop/[slug] resolves.
 * Preview products are not public and are never listed. If D1 is
 * unavailable, `loadShopProducts` falls back to the static catalog.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const products = await loadShopProducts(getRuntimeEnv()?.DB as unknown as D1Like | undefined);
  return buildSitemapEntries(products);
}
