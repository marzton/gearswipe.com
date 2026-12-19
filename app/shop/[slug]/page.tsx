import type { Metadata } from "next";
import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DropshipBuyButton } from "../../../components/dropship-buy-button";
import { StickyBuyBar } from "../../../components/sticky-buy-bar";
import { DropshipCartProvider } from "../../../components/use-dropship-checkout";
import { getRuntimeEnv } from "../../../db";
import type { D1Like } from "../../../lib/license-pool";
import { resolveOfferAvailability } from "../../../lib/product-offer-availability";
import { isPubliclyVisible } from "../../../lib/key-product-visibility";
import { findShopProduct } from "../../../lib/shop-catalog";
import { storeProducts } from "../../../lib/store-catalog";
import {
  productJsonLd,
  productMetaDescription,
  productPageUrl,
  serializeJsonLd,
} from "../../../lib/product-structured-data";
import { SiteHeader } from "../../../components/SiteHeader";
import { SiteFooter } from "../../../components/SiteFooter";

export const dynamic = "force-dynamic";

type ShopProductParams = { params: Promise<{ slug: string }> };

/**
 * Per-product title, description and canonical URL, so each product page
 * no longer shares the site-wide title (lib/product-structured-data.ts).
 */
export async function generateMetadata({ params }: ShopProductParams): Promise<Metadata> {
  const { slug } = await params;
  const product = await findShopProduct(getRuntimeEnv()?.DB as unknown as D1Like | undefined, slug);
  if (!product) return { title: "Product not found" };

  const url = productPageUrl(product);
  const description = productMetaDescription(product);
  return {
    title: product.name,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "website",
      url,
      title: product.name,
      description,
      siteName: "GearSwipe",
      ...(product.imageUrl ? { images: [new URL(product.imageUrl, url).toString()] } : {}),
    },
  };
}
const BUY_BOX_ID = "buy-box";
const BUY_ACTION_ID = "buy-box-action";

/**
 * Shared object page for the public store catalog, rendered from catalog
 * data by slug (AGENTS.md storefront publishing boundary: products are
 * data, never per-product routes). Only `storeProducts` and operator-listed
 * inventory records (lib/shop-catalog.ts) resolve here — preview products
 * (lib/store-catalog.ts `previewStoreProducts`) are not public and return
 * 404 until they are cleared and promoted.
 */
export default async function ShopProductPage({ params }: ShopProductParams) {
  const { slug } = await params;
  const db = getRuntimeEnv()?.DB as unknown as D1Like | undefined;
  const product = await findShopProduct(db, slug);
  if (!product) notFound();
  const offerAvailability = await resolveOfferAvailability(db, product);
  // License-key products stay hidden until a key can be delivered, the same
  // rule /shop applies to their cards (lib/key-product-visibility.ts).
  if (!isPubliclyVisible(product, offerAvailability)) notFound();

  const related = storeProducts
    .filter((candidate) => candidate.id !== product.id)
    .sort((a, b) => Number(b.category === product.category) - Number(a.category === product.category))
    .slice(0, 4);

  return (
    <main className="min-h-screen bg-[#F2F0EA] text-[#111111]">
      <script
        type="application/ld+json"
        // Escaped by serializeJsonLd so catalog text cannot end the element.
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(productJsonLd(product, offerAvailability)) }}
      />
      <SiteHeader />
      <DropshipCartProvider productId={product.id}>
        <div className="mx-auto flex w-full max-w-4xl flex-col px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex justify-end py-4">
            <Link href="/shop" className="border border-[#deded7] px-3 py-2 text-sm">
              Back to shop
            </Link>
          </div>

          <section className="py-8">
            <div className="flex items-center gap-3">
              <span className="border border-[#deded7] bg-white px-2 py-1 text-[11px] uppercase tracking-[0.28em] text-[#5f5f59]">
                {product.category}
              </span>
              <span className="text-[11px] uppercase tracking-[0.28em] text-[#7a7a74]">
                {product.badge}
              </span>
            </div>

            <h1 className="mt-4 text-4xl font-semibold tracking-[-0.05em]">{product.name}</h1>
            <p className="mt-4 max-w-2xl text-base leading-8 text-[#5f5f59]">
              {product.description}
            </p>

            {product.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={product.imageUrl}
                alt={product.name}
                className="mt-6 aspect-square w-full max-w-md border border-[#deded7] bg-white object-cover"
              />
            ) : null}

            {product.specs && product.specs.length > 0 ? (
              <section className="mt-8 border border-[#deded7] bg-white p-5">
                <h2 className="text-[11px] uppercase tracking-[0.42em] text-[#7a7a74]">
                  Specifications
                </h2>
                <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2">
                  {product.specs.map((spec) => (
                    <div key={spec.label} className="border-t border-[#ededeb] pt-3">
                      <dt className="text-[11px] uppercase tracking-[0.3em] text-[#7a7a74]">
                        {spec.label}
                      </dt>
                      <dd className="mt-1 text-sm leading-6 text-[#111111]">{spec.value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ) : null}

            <div
              id={BUY_BOX_ID}
              className="mt-8 flex flex-wrap items-end justify-between gap-4 border border-[#deded7] bg-white p-5"
            >
              <div>
                <p className="text-[11px] uppercase tracking-[0.35em] text-[#7a7a74]">
                  {product.actionType === "quote"
                    ? "Pricing"
                    : product.actionType === "external" || product.actionType === "dropship"
                      ? "Price"
                      : "From"}
                </p>
                <p className="text-3xl font-semibold">{product.priceLabel}</p>
              </div>

              <div id={BUY_ACTION_ID}>
                {product.actionType === "external" ? (
                  product.externalPurchaseUrl ? (
                    <a
                      href={product.externalPurchaseUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="border border-[#111111] bg-[#111111] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#262626]"
                    >
                      {product.actionLabel}
                    </a>
                  ) : (
                    <span className="border border-[#deded7] bg-[#fafaf8] px-4 py-3 text-sm font-medium text-[#7a7a74]">
                      Not yet available
                    </span>
                  )
                ) : product.actionType === "dropship" ? (
                  product.checkoutAvailable === true ? (
                    <DropshipBuyButton productId={product.id} label={product.actionLabel} />
                  ) : (
                    <span className="border border-[#deded7] bg-[#fafaf8] px-4 py-3 text-sm font-medium text-[#7a7a74]">
                      Not available to buy right now
                    </span>
                  )
                ) : product.actionType === "quote" ? (
                  <Link
                    href="/contact"
                    className="border border-[#111111] px-4 py-3 text-sm font-medium text-[#111111] transition hover:bg-[#111111] hover:text-white"
                  >
                    {product.actionLabel}
                  </Link>
                ) : (
                  <Link
                    href="/shop"
                    className="border border-[#111111] bg-[#111111] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#262626]"
                  >
                    View in shop
                  </Link>
                )}
              </div>
            </div>
          </section>
        </div>
        {(product.actionType !== "dropship" || product.checkoutAvailable === true) && (
          <StickyBuyBar
            targetId={BUY_ACTION_ID}
            productId={product.id}
            name={product.name}
            priceLabel={product.priceLabel}
            actionLabel={product.actionLabel}
            actionType={product.actionType}
            externalPurchaseUrl={product.externalPurchaseUrl}
          />
        )}
      </DropshipCartProvider>
      <SiteFooter />
    </main>
  );
}
