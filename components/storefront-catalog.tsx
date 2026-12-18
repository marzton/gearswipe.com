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

const FCC_MARKER = "FCC notice:";

/** Listed inventory sold through GearSwipe checkout or a cleared external link. */
function isBuyableHere(product: StoreProduct): boolean {
  return (
    product.actionType === "dropship" ||
    (product.actionType === "external" && Boolean(product.externalPurchaseUrl))
  );
}

function categoryAnchor(category: string): string {
  return `category-${category.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
}

/**
 * Cards show the short description in full. A required FCC consumer-booster
 * notice stays on the card, set smaller below it, so it can't push the card
 * out of shape.
 */
function ProductDescription({ text }: { text: string }) {
  const at = text.indexOf(FCC_MARKER);
  const summary = (at >= 0 ? text.slice(0, at) : text).trim();
  const notice = at >= 0 ? text.slice(at + FCC_MARKER.length).trim() : "";
  return (
    <>
      {summary ? <p className="mt-2 text-sm leading-6 text-[#5f5f59]">{summary}</p> : null}
      {notice ? (
        <p className="mt-3 border-l-2 border-[#deded7] pl-3 text-xs leading-5 text-[#7a7a74]">
          <span className="font-semibold uppercase tracking-[0.12em]">FCC notice</span> {notice}
        </p>
      ) : null}
    </>
  );
}

export function StorefrontCatalog({
  title,
  description,
  showCartSummary = true,
  products = storeProducts,
}: StorefrontCatalogProps) {
  const [activeCategory, setActiveCategory] = useState<string>("All");
  const [cartCount, setCartCount] = useState(0);
  const [soldOut, setSoldOut] = useState<ReadonlySet<string>>(new Set());
  // Stripe key-delivery products stay hidden until the live key pool
  // confirms at least one deliverable key, so an empty pool shows nothing
  // rather than a "Sold out" card (Robert, Dec 15, 2026).
  const [inStock, setInStock] = useState<ReadonlySet<string>>(new Set());
  const [buying, setBuying] = useState<string | null>(null);
  const [buyError, setBuyError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const unavailable = new Set<string>();
      const available = new Set<string>();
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
            if (data.available === true) available.add(product.id);
          }),
      );
      if (cancelled) return;
      if (unavailable.size > 0) setSoldOut(unavailable);
      setInStock(available);
    })();
    return () => {
      cancelled = true;
    };
  }, [products]);

  const buyNow = async (productId: string, endpoint = "/api/store/checkout") => {
    setBuying(productId);
    setBuyError(null);
    try {
      const response = await fetch(endpoint, {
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

  // Stripe key-delivery products are listed only while the key pool has
  // stock; once a checkout reports sold out they drop out again.
  const listedProducts = useMemo(
    () =>
      products.filter(
        (product) =>
          !isStripeCheckoutProductId(product.id) ||
          (inStock.has(product.id) && !soldOut.has(product.id)),
      ),
    [products, inStock, soldOut],
  );

  // Categories with products a shopper can buy right now (operator-listed
  // inventory) lead, alphabetically, so the shop opens on what is for sale.
  // Static categories follow in their curated order, then anything else.
  const categories = useMemo(() => {
    const present = [...new Set(listedProducts.map((product) => product.category))];
    const buyable = present
      .filter((category) =>
        listedProducts.some(
          (product) => product.category === category && isBuyableHere(product),
        ),
      )
      .sort((a, b) => a.localeCompare(b));
    const curated = storeCategoryOrder.filter(
      (category) => category !== "All" && present.includes(category) && !buyable.includes(category),
    );
    const extra = present.filter(
      (category) => !buyable.includes(category) && !curated.includes(category),
    );
    return ["All", ...buyable, ...curated, ...extra];
  }, [listedProducts]);

  // One titled section per category (idea from Google's Gemini Supply
  // sample store): all of them under "All", or just the chosen one.
  const sections = useMemo(
    () =>
      categories
        .filter((category) => category !== "All")
        .filter((category) => activeCategory === "All" || category === activeCategory)
        .map((category) => ({
          category,
          products: listedProducts.filter((product) => product.category === category),
        }))
        .filter((section) => section.products.length > 0)
        // Distinct labels can slug the same ("Car audio", "Car-audio"), so
        // later ones get a number to keep every section id unique.
        .map((section, _index, all) => {
          const base = categoryAnchor(section.category);
          const earlier = all
            .slice(0, all.indexOf(section))
            .filter((other) => categoryAnchor(other.category) === base).length;
          return { ...section, anchor: earlier === 0 ? base : `${base}-${earlier + 1}` };
        }),
    [activeCategory, categories, listedProducts],
  );

  const renderCard = (product: StoreProduct) => (
    <article key={product.id} className="flex h-full min-w-0 flex-col border border-[#deded7] bg-white p-4">
      <div className="flex flex-wrap items-center justify-end gap-2 border-b border-[#ededeb] pb-3">
        <span className="text-[10px] uppercase leading-4 tracking-[0.14em] text-[#7a7a74]">
          {product.badge}
        </span>
      </div>

      {product.imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={product.imageUrl}
          alt={product.name}
          loading="lazy"
          className="mt-4 aspect-square w-full border border-[#ededeb] object-cover"
        />
      ) : null}

      <div className="flex flex-1 flex-col justify-between gap-4 pt-4">
        <div>
          <h4 className="text-lg font-medium leading-snug text-[#111111] sm:text-xl">
            {product.actionType === "dropship" ? (
              <Link href={`/shop/${encodeURIComponent(product.id)}`} className="hover:underline">
                {product.name}
              </Link>
            ) : (
              product.name
            )}
          </h4>
          <ProductDescription text={product.description} />
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3 border-t border-[#ededeb] pt-4">
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-[0.2em] text-[#7a7a74]">
              {product.actionType === "quote"
                ? "Pricing"
                : product.actionType === "external" || product.actionType === "dropship"
                  ? "Price"
                  : "From"}
            </p>
            <p className="text-xl font-semibold text-[#111111] sm:text-2xl">{product.priceLabel}</p>
          </div>

          {product.actionType === "external" ? (
            product.externalPurchaseUrl ? (
              <a
                href={product.externalPurchaseUrl}
                target="_blank"
                rel="noreferrer"
                className="border border-[#111111] bg-[#111111] px-3 py-2 text-sm font-medium text-white transition hover:bg-[#262626]"
              >
                {product.actionLabel}
              </a>
            ) : (
              <span className="border border-[#deded7] bg-[#fafaf8] px-3 py-2 text-sm font-medium text-[#7a7a74]">
                Not yet available
              </span>
            )
          ) : product.actionType === "dropship" ? (
            soldOut.has(product.id) ? (
              <span className="border border-[#deded7] bg-[#fafaf8] px-3 py-2 text-sm font-medium text-[#7a7a74]">
                Sold out
              </span>
            ) : (
              <button
                type="button"
                disabled={buying === product.id}
                onClick={() => buyNow(product.id, "/api/store/dropship-checkout")}
                className="border border-[#111111] bg-[#111111] px-3 py-2 text-sm font-medium text-white transition hover:bg-[#262626] disabled:opacity-60"
              >
                {buying === product.id ? "Starting…" : product.actionLabel}
              </button>
            )
          ) : product.actionType === "quote" ? (
            <Link
              href="/build/custom-pc"
              className="border border-[#111111] px-3 py-2 text-sm font-medium text-[#111111] transition hover:bg-[#111111] hover:text-white"
            >
              {product.actionLabel}
            </Link>
          ) : isStripeCheckoutProductId(product.id) ? (
            soldOut.has(product.id) ? (
              <span className="border border-[#deded7] bg-[#fafaf8] px-3 py-2 text-sm font-medium text-[#7a7a74]">
                Sold out
              </span>
            ) : (
              <button
                type="button"
                disabled={buying === product.id}
                onClick={() => buyNow(product.id)}
                className="border border-[#111111] bg-[#111111] px-3 py-2 text-sm font-medium text-white transition hover:bg-[#262626] disabled:opacity-60"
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
              className="border border-[#111111] px-3 py-2 text-sm font-medium text-[#111111] transition hover:bg-[#111111] hover:text-white"
            >
              {product.actionLabel}
            </button>
          )}
        </div>
      </div>
    </article>
  );

  return (
    <section className="grid gap-4 border-t border-[#deded7] py-8 lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)] lg:items-start">
      <div className="min-w-0 border border-[#deded7] bg-white p-5 sm:p-6 lg:sticky lg:top-24">
        <p className="text-[11px] uppercase tracking-[0.24em] text-[#7a7a74]">{eyebrow}</p>
        <h2 className="mt-2 text-2xl font-semibold tracking-[-0.05em] text-[#111111]">{title}</h2>
        <p className="mt-3 max-w-2xl text-sm leading-7 text-[#5f5f59]">{description}</p>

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

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border border-[#ededeb] bg-[#fafaf8] px-4 py-3">
          <div>
            <p className="text-[11px] uppercase tracking-[0.2em] text-[#7a7a74]">Cart</p>
            <p className="text-sm text-[#5f5f59]">{cartCount} item{cartCount === 1 ? "" : "s"} saved</p>
          </div>
          <Link
            href="/cart"
            className="border border-[#111111] bg-[#111111] px-3 py-2 text-sm font-medium text-white transition hover:bg-[#262626]"
          >
            View cart
          </Link>
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-10">
        {sections.map((section) => (
          <section
            key={section.category}
            id={section.anchor}
            aria-labelledby={`${section.anchor}-title`}
            className="min-w-0 scroll-mt-24"
          >
            <div className="flex flex-wrap items-end justify-between gap-2 border-b border-[#111111] pb-3">
              <h3
                id={`${section.anchor}-title`}
                className="text-[clamp(1.75rem,5vw,2.5rem)] font-semibold leading-none tracking-[-0.05em] text-[#111111]"
              >
                {section.category}
              </h3>
              <p className="text-[11px] uppercase tracking-[0.2em] text-[#7a7a74]">
                {section.products.length} item{section.products.length === 1 ? "" : "s"}
              </p>
            </div>
            <div className="mt-4 grid min-w-0 gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))]">
              {section.products.map(renderCard)}
            </div>
          </section>
        ))}
      </div>

      {buyError ? (
        <p className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive" role="alert">
          {buyError}
        </p>
      ) : null}

      {showCartSummary ? (
        <div className="border border-[#deded7] bg-[#fafaf8] p-5 sm:p-6 lg:col-span-2">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-[11px] uppercase tracking-[0.24em] text-[#7a7a74]">Checkout lane</p>
              <h3 className="mt-2 text-xl font-semibold tracking-[-0.03em] text-[#111111] sm:text-2xl">
                Fixed-price items can move straight to request checkout.
              </h3>
            </div>
            <Link
              href="/cart"
              className="border border-[#111111] bg-[#111111] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#262626]"
            >
              Open cart and checkout
            </Link>
          </div>
          <Link href="/cart" className={buttonClasses({ size: "lg", className: "shrink-0" })}>
            Open cart and checkout
          </Link>
        </div>
      ) : null}
    </section>
  );
}
