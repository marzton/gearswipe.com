"use client";

import { useState } from "react";

/**
 * The one client path into the dropship Stripe Checkout
 * (app/api/store/dropship-checkout). The inline Buy button and the
 * stay-in-view buy bar on /shop/[slug] both use it, so there is a single
 * checkout flow; the server re-checks price, stock and eligibility.
 */
export function useDropshipCheckout(productId: string) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const start = async () => {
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

  return { busy, message, start };
}
