"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { StoreProductAction } from "../lib/store-catalog";
import { useDropshipCheckout } from "./use-dropship-checkout";

type StickyBuyBarProps = {
  /** id of the page's inline Buy action; the bar hides once it is fully visible above the bar. */
  targetId: string;
  productId: string;
  name: string;
  priceLabel: string;
  actionLabel: string;
  actionType: StoreProductAction;
  externalPurchaseUrl?: string;
};

const buttonClass =
  "shrink-0 border border-[#111111] bg-[#111111] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#262626] disabled:opacity-60";

function DropshipBarButton({ productId, label }: { productId: string; label: string }) {
  const { busy, message, start } = useDropshipCheckout(productId);
  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <button type="button" disabled={busy} onClick={start} className={buttonClass}>
        {busy ? "Starting…" : label}
      </button>
      {message ? (
        // The inline button's message is the one live region, so screen
        // readers hear a checkout error once.
        <p className="max-w-[14rem] text-right text-xs text-[#5f5f59]">
          {message}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Stay-in-view buy bar for /shop/[slug] (idea from Google's Gemini Supply
 * sample store). While a shopper reads the description and specs, the
 * product name, price and Buy button stay pinned to the bottom of the
 * screen. It hides once the page's own Buy action is fully in view above
 * it, and stays hidden below it, so there is never a second Buy button on
 * screen. It starts the same checkout as the inline button.
 */
export function StickyBuyBar({
  targetId,
  productId,
  name,
  priceLabel,
  actionLabel,
  actionType,
  externalPurchaseUrl,
}: StickyBuyBarProps) {
  const [visible, setVisible] = useState(false);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const target = document.getElementById(targetId);
    if (!target || typeof IntersectionObserver === "undefined") return;
    // The inline action counts as reached only once all of it sits above
    // the bar, so the bar never hides while that Buy button is still
    // under it or below the fold.
    const barHeight = bar.current?.offsetHeight ?? 0;
    const observer = new IntersectionObserver(
      ([entry]) => {
        setVisible(!entry.isIntersecting && entry.boundingClientRect.top > 0);
      },
      { rootMargin: `0px 0px -${barHeight}px 0px`, threshold: 1 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [targetId]);

  let action: ReactNode = null;
  if (actionType === "dropship") {
    action = <DropshipBarButton productId={productId} label={actionLabel} />;
  } else if (actionType === "external" && externalPurchaseUrl) {
    action = (
      <a href={externalPurchaseUrl} target="_blank" rel="noreferrer" className={buttonClass}>
        {actionLabel}
      </a>
    );
  } else if (actionType === "quote") {
    action = (
      <Link href="/build/custom-pc" className={buttonClass}>
        {actionLabel}
      </Link>
    );
  }
  if (!action) return null;

  return (
    <div
      ref={bar}
      data-sticky-buy-bar
      aria-hidden={!visible}
      inert={!visible}
      className={`fixed inset-x-0 bottom-0 z-30 border-t border-[#deded7] bg-white/95 backdrop-blur transition-transform duration-200 ${
        visible ? "translate-y-0" : "pointer-events-none translate-y-full"
      }`}
    >
      <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 lg:px-8">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-[#111111]">{name}</p>
          <p className="text-lg font-semibold text-[#111111]">{priceLabel}</p>
        </div>
        {action}
      </div>
    </div>
  );
}
