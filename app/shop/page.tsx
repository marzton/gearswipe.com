import Link from "next/link";
import { headers } from "next/headers";
import { ContactForm, SubscribeForm } from "../../components/mail-forms";
import { StoreProductCard } from "../../components/product-card";
import { ShopFooter, ShopNav } from "../../components/shop-chrome";
import { StorefrontCatalog } from "../../components/storefront-catalog";
import { Container } from "../../components/ui/container";
import { ImagePlaceholder } from "../../components/ui/image-placeholder";
import { Page } from "../../components/ui/page";
import { Sections } from "../../components/ui/sections";
import { storeProducts } from "../../lib/store-catalog";
import { fetchMedusaProducts, medusaPilotConfig, type CatalogProduct } from "../../lib/medusa-catalog";

export const dynamic = "force-dynamic";

/**
 * Shop surfaces rebuilt on the vercel/shop framework (MIT): the sticky
 * Nav, Page/Container/Sections layout primitives, the ProductsGrid and
 * ProductCard structure, and the framework footer. Catalog data, the
 * Medusa preview gate, and the mail forms are unchanged.
 */
export default async function ShopPage({ searchParams }: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  try {
    const config = medusaPilotConfig((await headers()).get("host") ?? "");
    if (config) {
      const rawPage = (await searchParams).page;
      const page = typeof rawPage === "string" && /^\d{1,5}$/.test(rawPage)
        ? Math.min(10000, Math.max(1, Number(rawPage))) : 1;
      const catalog = await fetchMedusaProducts(config, { page });
      return (
        <div className="flex min-h-dvh flex-col">
          <ShopNav />
          <main className="flex flex-1 flex-col min-w-0">
            <Page>
              <Container>
                <Sections>
                  <div className="grid gap-4">
                    <h1 className="text-3xl sm:text-4xl">GearSwipe catalog preview</h1>
                    <p className="max-w-2xl text-base text-muted-foreground">
                      Catalog preview — not yet for sale. Browse-only staging catalog.
                      Ordering is disabled.
                    </p>
                  </div>
                  {catalog.products.length === 0 && (
                    <p className="text-base text-muted-foreground">No products published to this channel.</p>
                  )}
                  <div className="grid grid-cols-2 gap-5 lg:grid-cols-4">
                    {catalog.products.map((product) => (
                      <MedusaProductCard key={product.handle} product={product} />
                    ))}
                  </div>
                  <nav aria-label="Catalog pages" className="flex gap-5">
                    {page > 1 && (
                      <Link
                        href={`/shop?page=${page - 1}`}
                        className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
                      >
                        Previous
                      </Link>
                    )}
                    {catalog.more && (
                      <Link
                        href={`/shop?page=${page + 1}`}
                        className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
                      >
                        Next
                      </Link>
                    )}
                  </nav>
                </Sections>
              </Container>
            </Page>
          </main>
          <ShopFooter />
        </div>
      );
    }
  } catch {
    return (
      <div className="flex min-h-dvh flex-col">
        <ShopNav />
        <main className="flex flex-1 flex-col min-w-0">
          <Page>
            <Container>
              <Sections>
                <h1 className="text-3xl sm:text-4xl">Catalog temporarily unavailable</h1>
                <p className="text-base text-muted-foreground">Please try again later.</p>
              </Sections>
            </Container>
          </Page>
        </main>
        <ShopFooter />
      </div>
    );
  }
  return (
    <div className="flex min-h-dvh flex-col">
      <ShopNav />
      <main className="flex flex-1 flex-col min-w-0">
        <Page>
          <Container>
            <Sections>
              <div className="grid gap-4">
                <h1 className="text-4xl sm:text-5xl">The clean catalog.</h1>
                <p className="max-w-2xl text-base text-muted-foreground">
                  Fixed-price products move directly to cart checkout. Custom systems open a quote
                  workflow instead of pretending to have a static price.
                </p>
              </div>

              <StorefrontCatalog
                eyebrow="Store inventory"
                title="Shop by category."
                description="Pick fixed-price items, keep custom builds in the quote lane, and move straight to checkout when you’re ready."
                products={storeProducts}
              />

              <section id="contact" className="scroll-mt-20">
                <ContactForm />
              </section>
            </Sections>
          </Container>
        </Page>
      </main>
      <ShopFooter>
        <div className="grid gap-4">
          <p className="max-w-md text-sm leading-6 text-muted-foreground">
            Gearswipe is a focused tech storefront for practical products. Questions about an
            order or a product?{" "}
            <Link href="#contact" className="text-foreground underline underline-offset-4">
              Talk to Gearswipe
            </Link>
            .
          </p>
          <SubscribeForm />
        </div>
      </ShopFooter>
    </div>
  );
}

function MedusaProductCard({ product }: { product: CatalogProduct }) {
  return (
    <article data-slot="product-card" className="relative flex flex-col h-full overflow-hidden">
      <div data-slot="product-card-image-container" className="flex flex-col">
        <div data-slot="product-card-image" className="relative aspect-square overflow-hidden bg-accent">
          <Link href={`/products/${product.handle}`} aria-label={product.title} className="absolute inset-0">
            {product.thumbnail ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={product.thumbnail}
                alt={product.title}
                className="absolute inset-0 size-full object-cover"
                loading="lazy"
              />
            ) : (
              <ImagePlaceholder className="size-full" />
            )}
          </Link>
        </div>
        <div data-slot="product-card-content" className="flex flex-col flex-1 py-2.5">
          <h3
            data-slot="product-card-title"
            className="text-sm font-medium text-foreground line-clamp-1"
          >
            <Link href={`/products/${product.handle}`}>{product.title}</Link>
          </h3>
          <p className="text-sm text-muted-foreground">Catalog preview — not yet for sale</p>
        </div>
      </div>
    </article>
  );
}
