import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { ShopFooter, ShopNav } from "../../../components/shop-chrome";
import { Container } from "../../../components/ui/container";
import { ImagePlaceholder } from "../../../components/ui/image-placeholder";
import { Page } from "../../../components/ui/page";
import { Sections } from "../../../components/ui/sections";
import { fetchMedusaProducts, medusaPilotConfig, type CatalogProduct } from "../../../lib/medusa-catalog";
import { SiteHeader } from "../../../components/SiteHeader";
import { SiteFooter } from "../../../components/SiteFooter";

export const dynamic = "force-dynamic";
// This route is for the browse-only pilot, not production search.
export const metadata = { robots: { index: false, follow: false } };

/**
 * Medusa pilot product page in the vercel/shop framework composition
 * (MIT): same detail grid as the storefront product page. Browse-only —
 * "Catalog preview — not yet for sale", no purchase controls, and
 * unpublished (draft) products 404 through the adapter.
 */
export default async function ProductPage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  let config: ReturnType<typeof medusaPilotConfig>;
  try {
    config = medusaPilotConfig((await headers()).get("host") ?? "");
  } catch {
    return (
      <main className="min-h-screen bg-gs-paper text-gs-ink">
        <SiteHeader />
        <div className="p-6"><h1>Catalog temporarily unavailable</h1><Link href="/shop">Back to shop</Link></div>
      </main>
    );
  }
  if (!config) notFound();
  let product: CatalogProduct | undefined;
  try {
    [product] = (await fetchMedusaProducts(config, { handle })).products;
  } catch {
    return (
      <main className="min-h-screen bg-gs-paper text-gs-ink">
        <SiteHeader />
        <div className="p-6"><h1>Catalog temporarily unavailable</h1><Link href="/shop">Back to shop</Link></div>
      </main>
    );
  }
  if (!product) notFound();
  return (
    <main className="min-h-screen bg-gs-paper text-gs-ink">
      <SiteHeader />
      <div className="mx-auto max-w-4xl p-6">
        <Link className="underline" href="/shop">Back to shop</Link>
        <h1 className="mt-6 text-3xl font-semibold">{product.title}</h1>
        {product.description && <p className="mt-4 whitespace-pre-line">{product.description}</p>}
        {product.variants.length > 0 && (
          <section className="mt-6">
            <h2 className="font-medium">Variants</h2>
            <ul className="list-inside list-disc">
              {product.variants.map((variant, i) => <li key={i}>{variant}</li>)}
            </ul>
          </section>
        )}
        <p className="mt-6">Catalog preview only. Ordering is disabled.</p>
      </div>
      <SiteFooter />
    </main>
  );
}
