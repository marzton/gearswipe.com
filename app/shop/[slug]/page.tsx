import Link from "next/link";
import { notFound } from "next/navigation";
import { findStoreProduct } from "../../../lib/store-catalog";

export const dynamic = "force-dynamic";

/**
 * Shared object page for the public store catalog, rendered from catalog
 * data by slug (AGENTS.md storefront publishing boundary: products are
 * data, never per-product routes). Only `storeProducts` resolve here —
 * preview products (lib/store-catalog.ts `previewStoreProducts`) are not
 * public and return 404 until they are cleared and promoted.
 */
export default async function ShopProductPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const product = findStoreProduct(slug);
  if (!product) notFound();

  return (
    <main className="min-h-screen bg-gs-paper text-gs-ink">
      <div className="mx-auto flex min-h-screen w-full max-w-4xl flex-col px-4 py-4 sm:px-6 lg:px-8">
        <header className="flex items-center justify-between border-b border-gs-hairline py-4">
          <Link href="/" className="text-sm uppercase tracking-[0.42em] text-gs-faint">
            Gearswipe
          </Link>
          <Link href="/shop" className="border border-gs-hairline px-3 py-2 text-sm">
            Back to shop
          </Link>
        </header>

        <section className="py-8">
          <div className="flex items-center gap-3">
            <span className="border border-gs-hairline bg-gs-surface px-2 py-1 text-[11px] uppercase tracking-[0.28em] text-gs-body">
              {product.category}
            </span>
            <span className="text-[11px] uppercase tracking-[0.28em] text-gs-faint">
              {product.badge}
            </span>
          </div>

          <h1 className="mt-4 text-4xl font-semibold tracking-[-0.05em]">{product.name}</h1>
          <p className="mt-4 max-w-2xl text-base leading-8 text-gs-body">
            {product.description}
          </p>

          {product.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={product.imageUrl}
              alt={product.name}
              className="mt-6 aspect-square w-full max-w-md border border-gs-hairline bg-gs-surface object-cover"
            />
          ) : null}

          {product.specs && product.specs.length > 0 ? (
            <section className="mt-8 border border-gs-hairline bg-gs-surface p-5">
              <h2 className="gs-label text-gs-faint">
                Specifications
              </h2>
              <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2">
                {product.specs.map((spec) => (
                  <div key={spec.label} className="border-t border-gs-hairline-soft pt-3">
                    <dt className="gs-label text-gs-faint">
                      {spec.label}
                    </dt>
                    <dd className="mt-1 text-sm leading-6 text-gs-ink">{spec.value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}

          <div className="mt-8 flex flex-wrap items-end justify-between gap-4 border border-gs-hairline bg-gs-surface p-5">
            <div>
              <p className="gs-label text-gs-faint">
                {product.actionType === "quote"
                  ? "Pricing"
                  : product.actionType === "external"
                    ? "Price"
                    : "From"}
              </p>
              <p className="text-3xl font-semibold">{product.priceLabel}</p>
            </div>

            {product.actionType === "external" ? (
              product.externalPurchaseUrl ? (
                <a
                  href={product.externalPurchaseUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="border border-gs-ink bg-gs-ink px-4 py-3 text-sm font-medium text-white transition hover:bg-gs-ink-hover"
                >
                  {product.actionLabel}
                </a>
              ) : (
                <span className="border border-gs-hairline bg-gs-paper px-4 py-3 text-sm font-medium text-gs-faint">
                  Not yet available
                </span>
              )
            ) : product.actionType === "quote" ? (
              <Link
                href="/build/custom-pc"
                className="border border-gs-ink px-4 py-3 text-sm font-medium text-gs-ink transition hover:bg-gs-ink hover:text-white"
              >
                {product.actionLabel}
              </Link>
            ) : (
              <Link
                href="/shop"
                className="border border-gs-ink bg-gs-ink px-4 py-3 text-sm font-medium text-white transition hover:bg-gs-ink-hover"
              >
                {product.actionLabel} — in the shop
              </Link>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
