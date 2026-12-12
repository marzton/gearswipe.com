"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { addToCart, getCartCount, readCart } from "../lib/cart";
import { cn } from "../lib/cn";
import {
  isStripeCheckoutProductId,
  storeCategoryOrder,
  storeProducts,
  type StoreProduct,
} from "../lib/store-catalog";
import { StoreProductCard } from "./product-card";
import { buttonClasses } from "./ui/button";

type StorefrontCatalogProps = {
  eyebrow: string;
  title: string;
  description: string;
  showCartSummary?: boolean;
  products?: ReadonlyArray<StoreProduct>;
};

/**
 * Catalog surface rebuilt on the vercel/shop framework (MIT):
 * ProductsGrid header (text-2xl sm:text-3xl) and grid
 * (grid-cols-2 gap-5 lg:grid-cols-4), ProductCard parts, and the
 * option-picker pill treatment for the category filter. Cart, sold-out,
 * and checkout behavior is unchanged from the previous implementation.
 */
export function StorefrontCatalog({
  title,
  description,
  showCartSummary = true,
  products = storeProducts,
}: StorefrontCatalogProps) {
  const [activeCategory, setActiveCategory] = useState<(typeof storeCategoryOrder)[number]>("All");
  const [cartCount, setCartCount] = useState(0);
  const [soldOut, setSoldOut] = useState<ReadonlySet<string>>(new Set());
  const [buying, setBuying] = useState<string | null>(null);
  const [buyError, setBuyError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const unavailable = new Set<string>();
      await Promise.all(
        products
          .filter((product) => isStripeCheckoutProductId(product.id))
          .map(async (product) => {
            const response = await fetch(
              `/api/store/availability?productId=${encodeURIComponent(product.id)}`,
            ).catch(() => null);
            if (!response?.ok) return;
            const data = (await response.json()) as { available?: boolean | null };
            if (data.available === false) unavailable.add(product.id);
          }),
      );
      if (!cancelled && unavailable.size > 0) setSoldOut(unavailable);
    })();
    return () => {
      cancelled = true;
    };
  }, [products]);

  const buyNow = async (productId: string) => {
    setBuying(productId);
    setBuyError(null);
    try {
      const response = await fetch("/api/store/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ productId }),
      });
      const data = (await response.json()) as { url?: string; message?: string };
      if (response.ok && data.url) {
        window.location.assign(data.url);
        return;
      }
      setBuyError(data.message ?? "Checkout could not be started. Please try again.");
      if (response.status === 409) {
        setSoldOut((current) => new Set([...current, productId]));
      }
    } catch {
      setBuyError("Checkout could not be started. Please try again.");
    } finally {
      setBuying(null);
    }
  };

  useEffect(() => {
    const syncCart = () => setCartCount(getCartCount(readCart()));
    const handleCartChange = () => syncCart();
    syncCart();
    window.addEventListener("gearswipe-cart-changed", handleCartChange);
    window.addEventListener("storage", handleCartChange);

    return () => {
      window.removeEventListener("gearswipe-cart-changed", handleCartChange);
      window.removeEventListener("storage", handleCartChange);
    };
  }, []);

  const categories = useMemo(() => {
    const allowed = new Set(products.map((product) => product.category));
    return storeCategoryOrder.filter((category) => category === "All" || allowed.has(category));
  }, [products]);

  const filteredProducts = useMemo(() => {
    if (activeCategory === "All") return products;
    return products.filter((product) => product.category === activeCategory);
  }, [activeCategory, products]);

  const actionFor = (product: StoreProduct) => {
    if (product.actionType === "external") {
      return product.externalPurchaseUrl ? (
        <a
          href={product.externalPurchaseUrl}
          target="_blank"
          rel="noreferrer"
          className={buttonClasses({ className: "w-full" })}
        >
          {product.actionLabel}
        </a>
      ) : (
        <span
          className={buttonClasses({
            variant: "secondary",
            className: "w-full text-muted-foreground",
          })}
          aria-disabled="true"
        >
          Not yet available
        </span>
      );
    }
    if (product.actionType === "quote") {
      return (
        <Link href="/build/custom-pc" className={buttonClasses({ variant: "outline", className: "w-full" })}>
          {product.actionLabel}
        </Link>
      );
    }
    if (isStripeCheckoutProductId(product.id)) {
      if (soldOut.has(product.id)) return null; // the card image carries the Sold out overlay
      return (
        <button
          type="button"
          disabled={buying === product.id}
          onClick={() => buyNow(product.id)}
          className={buttonClasses({ className: "w-full" })}
        >
          {buying === product.id ? "Starting…" : "Buy now"}
        </button>
      );
    }
    return (
      <button
        type="button"
        onClick={() => {
          addToCart(product.id, 1);
          setCartCount((current) => current + 1);
        }}
        className={buttonClasses({ variant: "outline", className: "w-full" })}
      >
        {product.actionLabel}
      </button>
    );
  };

  return (
    <section className="grid gap-10">
      <div className="grid gap-4">
        <div className="flex items-center justify-between">
          <h2 className="text-2xl sm:text-3xl">{title}</h2>
          <Link
            href="/cart"
            className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            Cart{cartCount > 0 ? ` (${cartCount})` : ""}
          </Link>
        </div>
        <p className="max-w-2xl text-base text-muted-foreground">{description}</p>
        <div className="flex flex-wrap gap-2">
          {categories.map((category) => (
            <button
              key={category}
              type="button"
              onClick={() => setActiveCategory(category)}
              aria-pressed={activeCategory === category}
              className={cn(
                "grid px-5 text-center text-sm rounded-lg transition-all border py-2",
                activeCategory === category
                  ? "font-medium border-foreground text-foreground"
                  : "font-normal border-border text-muted-foreground hover:border-foreground hover:text-foreground",
              )}
            >
              {category}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-5 lg:grid-cols-4">
        {filteredProducts.map((product) => (
          <StoreProductCard
            key={product.id}
            product={product}
            soldOut={soldOut.has(product.id)}
            action={actionFor(product)}
          />
        ))}
      </div>

      {buyError ? (
        <p className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive" role="alert">
          {buyError}
        </p>
      ) : null}

      {showCartSummary ? (
        <div className="flex flex-col gap-4 rounded-lg bg-accent p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <div className="grid gap-1">
            <h3 className="text-xl">Checkout lane</h3>
            <p className="text-sm text-muted-foreground">
              Fixed-price items can move straight to request checkout.
            </p>
          </div>
          <Link href="/cart" className={buttonClasses({ size: "lg", className: "shrink-0" })}>
            Open cart and checkout
          </Link>
        </div>
      ) : null}
    </section>
  );
}
