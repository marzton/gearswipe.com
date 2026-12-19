"use client";

import { useEffect, useState } from "react";

/**
 * The "added to cart" overlay: a quick burst of orange spray in the middle
 * of the screen with one short line of text, fading in and out. Any page
 * calls showCartSpray(); the one CartSprayOverlay in the root layout draws
 * it. It never takes taps (pointer-events: none); the button that raised
 * it stays locked for the overlay's whole run instead, so a second tap
 * can't add twice or feel like a toggle.
 */

export type CartSprayTone = "added" | "error";

type CartSprayMessage = { id: number; text: string; tone: CartSprayTone; ms: number };

const EVENT = "gearswipe-cart-spray";
/** How long the spray stays up, fade in and out included. */
export const CART_SPRAY_MS = 1400;
/** A reason the item couldn't be added stays up longer, so it can be read. */
export const CART_SPRAY_ERROR_MS = 2800;

let nextId = 0;

/** Show the spray; returns how long it stays up, in milliseconds. */
export function showCartSpray(input: { text: string; tone?: CartSprayTone }): number {
  const tone = input.tone ?? "added";
  const ms = tone === "error" ? CART_SPRAY_ERROR_MS : CART_SPRAY_MS;
  if (typeof window !== "undefined") {
    nextId += 1;
    window.dispatchEvent(
      new CustomEvent<CartSprayMessage>(EVENT, { detail: { id: nextId, text: input.text, tone, ms } }),
    );
  }
  return ms;
}

export function CartSprayOverlay() {
  const [message, setMessage] = useState<CartSprayMessage | null>(null);

  useEffect(() => {
    let timer: number | undefined;
    const onSpray = (event: Event) => {
      const detail = (event as CustomEvent<CartSprayMessage>).detail;
      if (!detail) return;
      window.clearTimeout(timer);
      setMessage(detail);
      timer = window.setTimeout(() => setMessage(null), detail.ms);
    };
    window.addEventListener(EVENT, onSpray);
    return () => {
      window.removeEventListener(EVENT, onSpray);
      window.clearTimeout(timer);
    };
  }, []);

  return (
    <div
      // Always mounted, so screen readers announce each new message.
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-0 z-[60] flex items-center justify-center px-6"
    >
      {message ? (
        <div
          key={message.id}
          data-cart-spray={message.tone}
          className="gs-spray relative flex items-center justify-center"
          style={{ ["--gs-spray-ms" as string]: `${message.ms}ms` }}
        >
          <span aria-hidden="true" className="gs-spray-speckle" />
          <span aria-hidden="true" className="gs-spray-mist" />
          <p className="relative max-w-[16rem] text-center text-base font-semibold leading-snug text-[#111111] line-clamp-3 sm:max-w-[20rem] sm:text-lg">
            {message.text}
          </p>
        </div>
      ) : null}
    </div>
  );
}
