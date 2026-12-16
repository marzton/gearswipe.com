import Link from "next/link";
import { headers } from "next/headers";
import { ContactForm, SubscribeForm } from "../../components/mail-forms";
import { StorefrontCatalog } from "../../components/storefront-catalog";
import { getRuntimeEnv } from "../../db";
import type { D1Like } from "../../lib/license-pool";
import { loadShopProducts } from "../../lib/shop-catalog";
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
        <main className="mx-auto max-w-6xl p-6">
          <Link href="/">GearSwipe</Link>
          <h1 className="mt-4 text-3xl font-semibold">GearSwipe catalog preview</h1>
          <p>Browse-only staging catalog. Ordering is disabled.</p>
          {catalog.products.length === 0 && <p className="mt-6">No products published to this channel.</p>}
          <ul className="mt-6 grid gap-4 md:grid-cols-3">
            {catalog.products.map((product) => (
              <li key={product.handle} className="border p-4">
                <Link className="font-semibold underline" href={`/products/${product.handle}`}>{product.title}</Link>
                {product.description && <p className="mt-2 line-clamp-3">{product.description}</p>}
              </li>
            ))}
          </ul>
          <nav aria-label="Catalog pages" className="mt-6 flex gap-4">
            {page > 1 && <Link href={`/shop?page=${page - 1}`}>Previous</Link>}
            {catalog.more && <Link href={`/shop?page=${page + 1}`}>Next</Link>}
          </nav>
        </main>
      );
    }
  } catch {
    return <main className="p-6"><h1>Catalog temporarily unavailable</h1><p>Please try again later.</p></main>;
  }
  // Static catalog plus operator-listed inventory; falls back to the static
  // catalog alone if the database lookup fails.
  const products = await loadShopProducts(getRuntimeEnv()?.DB as unknown as D1Like | undefined);

  return (
    <main className="min-h-screen bg-[#fbfbf8] text-gs-ink">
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
          <p className="mt-4 max-w-2xl text-base leading-8 text-[#5f5f59]">
            Fixed-price products move directly to cart checkout. Custom systems open a quote
            workflow instead of pretending to have a static price.
          </p>
        </section>

        <StorefrontCatalog
          eyebrow="Store inventory"
          title="Shop by category."
          description="Pick fixed-price items, keep custom builds in the quote lane, and move straight to checkout when you’re ready."
          products={products}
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
              <p className="mt-3 max-w-md text-sm leading-7 text-[#5f5f59]">
                Gearswipe is a focused tech storefront for practical products.
                Questions about an order or a product?{" "}
                <Link href="#contact" className="text-gs-ink underline">
                  Talk to Gearswipe
                </Link>
                .
              </p>
              <p className="mt-4 flex flex-wrap gap-4 text-sm text-gs-ink">
                <Link href="/faq">FAQ</Link>
                <Link href="/shipping">Shipping</Link>
                <Link href="/returns">Returns</Link>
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
