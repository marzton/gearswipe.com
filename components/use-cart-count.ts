"use client";

import { useEffect, useState } from "react";

import { getCartCount, readCart } from "../lib/cart";

/** Items in the local cart, kept in step with every add and remove. */
export function useCartCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const sync = () => setCount(getCartCount(readCart()));
    sync();
    window.addEventListener("gearswipe-cart-changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("gearswipe-cart-changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return count;
}
