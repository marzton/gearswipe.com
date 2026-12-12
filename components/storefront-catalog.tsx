"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { addToCart, getCartCount, readCart } from "../lib/cart";
import { ProductCard } from "./product-card";
import {
  isStripeCheckoutProductId,
  storeCategoryOrder,
  storeProducts,
  type StoreProduct,
} from "../lib/store-catalog";

type StorefrontCatalogProps = {
  eyebrow: string;
  title: string;
  description: string;
  showCartSummary?: boolean;
  products?: ReadonlyArray<StoreProduct>;
};

export function StorefrontCatalog({
  eyebrow,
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

  return (
    <section className="grid gap-4 border-t border-gs-hairline py-8 lg:grid-cols-[0.95fr_1.05fr]">
      <div className="border border-gs-hairline bg-gs-surface p-5 sm:p-6">
        <p className="gs-label text-gs-faint">{eyebrow}</p>
        <h2 className="mt-2 text-2xl font-semibold tracking-[-0.05em] text-gs-ink">{title}</h2>
        <p className="mt-3 max-w-2xl text-sm leading-7 text-gs-body">{description}</p>

        <div className="mt-5 flex flex-wrap gap-2">
          {categories.map((category) => (
            <button
              key={category}
              type="button"
              onClick={() => setActiveCategory(category)}
              className={`border px-3 py-2 text-sm transition ${
                activeCategory === category
                  ? "border-gs-ink bg-gs-ink text-white"
                  : "border-gs-hairline bg-gs-surface text-gs-ink hover:border-gs-ink"
              }`}
            >
              {category}
            </button>
          ))}
        </div>

        <div className="mt-5 flex items-center justify-between border border-gs-hairline-soft bg-gs-paper px-4 py-3">
          <div>
            <p className="gs-label text-gs-faint">Cart</p>
            <p className="text-sm text-gs-body">{cartCount} item{cartCount === 1 ? "" : "s"} saved</p>
          </div>
          <Link
            href="/cart"
            className="border border-gs-ink bg-gs-ink px-3 py-2 text-sm font-medium text-white transition hover:bg-gs-ink-hover"
          >
            View cart
          </Link>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {filteredProducts.map((product) => (
          <ProductCard
            key={product.id}
            title={product.name}
            href={`/shop/${product.id}`}
            eyebrow={product.category}
            badge={product.badge}
            imageUrl={product.imageUrl}
            description={product.description}
            priceCaption={
              product.actionType === "quote"
                ? "Pricing"
                : product.actionType === "external"
                  ? "Price"
                  : "From"
            }
            priceLabel={product.priceLabel}
            availability={
              product.actionType === "external" && !product.externalPurchaseUrl
                ? { label: "Not yet available", tone: "unavailable" }
                : isStripeCheckoutProductId(product.id) && soldOut.has(product.id)
                  ? { label: "Sold out", tone: "unavailable" }
                  : undefined
            }
          >
                {product.actionType === "external" ? (
                  product.externalPurchaseUrl ? (
                    <a
                      href={product.externalPurchaseUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="border border-gs-ink bg-gs-ink px-3 py-2 text-sm font-medium text-white transition hover:bg-gs-ink-hover"
                    >
                      {product.actionLabel}
                    </a>
                  ) : (
                    <span className="border border-gs-hairline bg-gs-paper px-3 py-2 text-sm font-medium text-gs-faint">
                      Not yet available
                    </span>
                  )
                ) : product.actionType === "quote" ? (
                  <Link
                    href="/build/custom-pc"
                    className="border border-gs-ink px-3 py-2 text-sm font-medium text-gs-ink transition hover:bg-gs-ink hover:text-white"
                  >
                    {product.actionLabel}
                  </Link>
                ) : isStripeCheckoutProductId(product.id) ? (
                  soldOut.has(product.id) ? (
                    <span className="border border-gs-hairline bg-gs-paper px-3 py-2 text-sm font-medium text-gs-faint">
                      Sold out
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={buying === product.id}
                      onClick={() => buyNow(product.id)}
                      className="border border-gs-ink bg-gs-ink px-3 py-2 text-sm font-medium text-white transition hover:bg-gs-ink-hover disabled:opacity-60"
                    >
                      {buying === product.id ? "Starting…" : "Buy now"}
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      addToCart(product.id, 1);
                      setCartCount((current) => current + 1);
                    }}
                    className="border border-gs-ink px-3 py-2 text-sm font-medium text-gs-ink transition hover:bg-gs-ink hover:text-white"
                  >
                    {product.actionLabel}
                  </button>
                )}
          </ProductCard>
        ))}
      </div>

      {buyError ? (
        <p className="border border-gs-hairline bg-gs-surface px-4 py-3 text-sm text-gs-ink lg:col-span-2" role="alert">
          {buyError}
        </p>
      ) : null}

      {showCartSummary ? (
        <div className="border border-gs-hairline bg-gs-paper p-5 sm:p-6 lg:col-span-2">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="gs-label text-gs-faint">Checkout lane</p>
              <h3 className="mt-2 text-2xl font-semibold tracking-[-0.05em] text-gs-ink">
                Fixed-price items can move straight to request checkout.
              </h3>
            </div>
            <Link
              href="/cart"
              className="border border-gs-ink bg-gs-ink px-4 py-3 text-sm font-medium text-white transition hover:bg-gs-ink-hover"
            >
              Open cart and checkout
            </Link>
          </div>
        </div>
      ) : null}
    </section>
  );
}
