import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { ShopFooter, ShopNav } from "../../../components/shop-chrome";
import { Container } from "../../../components/ui/container";
import { ImagePlaceholder } from "../../../components/ui/image-placeholder";
import { Page } from "../../../components/ui/page";
import { Sections } from "../../../components/ui/sections";
import { fetchMedusaProducts, medusaPilotConfig, type CatalogProduct } from "../../../lib/medusa-catalog";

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
    <div className="flex min-h-dvh flex-col">
      <ShopNav />
      <main className="flex flex-1 flex-col min-w-0">
        <Page className="pt-0">
          <Container className="bg-background">
            <Sections>
              <Link
                href="/shop"
                className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
              >
                Back to shop
              </Link>
              <div className="grid gap-10 lg:grid-cols-10 lg:items-start lg:gap-5">
                <div className="lg:col-span-6">
                  <div className="relative aspect-square overflow-hidden bg-accent">
                    {product.thumbnail ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={product.thumbnail}
                        alt={product.title}
                        className="absolute inset-0 size-full object-cover"
                      />
                    ) : (
                      <ImagePlaceholder className="size-full" />
                    )}
                  </div>
                </div>
                <div className="grid gap-10 lg:sticky lg:top-20 lg:col-span-4">
                  <div data-slot="product-info-header">
                    <h1 className="text-foreground text-3xl">{product.title}</h1>
                  </div>
                  <div className="rounded-lg bg-accent px-4 py-3 text-sm text-foreground">
                    Catalog preview — not yet for sale. Ordering is disabled.
                  </div>
                  {product.description && (
                    <div data-slot="product-info-description">
                      <div className="prose prose-sm text-foreground/80">
                        <p className="whitespace-pre-line">{product.description}</p>
                      </div>
                    </div>
                  )}
                  {product.variants.length > 0 && (
                    <div className="grid gap-4">
                      <h2 className="text-base font-medium">Variants</h2>
                      <ul className="grid gap-2 text-sm text-muted-foreground">
                        {product.variants.map((variant, i) => (
                          <li key={i}>{variant}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            </Sections>
          </Container>
        </Page>
      </main>
      <ShopFooter />
    </div>
  );
}

function Unavailable() {
  return (
    <div className="flex min-h-dvh flex-col">
      <ShopNav />
      <main className="flex flex-1 flex-col min-w-0">
        <Page>
          <Container>
            <Sections>
              <h1 className="text-3xl sm:text-4xl">Catalog temporarily unavailable</h1>
              <p className="text-base text-muted-foreground">
                Please try again later.{" "}
                <Link href="/shop" className="text-foreground underline underline-offset-4">
                  Back to shop
                </Link>
              </p>
            </Sections>
          </Container>
        </Page>
      </main>
      <ShopFooter />
    </div>
  );
}
