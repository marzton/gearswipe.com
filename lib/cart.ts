import { findStoreProduct } from "./store-catalog.ts";

export const CART_STORAGE_KEY = "gearswipe-cart-v1";

export type CartEntry = {
  productId: string;
  quantity: number;
  /**
   * "dropship" marks a listed supplier item (an inventory gs_id, not a
   * static catalog product). Its name and price are a display snapshot
   * taken when it was added; checkout always re-reads both from the
   * database, so a stale snapshot can never change what is charged.
   */
  kind?: "dropship";
  name?: string;
  priceSnapshotCents?: number;
};

export type CartLine = CartEntry & {
  name: string;
  category: string;
  priceLabel: string;
  priceCents: number | null;
  description: string;
  lineTotalCents: number | null;
  actionType: "buy" | "quote" | "dropship";
};

export type CartSummary = {
  subtotalCents: number;
  itemCount: number;
  fixedLineCount: number;
  quoteLineCount: number;
  dropshipLineCount: number;
  lines: CartLine[];
};

function normalizeQuantity(quantity: number) {
  if (!Number.isFinite(quantity) || quantity < 1) return 1;
  return Math.min(99, Math.floor(quantity));
}

export function readCart(): CartEntry[] {
  if (typeof window === "undefined") return [];

  try {
    const raw = window.localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as CartEntry[];
    if (!Array.isArray(parsed)) return [];

    return parsed
      .map((item): CartEntry => {
        const productId = String(item.productId || "");
        if (item.kind === "dropship") {
          const priceCents = Number(item.priceSnapshotCents);
          return {
            productId,
            // One unit per supplier item: each checkout reserves one unit.
            quantity: 1,
            kind: "dropship",
            name: typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 200) : productId,
            priceSnapshotCents: Number.isInteger(priceCents) && priceCents > 0 ? priceCents : undefined,
          };
        }
        return { productId, quantity: normalizeQuantity(Number(item.quantity)) };
      })
      .filter((item) => item.productId);
  } catch {
    return [];
  }
}

export function writeCart(entries: CartEntry[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(entries));
  window.dispatchEvent(new CustomEvent("gearswipe-cart-changed"));
}

export function addToCart(productId: string, quantity = 1) {
  // External-purchase products are never carted: they are bought at the
  // external listing (or not yet available), never through GearSwipe
  // checkout or the checkout-request flow.
  const product = findStoreProduct(productId);
  if (product?.actionType === "external" || product?.actionType === "dropship") return;

  const current = readCart();
  const nextQuantity = normalizeQuantity(quantity);
  const existing = current.find((item) => item.productId === productId);

  if (existing) {
    existing.quantity = normalizeQuantity(existing.quantity + nextQuantity);
    writeCart([...current]);
    return;
  }

  writeCart([...current, { productId, quantity: nextQuantity }]);
}

/**
 * Add a listed supplier (dropship) item to the cart, one unit. Returns
 * "already" when it is in the cart, so the page can say so instead of
 * adding a second unit.
 */
export function addDropshipToCart(item: {
  productId: string;
  name: string;
  priceCents: number;
}): "added" | "already" {
  const current = readCart();
  if (current.some((entry) => entry.productId === item.productId)) return "already";
  writeCart([
    ...current,
    {
      productId: item.productId,
      quantity: 1,
      kind: "dropship",
      name: item.name,
      priceSnapshotCents: item.priceCents,
    },
  ]);
  return "added";
}

export function setCartQuantity(productId: string, quantity: number) {
  const current = readCart();
  const normalized = normalizeQuantity(quantity);
  const next = current
    .map((item) =>
      item.productId === productId && item.kind !== "dropship" ? { ...item, quantity: normalized } : item,
    )
    .filter(Boolean);

  writeCart(next);
}

export function removeFromCart(productId: string) {
  writeCart(readCart().filter((item) => item.productId !== productId));
}

export function clearCart() {
  writeCart([]);
}

export function getCartCount(entries: CartEntry[] = readCart()) {
  return entries.reduce((sum, item) => sum + normalizeQuantity(item.quantity), 0);
}

export function summarizeCart(entries: CartEntry[]): CartSummary {
  const lines = entries
    .map((entry) => {
      if (entry.kind === "dropship") {
        const priceCents = typeof entry.priceSnapshotCents === "number" ? entry.priceSnapshotCents : null;
        return {
          productId: entry.productId,
          quantity: 1,
          name: entry.name ?? entry.productId,
          category: "Gear",
          priceLabel: priceCents === null ? "Price at checkout" : formatMoney(priceCents),
          priceCents,
          description: "",
          lineTotalCents: priceCents,
          actionType: "dropship",
        } satisfies CartLine;
      }
      const product = findStoreProduct(entry.productId);
      if (!product) return null;
      // External-purchase products never appear as cart lines, even if a
      // stale or hand-edited cart entry names one.
      if (product.actionType !== "buy" && product.actionType !== "quote") return null;

      const quantity = normalizeQuantity(entry.quantity);
      const lineTotalCents =
        typeof product.priceCents === "number" ? product.priceCents * quantity : null;

      return {
        productId: product.id,
        quantity,
        name: product.name,
        category: product.category,
        priceLabel: product.priceLabel,
        priceCents: product.priceCents,
        description: product.description,
        lineTotalCents,
        actionType: product.actionType as CartLine["actionType"],
      } satisfies CartLine;
    })
    .filter((item): item is CartLine => item !== null);

  return {
    lines,
    itemCount: lines.reduce((sum, item) => sum + item.quantity, 0),
    fixedLineCount: lines.filter((item) => item.priceCents !== null).length,
    quoteLineCount: lines.filter((item) => item.actionType === "quote").length,
    dropshipLineCount: lines.filter((item) => item.actionType === "dropship").length,
    subtotalCents: lines.reduce((sum, item) => sum + (item.lineTotalCents ?? 0), 0),
  };
}

export function formatMoney(cents: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

