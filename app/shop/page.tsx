import Link from "next/link";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { ContactForm } from "../../components/mail-forms";
import { StorefrontCatalog } from "../../components/storefront-catalog";
import { getRuntimeEnv } from "../../db";
import type { D1Like } from "../../lib/license-pool";
import { loadShopProducts } from "../../lib/shop-catalog";
import { fetchMedusaProducts, medusaPilotConfig } from "../../lib/medusa-catalog";
import { SiteHeader } from "../../components/SiteHeader";
import { SiteFooter } from "../../components/SiteFooter";

export const dynamic = "force-dynamic";

const shopDescription =
  "The clean catalog: fixed-price products move directly to cart checkout, and custom systems open a quote workflow instead of pretending to have a static price.";

export const metadata: Metadata = {
  // `absolute` bypasses the root layout's "%s — GearSwipe" template so the
  // rendered title is exactly "Shop | GearSwipe".
  title: { absolute: "Shop | GearSwipe" },
  description: shopDescription,
  openGraph: {
    title: "Shop | GearSwipe",
    description: shopDescription,
    type: "website",
  },
};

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
          <SiteHeader />
          <div className="mx-auto max-w-6xl p-6">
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
          </div>
        </main>
      );
    }
  } catch {
    return (
      <main className="min-h-screen bg-gs-paper text-gs-ink">
        <SiteHeader />
        <div className="p-6"><h1>Catalog temporarily unavailable</h1><p>Please try again later.</p></div>
      </main>
    );
  }
  // Static catalog plus operator-listed inventory; falls back to the static
  // catalog alone if the database lookup fails.
  const products = await loadShopProducts(getRuntimeEnv()?.DB as unknown as D1Like | undefined);

  return (
    <main className="min-h-screen bg-gs-paper text-gs-ink">
      <SiteHeader />
      <div className="mx-auto flex w-full max-w-6xl flex-col px-4 py-4 sm:px-6 lg:px-8">
        <section className="py-8">
          <p className="text-[11px] uppercase tracking-[0.3em] text-gs-muted">Shop</p>
          <h1 className="mt-3 text-[clamp(2.25rem,7vw,3rem)] font-semibold leading-tight tracking-[-0.05em]">The clean catalog.</h1>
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
      </div>
      <SiteFooter />
    </main>
  );
}
