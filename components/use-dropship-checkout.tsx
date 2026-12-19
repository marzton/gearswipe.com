"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { addDropshipToCart, readCart } from "../lib/cart";
import { trackProductAdded } from "../lib/zaraz-ecommerce";
import { showCartSpray } from "./cart-spray";

type DropshipAddToCart = {
  productId: string;
  /** True from the tap until the "added to cart" spray has faded out. */
  busy: boolean;
  /** Whether this item is in the cart now. */
  inCart: boolean;
  add: () => Promise<void>;
};

const AddToCartContext = createContext<DropshipAddToCart | null>(null);

const FALLBACK_ERROR = "Couldn't add this item. Please try again.";

function useAddToCartState(productId: string): DropshipAddToCart {
  const [busy, setBusy] = useState(false);
  const [inCart, setInCart] = useState(false);
  // A ref, not state: a second tap that lands before React re-renders
  // still sees the lock, so one tap is one add.
  const locked = useRef(false);

  useEffect(() => {
    const sync = () => setInCart(readCart().some((entry) => entry.productId === productId));
    sync();
    window.addEventListener("gearswipe-cart-changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("gearswipe-cart-changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, [productId]);

  const add = async () => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);

    let text = FALLBACK_ERROR;
    let tone: "added" | "error" = "error";
    try {
      // The server checks the listing, stock freshness and units left (and
      // gives the current name and price). Nothing is reserved here.
      const response = await fetch(
        `/api/store/dropship-availability?productId=${encodeURIComponent(productId)}`,
        { cache: "no-store" },
      );
      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        name?: unknown;
        priceCents?: unknown;
        message?: unknown;
      } | null;
      if (
        response.ok &&
        data?.ok &&
        typeof data.name === "string" &&
        typeof data.priceCents === "number" &&
        Number.isInteger(data.priceCents)
      ) {
        const result = addDropshipToCart({ productId, name: data.name, priceCents: data.priceCents });
        if (result !== "already") {
          trackProductAdded({ productId, productName: data.name, amountCents: data.priceCents });
        }
        text = result === "already" ? `${data.name} is already in your cart` : `${data.name} added to cart`;
        tone = "added";
      } else if (typeof data?.message === "string" && data.message) {
        text = data.message;
      }
    } catch {
      // Network error: the fallback message stands.
    }

    const ms = showCartSpray({ text, tone });
    window.setTimeout(() => {
      locked.current = false;
      setBusy(false);
    }, ms);
  };

  return { productId, busy, inCart, add };
}

/**
 * Owns one add-to-cart state for a product page, so the inline Buy button
 * and the stay-in-view buy bar share the lock: a tap on either locks both
 * until the spray has faded.
 */
export function DropshipCartProvider({ productId, children }: { productId: string; children: ReactNode }) {
  const state = useAddToCartState(productId);
  return <AddToCartContext.Provider value={state}>{children}</AddToCartContext.Provider>;
}

/**
 * Buy now for a listed dropship item: adds it to the cart and shows the
 * "[item] added to cart" spray. Inside a DropshipCartProvider for the same
 * product it shares that state; otherwise it has its own.
 */
export function useDropshipAddToCart(productId: string) {
  const shared = useContext(AddToCartContext);
  const own = useAddToCartState(productId);
  const state = shared && shared.productId === productId ? shared : own;
  return { busy: state.busy, inCart: state.inCart, add: state.add };
}

/**
 * Start the dropship Stripe Checkout (app/api/store/dropship-checkout) for
 * one item, or for every gear item in the cart as one payment. The server re-checks price, stock and
 * eligibility and reserves the unit; this only asks.
 */
export async function startDropshipCheckout(
  productId: string | string[],
  options: { returnTo?: "cart" | "product" } = {},
): Promise<{ url: string } | { message: string; productId?: string | null }> {
  try {
    const response = await fetch("/api/store/dropship-checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        Array.isArray(productId)
          ? { productIds: productId }
          : { productId, returnTo: options.returnTo ?? "product" },
      ),
    });
    const data = (await response.json().catch(() => null)) as {
      url?: string;
      message?: string;
      productId?: string | null;
    } | null;
    if (response.ok && data?.url) return { url: data.url };
    return {
      message: data?.message ?? "Checkout could not be started. Please try again.",
      productId: data?.productId ?? null,
    };
  } catch {
    return { message: "Checkout could not be started. Please try again." };
  }
}
