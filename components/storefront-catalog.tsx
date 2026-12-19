"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { addToCart, getCartCount, readCart } from "../lib/cart";
import { cn } from "../lib/cn";
import {
  isStripeCheckoutProductId,
  productImageList,
  storeCategoryOrder,
  storeProducts,
  type StoreProduct,
} from "../lib/store-catalog";
import { useDropshipAddToCart } from "./use-dropship-checkout";

type StorefrontCatalogProps = {
  eyebrow: string;
  title: string;
  description: string;
  showCartSummary?: boolean;
  products?: ReadonlyArray<StoreProduct>;
};

const FCC_MARKER = "FCC notice:";

/** Clean Catalog card actions (Gemini design): sharp 0px-radius mono buttons.
 * Primary actions sit on a Warm Stone fill that warms to Signal Orange on
 * hover; outline actions stay transparent until the border brightens. */
const primaryActionClass =
  "rounded-none border border-gs-paper bg-gs-paper px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-gs-obsidian transition hover:border-gs-accent hover:bg-gs-accent disabled:opacity-60";
const outlineActionClass =
  "rounded-none border border-gs-hairline-dark-strong px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-gs-paper transition hover:border-gs-paper";
const unavailableClass =
  "rounded-none border border-gs-hairline-dark px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-gs-paper/40";

/** Buy now on a shop card for a listed dropship item: adds it to the cart with the spray. */
function CardDropshipButton({ productId, label }: { productId: string; label: string }) {
  const { busy, add } = useDropshipAddToCart(productId);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={add}
      className="touch-manipulation rounded-none border border-gs-paper bg-gs-paper px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-gs-obsidian transition hover:border-gs-accent hover:bg-gs-accent disabled:opacity-60"
    >
      {label}
    </button>
  );
}

/** Listed inventory sold through GearSwipe checkout or a cleared external link. */
function isBuyableHere(product: StoreProduct): boolean {
  return (
    (product.actionType === "dropship" && product.checkoutAvailable === true) ||
    (product.actionType === "external" && Boolean(product.externalPurchaseUrl))
  );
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
      {summary ? <p className="mt-2 text-sm leading-6 text-gs-paper/60">{summary}</p> : null}
      {notice ? (
        <p className="mt-3 border-l-2 border-gs-accent/60 pl-3 text-xs leading-5 text-gs-paper/50">
          <span className="font-semibold uppercase tracking-[0.12em]">FCC notice</span> {notice}
        </p>
      ) : null}
    </>
  );
}

export function StorefrontCatalog({
  eyebrow,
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

  const buyNow = async (productId: string) => {
    const endpoint = "/api/store/checkout";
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

  // One flat grid (Gemini Clean Catalog layout): the category bar above the
  // grid filters it — "All" shows every listed product in a single grid, a
  // category shows only its own. No sidebar, no per-category sections.
  const visibleProducts = useMemo(
    () =>
      activeCategory === "All"
        ? listedProducts
        : listedProducts.filter((product) => product.category === activeCategory),
    [activeCategory, listedProducts],
  );

  const renderCard = (product: StoreProduct) => {
    const images = productImageList(product);
    const leadImage = images[0];
    const hoverImage = images[1];
    return (
    <article
      key={product.id}
      className="group flex h-full min-w-0 flex-col border-b border-r border-gs-hairline-dark bg-gs-obsidian"
    >
      {/* The image and the name both open the item's own product page: the
          title sits on the overlay band inside this one link. The media sits
          on the Warm Stone studio plate from the Gemini design, at a uniform
          4:5 with object-contain — photos are never stretched or cropped.
          Products without a photo keep the plate with a typeset fallback so
          the grid never collapses. */}
      <Link
        href={`/shop/${encodeURIComponent(product.id)}`}
        className="gs-studio-plate relative block aspect-[4/5] w-full overflow-hidden"
        aria-label={`View ${product.name}`}
      >
        {leadImage ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={leadImage}
              alt=""
              loading="lazy"
              className={cn(
                "h-full w-full object-contain p-[8%] mix-blend-multiply",
                hoverImage &&
                  "transition-opacity duration-200 group-focus-within:opacity-0 group-hover:opacity-0",
              )}
            />
            {hoverImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={hoverImage}
                alt=""
                loading="lazy"
                className="absolute inset-0 h-full w-full object-contain p-[8%] opacity-0 mix-blend-multiply transition-opacity duration-200 group-focus-within:opacity-100 group-hover:opacity-100"
              />
            ) : null}
            {/* Title overlay band (Robert's spec): full width, 55% of the
                image height, Carbon Obsidian at 45% opacity, badge and title
                set on the band. */}
            <span className="absolute inset-x-0 bottom-0 flex h-[55%] flex-col justify-center gap-1 px-4 bg-gs-obsidian/45">
              <span className="font-mono text-[10px] uppercase leading-4 tracking-[0.14em] text-gs-paper/70">
                {product.badge}
              </span>
              <h3 className="font-display text-lg font-semibold uppercase leading-tight tracking-[0.02em] text-gs-paper">
                {product.name}
              </h3>
            </span>
          </>
        ) : (
          <div className="relative flex h-full w-full items-center justify-center p-[8%] text-center">
            <div className="absolute inset-x-0 bottom-0 flex h-[55%] flex-col justify-center gap-1 px-4 bg-gs-obsidian/45">
              <span className="font-mono text-[10px] uppercase leading-4 tracking-[0.14em] text-gs-paper/70">{product.badge}</span>
              <h3 className="font-display text-lg font-semibold uppercase leading-tight tracking-[0.04em] text-gs-paper">{product.name}</h3>
            </div>
          </div>
        )}
      </Link>

      <div className="flex flex-1 flex-col gap-4 p-4">
        <div>
          <ProductDescription text={product.description} />
        </div>

        <div className="mt-auto flex flex-wrap items-end justify-between gap-3 border-t border-gs-hairline-dark pt-4">
          <div className="min-w-0">
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-gs-paper/50">
              {product.actionType === "quote"
                ? "Pricing"
                : product.actionType === "external" || product.actionType === "dropship"
                  ? "Price"
                  : "From"}
            </p>
            <p className="mt-1 font-mono text-lg text-gs-paper">{product.priceLabel}</p>
          </div>

          {product.actionType === "external" ? (
            product.externalPurchaseUrl ? (
              <a
                href={product.externalPurchaseUrl}
                target="_blank"
                rel="noreferrer"
                className={primaryActionClass}
              >
                {product.actionLabel}
              </a>
            ) : (
              <span className={unavailableClass}>Not yet available</span>
            )
          ) : product.actionType === "dropship" ? (
            soldOut.has(product.id) ? (
              <span className={unavailableClass}>Sold out</span>
            ) : (
              <CardDropshipButton productId={product.id} label={product.actionLabel} />
            )
          ) : product.actionType === "quote" ? (
            <Link href="/contact" className={outlineActionClass}>
              {product.actionLabel}
            </Link>
          ) : isStripeCheckoutProductId(product.id) ? (
            soldOut.has(product.id) ? (
              <span className={unavailableClass}>Sold out</span>
            ) : (
              <button
                type="button"
                disabled={buying === product.id}
                onClick={() => buyNow(product.id)}
                className={primaryActionClass}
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
              className={primaryActionClass}
            >
              {product.actionLabel}
            </button>
          )}
        </div>
      </div>
    </article>
    );
  };

  return (
    <section className="bg-gs-obsidian text-gs-paper">
      <div className="mx-auto grid w-full max-w-[1440px] gap-10 px-[clamp(16px,2.5vw,36px)] py-[clamp(48px,7vh,76px)]">
        <div className="grid gap-4">
          <div className="flex items-baseline justify-between gap-4">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-gs-accent">
                {eyebrow}
              </p>
              <h2 className="mt-3 font-display text-[clamp(2rem,3.6vw,3rem)] font-bold uppercase leading-none tracking-[0.01em]">
                {title}
              </h2>
            </div>
            <Link
              href="/cart"
              className="font-mono text-[11px] uppercase tracking-[0.14em] text-gs-paper/60 transition-colors hover:text-gs-paper"
            >
              Cart{cartCount > 0 ? ` (${cartCount})` : ""}
            </Link>
          </div>
          <p className="max-w-2xl text-base leading-7 text-gs-paper/60">{description}</p>

          {/* Horizontal category bar: filters the single grid below. */}
          <div className="flex flex-wrap gap-px border border-gs-hairline-dark bg-gs-hairline-dark">
            {categories.map((category) => (
              <button
                key={category}
                type="button"
                onClick={() => setActiveCategory(category)}
                aria-pressed={activeCategory === category}
                className={cn(
                  "flex-1 rounded-none px-5 py-3 text-center font-mono text-[11px] uppercase tracking-[0.14em] transition-colors",
                  activeCategory === category
                    ? "bg-gs-paper font-semibold text-gs-obsidian"
                    : "bg-gs-obsidian font-normal text-gs-paper/60 hover:bg-gs-slate hover:text-gs-paper",
                )}
              >
                {category}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border border-gs-hairline-dark bg-gs-slate px-4 py-3">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-gs-paper/50">Cart</p>
              <p className="text-sm text-gs-paper/70">
                {cartCount} item{cartCount === 1 ? "" : "s"} saved
              </p>
            </div>
            <Link href="/cart" className={primaryActionClass}>
              View cart
            </Link>
          </div>
        </div>

        <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-gs-paper/50" role="status">
          {visibleProducts.length} item{visibleProducts.length === 1 ? "" : "s"}
          {activeCategory !== "All" ? ` in ${activeCategory}` : ""}
        </p>

        {/* The Clean Catalog grid: full-width, three across, hairline cells. */}
        <div className="grid min-w-0 grid-cols-1 border-l border-t border-gs-hairline-dark sm:grid-cols-2 lg:grid-cols-3">
          {visibleProducts.map(renderCard)}
        </div>

        {buyError ? (
          <p
            className="rounded-none border border-[#ff6b57]/50 bg-[#ff6b57]/10 px-4 py-3 text-sm text-[#ffb4a6]"
            role="alert"
          >
            {buyError}
          </p>
        ) : null}

        {showCartSummary ? (
          <div className="border border-gs-hairline-dark bg-gs-slate p-5 sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-gs-paper/50">
                  Checkout lane
                </p>
                <h3 className="mt-2 font-display text-xl font-semibold uppercase tracking-[0.01em] text-gs-paper sm:text-2xl">
                  Fixed-price items can move straight to request checkout.
                </h3>
              </div>
              <Link href="/cart" className={primaryActionClass}>
                Open cart and checkout
              </Link>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
