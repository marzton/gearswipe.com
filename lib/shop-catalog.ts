import { countHeldDropshipUnitsByProduct, hasFreshDropshipStockCheck, isDropshipCheckoutEnabled } from "./dropship-checkout.ts";
import { getStripeEnv, isLiveSecretKey, isStripeCheckoutConfigured, isStripeLiveModeEnabled, type StripeEnv } from "./stripe-checkout.ts";
import { inventoryImagePath } from "./inventory-images.ts";
import type { D1Like } from "./license-pool.ts";
import { storeProducts, type StoreProduct } from "./store-catalog.ts";

/**
 * Dynamic /shop catalog: the static `storeProducts` plus every inventory
 * record (migrations 0011 + 0012) that has been taken all the way to the
 * `listed` state by an operator. Nothing reaches the public shop unless
 * every gate below holds for that exact record, so the inventory manager
 * stays the single place where a product is approved and listed:
 *
 * - state = 'listed' (an explicit operator transition, never the importer)
 * - dropship eligibility confirmed by the supplier
 * - an operator-approved selling price, never below MAP
 * - stock on hand greater than zero
 *
 * Listed records with an https `external_purchase_url` render as
 * external-purchase products. Without one they show "Not yet available",
 * unless DROPSHIP_CHECKOUT_ENABLED is "1": then they sell through the
 * dropship Stripe Checkout (lib/dropship-checkout.ts), which re-checks
 * every gate server side. Only a verified dropship item can be added to the cart.
 *
 * Any database problem (no binding, tables not migrated yet) falls back to
 * the static catalog, so /shop never goes down because of this lookup.
 */

export const LISTED_INVENTORY_SQL = `SELECT gs_id, gs_title, source_title, gs_description, category,
       approved_selling_price_cents, external_purchase_url, source_url,
       qty_on_hand, availability_checked_at
  FROM inventory_records
 WHERE state = 'listed'
   AND dropship_eligible = 'confirmed'
   AND approved_selling_price_cents IS NOT NULL
   AND approved_selling_price_cents > 0
   AND qty_on_hand > 0
   AND (map_cents IS NULL OR approved_selling_price_cents >= map_cents)
   AND (dealer_cost_cents IS NULL OR approved_selling_price_cents > dealer_cost_cents)
 ORDER BY COALESCE(gs_title, source_title)`;

export type ListedInventoryRow = {
  gs_id: string;
  gs_title: string | null;
  source_title: string;
  gs_description: string | null;
  category: string | null;
  approved_selling_price_cents: number;
  external_purchase_url: string | null;
  /** The supplier's image URL (Petra feed "IMAGE URL"). */
  source_url?: string | null;
};

const priceFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

function safePurchaseUrl(value: string | null): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function isAmazonHost(url: string): boolean {
  const host = new URL(url).hostname.toLowerCase();
  return host === "amazon.com" || host.endsWith(".amazon.com");
}

type ListedInventoryWithStock = ListedInventoryRow & {
  qty_on_hand: number;
  availability_checked_at: number;
};

export type ListedProductOptions = {
  /** DROPSHIP_CHECKOUT_ENABLED: items with no external link sell through GearSwipe checkout. */
  dropshipCheckout?: boolean;
  now?: number;
  stripeEnv?: StripeEnv;
  liveModeEnabled?: boolean;
};

export function listedRowToStoreProduct(
  row: ListedInventoryRow,
  options: ListedProductOptions = {},
): StoreProduct {
  const externalPurchaseUrl = safePurchaseUrl(row.external_purchase_url);
  const imageUrl = inventoryImagePath(row.gs_id, row.source_url ?? null);
  const sellsHere = !externalPurchaseUrl && options.dropshipCheckout === true;
  return {
    id: row.gs_id,
    name: (row.gs_title ?? "").trim() || row.source_title,
    category: (row.category ?? "").trim() || "Catalog",
    priceLabel: priceFormatter.format(row.approved_selling_price_cents / 100),
    priceCents: row.approved_selling_price_cents,
    description: (row.gs_description ?? "").trim(),
    actionLabel: sellsHere
      ? "Buy now"
      : externalPurchaseUrl && isAmazonHost(externalPurchaseUrl)
        ? "Buy on Amazon"
        : "Buy",
    actionType: sellsHere ? "dropship" : "external",
    badge: "Dropship",
    ...(externalPurchaseUrl ? { externalPurchaseUrl } : {}),
    ...(imageUrl ? { imageUrl, imageUrls: [imageUrl] } : {}),
  };
}

export async function loadListedInventoryProducts(
  db: D1Like | undefined,
  options: ListedProductOptions = { dropshipCheckout: isDropshipCheckoutEnabled() },
): Promise<StoreProduct[]> {
  if (!db) return [];
  try {
    const { results } = await db.prepare(LISTED_INVENTORY_SQL).all<ListedInventoryWithStock>();
    const staticIds = new Set(storeProducts.map((product) => product.id));
    const listed = results.filter(row => !staticIds.has(row.gs_id));
    const now = options.now ?? Date.now();
    const stripeEnv = options.stripeEnv ?? getStripeEnv();
    let holds: ReadonlyMap<string, number> | undefined;
    // This is a readiness check, not a reservation or a provider request.
    if (options.dropshipCheckout && listed.some(row => !row.external_purchase_url?.trim()) &&
        isStripeCheckoutConfigured(stripeEnv, options.liveModeEnabled ?? isStripeLiveModeEnabled()) &&
        stripeEnv.STRIPE_WEBHOOK_SECRET?.trim()) {
      try {
        holds = await countHeldDropshipUnitsByProduct(db, {
          now, livemode: isLiveSecretKey(stripeEnv.STRIPE_SECRET_KEY),
        });
      } catch {
        console.error("Dropship checkout readiness lookup failed; purchase controls unavailable.");
      }
    }
    return listed.map(row => {
      const product = listedRowToStoreProduct(row, options);
      if (product.actionType !== "dropship") return product;
      return {
        ...product,
        checkoutAvailable: Boolean(holds && !row.external_purchase_url?.trim() &&
          hasFreshDropshipStockCheck(row.availability_checked_at, now) &&
          row.qty_on_hand > (holds.get(row.gs_id) ?? 0)),
      };
    });
  } catch (error) {
    console.error("Listed inventory lookup failed; showing the static catalog only.", error);
    return [];
  }
}

/** Every product /shop shows: the static catalog first, then listed inventory. */
export async function loadShopProducts(db: D1Like | undefined): Promise<StoreProduct[]> {
  return [...storeProducts, ...(await loadListedInventoryProducts(db))];
}

/** Resolves a /shop/[slug] page from the static catalog or listed inventory. */
export async function findShopProduct(
  db: D1Like | undefined,
  slug: string,
): Promise<StoreProduct | null> {
  const fromStatic = storeProducts.find((product) => product.id === slug);
  if (fromStatic) return fromStatic;
  const listed = await loadListedInventoryProducts(db);
  return listed.find((product) => product.id === slug) ?? null;
}
