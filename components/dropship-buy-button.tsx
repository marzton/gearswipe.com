"use client";

import Link from "next/link";

import { useDropshipAddToCart } from "./use-dropship-checkout";

/**
 * "Buy now" for a listed dropship item on its /shop/[slug] page. Adds the
 * item to the cart with the orange "added to cart" spray; the shopper pays
 * from the cart. The server re-checks price, stock and eligibility at
 * checkout; this button only asks.
 */
export function DropshipBuyButton({ productId, label }: { productId: string; label: string }) {
  const { busy, inCart, add } = useDropshipAddToCart(productId);

  return (
    <div className="flex flex-col items-end gap-2">
      <button
        type="button"
        disabled={busy}
        aria-disabled={busy}
        onClick={add}
        className="touch-manipulation border border-[#111111] bg-[#111111] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#262626] disabled:opacity-60"
      >
        {label}
      </button>
      {inCart ? (
        <p className="text-xs text-[#111111]">
          In your cart ·{" "}
          <Link href="/cart" className="font-medium underline">
            View cart
          </Link>
        </p>
      ) : null}
      <p className="text-xs text-[#5f5f59]">
        Ships in 3 business days · <a href="/returns" className="underline">30-day returns</a>
      </p>
    </div>
  );
}
