import type { MetadataRoute } from "next";

const SITE_URL = "https://gearswipe.com";

/**
 * Crawl rules for the public storefront. The shop, catalog, and content
 * pages are open to crawlers; the operator surface (/admin) and the API
 * routes are not crawl targets. The Medusa pilot under /products carries
 * its own page-level noindex and is intentionally not advertised here.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/admin/", "/api/"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
