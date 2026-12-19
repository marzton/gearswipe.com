import { SITE_URL } from "./sitemap-entries.ts";
import type { OfferAvailability } from "./product-offer-availability.ts";
import type { StoreProduct } from "./store-catalog.ts";

/**
 * Per-product page data that Google reads from /shop/[slug]: the page
 * title, description and canonical URL, plus schema.org Product markup.
 *
 * Google Merchant Center's website scan and its price and availability
 * checks compare a feed against this markup, and every product page used to
 * share the site-wide title and carry no product data at all.
 *
 * Only facts the page already shows are emitted. An Offer is added only for
 * products sold on GearSwipe itself ("buy" and "dropship"), with a price,
 * and only when checkout availability was verified
 * (lib/product-offer-availability.ts); its availability is then InStock or
 * OutOfStock exactly as checkout would decide. Quote-only products, products
 * sold elsewhere and unverified products get no Offer, so the markup never
 * advertises a price or stock GearSwipe does not stand behind.
 */

export const PRODUCT_DESCRIPTION_MAX = 160;

export function productPagePath(product: Pick<StoreProduct, "id">): string {
  return `/shop/${encodeURIComponent(product.id)}`;
}

export function productPageUrl(product: Pick<StoreProduct, "id">): string {
  return `${SITE_URL}${productPagePath(product)}`;
}

function absoluteUrl(value: string): string {
  return new URL(value, SITE_URL).toString();
}

/** Plain-text summary for the meta description, cut at a word boundary. */
export function productMetaDescription(product: Pick<StoreProduct, "name" | "description">): string {
  const text = product.description.replace(/\s+/g, " ").trim() || product.name;
  if (text.length <= PRODUCT_DESCRIPTION_MAX) return text;
  const cut = text.slice(0, PRODUCT_DESCRIPTION_MAX - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 80 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export function productIsSoldHere(product: Pick<StoreProduct, "actionType" | "priceCents">): boolean {
  return (
    (product.actionType === "buy" || product.actionType === "dropship") &&
    typeof product.priceCents === "number" &&
    product.priceCents > 0
  );
}

export type ProductJsonLd = Record<string, unknown>;

export function productJsonLd(
  product: StoreProduct,
  availability: OfferAvailability | null = null,
): ProductJsonLd {
  const url = productPageUrl(product);
  const data: ProductJsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": `${url}#product`,
    name: product.name,
    sku: product.id,
    url,
    category: product.category,
  };
  const description = product.description.replace(/\s+/g, " ").trim();
  if (description) data.description = description;
  if (product.imageUrl) data.image = [absoluteUrl(product.imageUrl)];
  if (availability && productIsSoldHere(product)) {
    data.offers = {
      "@type": "Offer",
      url,
      priceCurrency: "USD",
      price: ((product.priceCents as number) / 100).toFixed(2),
      availability: `https://schema.org/${availability}`,
    };
  }
  return data;
}

/**
 * Serializes JSON-LD for an inline <script> element. `<` is escaped so text
 * from the catalog can never close the script element early.
 */
export function serializeJsonLd(data: ProductJsonLd): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
