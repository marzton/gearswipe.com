"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

type DropshipCheckout = {
  productId: string;
  busy: boolean;
  message: string | null;
  start: () => Promise<void>;
};

const CheckoutContext = createContext<DropshipCheckout | null>(null);

function useCheckoutState(productId: string): DropshipCheckout {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/store/dropship-checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ productId }),
      });
      const data = (await response.json()) as { url?: string; message?: string };
      if (response.ok && data.url) {
        window.location.assign(data.url);
        return;
      }
      setMessage(data.message ?? "Checkout could not be started. Please try again.");
    } catch {
      setMessage("Checkout could not be started. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return { productId, busy, message, start };
}

/**
 * Owns one checkout state for a product page, so the inline Buy button and
 * the stay-in-view buy bar share the in-flight guard and error message: a
 * checkout started from one disables the other until it settles.
 */
export function DropshipCheckoutProvider({
  productId,
  children,
}: {
  productId: string;
  children: ReactNode;
}) {
  const checkout = useCheckoutState(productId);
  return <CheckoutContext.Provider value={checkout}>{children}</CheckoutContext.Provider>;
}

/**
 * The one client path into the dropship Stripe Checkout
 * (app/api/store/dropship-checkout). Inside a DropshipCheckoutProvider for
 * the same product it uses the shared state; otherwise its own. The server
 * re-checks price, stock and eligibility.
 */
export function useDropshipCheckout(productId: string) {
  const shared = useContext(CheckoutContext);
  const own = useCheckoutState(productId);
  const checkout = shared && shared.productId === productId ? shared : own;
  return { busy: checkout.busy, message: checkout.message, start: checkout.start };
}
