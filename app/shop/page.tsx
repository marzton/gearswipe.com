import Link from "next/link";
import { headers } from "next/headers";
import { ContactForm, SubscribeForm } from "../../components/mail-forms";
import { ProductCard } from "../../components/product-card";
import { StorefrontCatalog } from "../../components/storefront-catalog";
import { storeProducts } from "../../lib/store-catalog";
import { fetchMedusaProducts, medusaPilotConfig } from "../../lib/medusa-catalog";

export const dynamic = "force-dynamic";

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
        <main className="min-h-screen bg-gs-paper text-gs-ink">
          <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6 lg:px-8">
            <header className="flex items-center justify-between border-b border-gs-hairline py-4">
              <Link href="/" className="gs-label text-gs-muted">
                Gearswipe
              </Link>
              <span className="border border-gs-hairline bg-gs-surface px-3 py-2 text-sm">
                Catalog preview
              </span>
            </header>

            <section className="py-8">
              <p className="gs-label text-gs-muted">Shop</p>
              <h1 className="mt-3 text-4xl font-semibold tracking-[-0.05em]">
                GearSwipe catalog preview
              </h1>
              <div className="mt-5 border border-gs-hairline bg-gs-surface p-4">
                <p className="gs-label text-gs-faint">Catalog preview — not yet for sale</p>
                <p className="mt-2 text-sm leading-7 text-gs-body">
                  Browse-only staging catalog. Ordering is disabled on every product in
                  this preview; nothing here can be added to a cart or checked out.
                </p>
              </div>
            </section>

            {catalog.products.length === 0 && (
              <p className="border border-gs-hairline bg-gs-surface p-4 text-sm text-gs-body">
                No products published to this channel.
              </p>
            )}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {catalog.products.map((product) => (
                <ProductCard
                  key={product.handle}
                  title={product.title}
                  href={`/products/${product.handle}`}
                  imageUrl={product.thumbnail ?? undefined}
                  description={product.description ?? undefined}
                  clampDescription
                  availability={{ label: "Not yet for sale", tone: "preview" }}
                  note="Catalog preview — not yet for sale"
                />
              ))}
            </div>
            <nav aria-label="Catalog pages" className="mt-8 flex gap-2 border-t border-gs-hairline pt-6">
              {page > 1 && (
                <Link
                  href={`/shop?page=${page - 1}`}
                  className="border border-gs-hairline bg-gs-surface px-3 py-2 text-sm text-gs-ink"
                >
                  Previous
                </Link>
              )}
              {catalog.more && (
                <Link
                  href={`/shop?page=${page + 1}`}
                  className="border border-gs-hairline bg-gs-surface px-3 py-2 text-sm text-gs-ink"
                >
                  Next
                </Link>
              )}
            </nav>
          </div>
        </main>
      );
    }
  } catch {
    return (
      <main className="min-h-screen bg-gs-paper p-6 text-gs-ink">
        <h1 className="text-2xl font-semibold">Catalog temporarily unavailable</h1>
        <p className="mt-2 text-sm text-gs-body">Please try again later.</p>
      </main>
    );
  }
  return (
    <main className="min-h-screen bg-gs-paper text-gs-ink">
      <div className="mx-auto flex min-h-screen w-full max-w-6xl flex-col px-4 py-4 sm:px-6 lg:px-8">
        <header className="flex items-center justify-between border-b border-gs-hairline py-4">
          <Link href="/" className="text-sm uppercase tracking-[0.42em] text-gs-muted">
            Gearswipe
          </Link>
          <div className="flex gap-2">
            <Link href="#contact" className="border border-gs-hairline px-3 py-2 text-sm">
              Contact
            </Link>
            <Link href="/cart" className="border border-gs-hairline px-3 py-2 text-sm">
              Cart
            </Link>
            <Link href="/signup" className="border border-gs-hairline px-3 py-2 text-sm">
              Sign up
            </Link>
            <Link
              href="/admin"
              className="border border-gs-ink bg-gs-ink px-3 py-2 text-sm text-white"
            >
              Admin
            </Link>
          </div>
        </header>

        <section className="py-8">
          <p className="text-[11px] uppercase tracking-[0.42em] text-gs-muted">Shop</p>
          <h1 className="mt-3 text-5xl font-semibold tracking-[-0.06em]">The clean catalog.</h1>
          <p className="mt-4 max-w-2xl text-base leading-8 text-gs-body">
            Fixed-price products move directly to cart checkout. Custom systems open a quote
            workflow instead of pretending to have a static price.
          </p>
        </section>

        <StorefrontCatalog
          eyebrow="Store inventory"
          title="Shop by category."
          description="Pick fixed-price items, keep custom builds in the quote lane, and move straight to checkout when you’re ready."
          products={storeProducts}
        />

        <section id="contact" className="border-t border-gs-hairline py-8">
          <ContactForm />
        </section>

        <footer className="mt-auto border-t border-gs-hairline py-8">
          <div className="grid gap-4 lg:grid-cols-[1.15fr_0.85fr]">
            <div>
              <p className="text-[11px] uppercase tracking-[0.42em] text-gs-muted">
                Gearswipe
              </p>
              <p className="mt-3 max-w-md text-sm leading-7 text-gs-body">
                Gearswipe is a focused tech storefront for practical products.
                Questions about an order or a product?{" "}
                <Link href="#contact" className="text-gs-ink underline">
                  Talk to Gearswipe
                </Link>
                .
              </p>
              <p className="mt-4 flex gap-4 text-sm text-gs-ink">
                <Link href="/privacy">Privacy</Link>
                <Link href="/terms">Terms</Link>
                <Link href="/accessibility">Accessibility</Link>
              </p>
            </div>
            <SubscribeForm />
          </div>
        </footer>
      </div>
    </main>
  );
}
