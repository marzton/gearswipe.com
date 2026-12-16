"use client";

import { useState } from "react";

/**
 * "Buy now" for a listed dropship item on its /shop/[slug] page. Starts
 * the dropship Stripe Checkout (app/api/store/dropship-checkout) and
 * sends the buyer to Stripe's hosted page. The server re-checks price,
 * stock and eligibility; this button only asks.
 */
export function DropshipBuyButton({ productId, label }: { productId: string; label: string }) {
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

  return (
    <div className="flex flex-col items-end gap-2">
      <button
        type="button"
        disabled={busy}
        onClick={start}
        className="border border-[#111111] bg-[#111111] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#262626] disabled:opacity-60"
      >
        {busy ? "Starting…" : label}
      </button>
      <p className="text-xs text-[#5f5f59]">
        Ships in 3 business days · <a href="/returns" className="underline">30-day returns</a>
      </p>
      {message ? (
        <p className="text-sm text-[#5f5f59]" role="alert">
          {message}
        </p>
      ) : null}
    </div>
  );
}
