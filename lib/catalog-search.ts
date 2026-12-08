import { storeProducts, type StoreProduct } from "./store-catalog.ts";

/**
 * One catalog search hit, shaped for cross-worker consumers (gs-api).
 * Only fields that exist on StoreProduct are exposed; the storefront
 * path is the shared /store page because the catalog defines no
 * per-product URLs.
 */
export type CatalogSearchResult = {
  id: string;
  name: string;
  description: string;
  priceCents: number | null;
  url: string;
};

export function toCatalogSearchResult(product: StoreProduct): CatalogSearchResult {
  return {
    id: product.id,
    name: product.name,
    description: product.description,
    priceCents: product.priceCents,
    url: "/store",
  };
}

/**
 * Case-insensitive substring search over the hardcoded store catalog.
 * Matches against id, name, and description. An empty (or whitespace-only)
 * query returns the full catalog.
 */
export function searchCatalog(query: string): CatalogSearchResult[] {
  const q = query.trim().toLowerCase();
  const matches =
    q === ""
      ? storeProducts
      : storeProducts.filter((product) =>
          [product.id, product.name, product.description].some((field) =>
            field.toLowerCase().includes(q),
          ),
        );
  return matches.map(toCatalogSearchResult);
}
