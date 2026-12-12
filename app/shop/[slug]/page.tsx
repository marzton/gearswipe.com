import Link from "next/link";
import { notFound } from "next/navigation";
import { Price } from "../../../components/product/price";
import { StoreProductCard } from "../../../components/product-card";
import { ShopFooter, ShopNav } from "../../../components/shop-chrome";
import { Container } from "../../../components/ui/container";
import { ImagePlaceholder } from "../../../components/ui/image-placeholder";
import { Page } from "../../../components/ui/page";
import { Sections } from "../../../components/ui/sections";
import { cn } from "../../../lib/cn";
import { findStoreProduct, storeProducts, type StoreProduct } from "../../../lib/store-catalog";

export const dynamic = "force-dynamic";

/**
 * Shared object page for the public store catalog, rendered from catalog
 * data by slug (AGENTS.md storefront publishing boundary: products are
 * data, never per-product routes). Only `storeProducts` resolve here —
 * preview products (lib/store-catalog.ts `previewStoreProducts`) are not
 * public and return 404 until they are cleared and promoted.
 *
 * Composition ported from vercel/shop's product page (MIT): Page pt-0,
 * Container, Sections, the 10-column detail grid (media col-span-6,
 * sticky info col-span-4), text-3xl title, mono price, prose
 * description, and the h-12 rounded-lg purchase button. Purchase
 * behavior and gates are unchanged.
 */
export default async function ShopProductPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const product = findStoreProduct(slug);
  if (!product) notFound();

  const related = storeProducts
    .filter((candidate) => candidate.id !== product.id)
    .sort((a, b) => Number(b.category === product.category) - Number(a.category === product.category))
    .slice(0, 4);

  return (
    <div className="flex min-h-dvh flex-col">
      <ShopNav />
      <main className="flex flex-1 flex-col min-w-0">
        <Page className="pt-0">
          <Container className="bg-background">
            <Sections>
              <div className="grid gap-10 lg:grid-cols-10 lg:items-start lg:gap-5">
                <div className="lg:col-span-6">
                  <div className="relative aspect-square overflow-hidden bg-accent">
                    {product.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={product.imageUrl}
                        alt={product.name}
                        className="absolute inset-0 size-full object-cover"
                      />
                    ) : (
                      <ImagePlaceholder className="size-full" />
                    )}
                  </div>
                </div>

                <div className="grid gap-10 lg:sticky lg:top-20 lg:col-span-4">
                  <div className="grid gap-10">
                    <div data-slot="product-info-header">
                      <h1 className="text-foreground text-3xl">{product.name}</h1>
                      <div className="mt-2 grid gap-0.5">
                        <div className="flex flex-wrap items-center gap-2.5">
                          {product.priceCents !== null ? (
                            <Price label={product.priceLabel} className="text-xl" />
                          ) : (
                            <span className="text-xl text-muted-foreground">{product.priceLabel}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="grid gap-2.5">
                      <ProductAction product={product} />
                    </div>
                  </div>

                  <div data-slot="product-info-description">
                    <div className="prose prose-sm text-foreground/80">
                      <p>{product.description}</p>
                    </div>
                  </div>

                  {product.specs && product.specs.length > 0 ? (
                    <div className="grid gap-4">
                      <h2 className="text-base font-medium">Specifications</h2>
                      <dl className="grid gap-2.5">
                        {product.specs.map((spec) => (
                          <div
                            key={spec.label}
                            className="flex items-baseline justify-between gap-5 text-sm"
                          >
                            <dt className="text-muted-foreground">{spec.label}</dt>
                            <dd className="text-right font-medium">{spec.value}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  ) : null}
                </div>
              </div>

              {related.length > 0 ? (
                <div className="grid gap-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-2xl sm:text-3xl">You may also like</h2>
                    <Link
                      href="/shop"
                      className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
                    >
                      View All
                    </Link>
                  </div>
                  <div className="grid grid-cols-2 gap-5 lg:grid-cols-4">
                    {related.map((candidate) => (
                      <StoreProductCard key={candidate.id} product={candidate} />
                    ))}
                  </div>
                </div>
              ) : null}
            </Sections>
          </Container>
        </Page>
      </main>
      <ShopFooter />
    </div>
  );
}

const buyButtonClass =
  "flex h-12 w-full items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90";

function ProductAction({ product }: { product: StoreProduct }) {
  if (product.actionType === "external") {
    return product.externalPurchaseUrl ? (
      <a href={product.externalPurchaseUrl} target="_blank" rel="noreferrer" className={buyButtonClass}>
        {product.actionLabel}
      </a>
    ) : (
      <span
        className={cn(
          buyButtonClass,
          "bg-secondary text-secondary-foreground hover:bg-secondary",
        )}
        aria-disabled="true"
      >
        Not yet available
      </span>
    );
  }
  if (product.actionType === "quote") {
    return (
      <Link
        href="/build/custom-pc"
        className="flex h-12 w-full items-center justify-center rounded-lg border bg-background px-4 text-sm font-medium transition-colors hover:bg-accent"
      >
        {product.actionLabel}
      </Link>
    );
  }
  return (
    <Link href="/shop" className={buyButtonClass}>
      {product.actionLabel} — in the shop
    </Link>
  );
}
