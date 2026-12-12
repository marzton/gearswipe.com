import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { fetchMedusaProducts, medusaPilotConfig, type CatalogProduct } from "../../../lib/medusa-catalog";

export const dynamic = "force-dynamic";
// This route is for the browse-only pilot, not production search.
export const metadata = { robots: { index: false, follow: false } };

function Unavailable() {
  return (
    <main className="min-h-screen bg-gs-paper p-6 text-gs-ink">
      <h1 className="text-2xl font-semibold">Catalog temporarily unavailable</h1>
      <p className="mt-2 text-sm text-gs-body">
        Please try again later. <Link className="underline" href="/shop">Back to shop</Link>
      </p>
    </main>
  );
}

export default async function ProductPage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  let config: ReturnType<typeof medusaPilotConfig>;
  try {
    config = medusaPilotConfig((await headers()).get("host") ?? "");
  } catch {
    return <Unavailable />;
  }
  if (!config) notFound();
  let product: CatalogProduct | undefined;
  try {
    [product] = (await fetchMedusaProducts(config, { handle })).products;
  } catch {
    return <Unavailable />;
  }
  if (!product) notFound();
  return (
    <main className="min-h-screen bg-gs-paper text-gs-ink">
      <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6 lg:px-8">
        <header className="flex items-center justify-between border-b border-gs-hairline py-4">
          <Link href="/shop" className="gs-label text-gs-muted">
            Back to shop
          </Link>
          <span className="border border-gs-hairline bg-gs-surface px-3 py-2 text-sm">
            Catalog preview
          </span>
        </header>

        <div className="grid gap-6 py-8 lg:grid-cols-2">
          {/* Gallery (docs/SHOP-UX-PLAN.md §4.2; VERCEL-SHOP-ALIGNMENT §1.2) */}
          <div className="relative border border-gs-hairline bg-gs-surface">
            {product.thumbnail ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={product.thumbnail}
                alt={product.title}
                className="aspect-square w-full object-cover"
              />
            ) : (
              <div className="flex aspect-square w-full items-center justify-center px-6 text-center">
                <span className="gs-label text-gs-faint">GearSwipe</span>
              </div>
            )}
            <span className="absolute bottom-3 left-3 border border-gs-hairline bg-gs-paper px-2 py-1 text-[11px] uppercase tracking-[0.28em] text-gs-body">
              Not yet for sale
            </span>
          </div>

          <div>
            <p className="gs-label text-gs-faint">Catalog preview</p>
            <h1 className="mt-3 text-4xl font-semibold tracking-[-0.05em]">{product.title}</h1>

            {/* Price + availability: preview products carry no price and no
                buy controls until their cutover gates pass (plan §3). */}
            <div className="mt-6 border border-gs-hairline bg-gs-surface p-4">
              <p className="gs-label text-gs-faint">Price</p>
              <p className="mt-2 text-xl font-semibold">Catalog preview — not yet for sale</p>
              <p className="mt-2 text-sm leading-7 text-gs-body">
                Availability: not yet for sale. This product is part of the browse-only
                catalog preview; ordering is disabled and there are no cart or checkout
                controls for it.
              </p>
            </div>

            {product.variants.length > 0 && (
              <section className="mt-6">
                <h2 className="gs-label text-gs-faint">Variants</h2>
                <ul className="mt-3 flex flex-wrap gap-2">
                  {product.variants.map((variant, i) => (
                    <li
                      key={i}
                      className="border border-gs-hairline bg-gs-surface px-3 py-2 text-sm"
                    >
                      {variant}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {product.description && (
              <section className="mt-6">
                <h2 className="gs-label text-gs-faint">About</h2>
                <p className="mt-3 whitespace-pre-line text-sm leading-7 text-gs-body">
                  {product.description}
                </p>
              </section>
            )}

            {/* Delivery block: no delivery is offered for preview products —
                physical products are not sold yet (plan §4.2), so the block
                states that plainly instead of promising a flow that does
                not exist. */}
            <section className="mt-6 border-t border-gs-hairline pt-6">
              <h2 className="gs-label text-gs-faint">Delivery</h2>
              <p className="mt-3 text-sm leading-7 text-gs-body">
                No delivery is offered for this product. It appears in the catalog
                preview only — when preview products become available for purchase,
                their delivery terms will be stated here before any sale opens.
              </p>
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}
