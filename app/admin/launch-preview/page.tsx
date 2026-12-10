import Link from "next/link";
import { previewStoreProducts } from "../../../lib/store-catalog";

// Operator-only surface (the /admin layout enforces requireAdminAuth).
// Launch candidates must never be reachable from a public route.
export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

/**
 * Private preview of the Christmas Eve launch candidates.
 *
 * Every product below is marked "Not yet available" and appears on NO
 * public surface. A product clears only when all four gates hold for
 * that exact SKU: (a) current stock verified, (b) photo rights for the
 * images used, (c) per-SKU dropship eligibility confirmed by Petra,
 * (d) a buyable Amazon listing matched to the exact model AND variant.
 * As of Dec 10, 2026, gate (c) is unconfirmed for every SKU, so nothing
 * below is cleared. First clearance wave once gates close: DMH-WT5000NEX,
 * DMH-W3050NEX, TS-WX1210A.
 */
export default function LaunchPreviewPage() {
  return (
    <main className="mx-auto max-w-6xl p-6">
      <Link href="/admin" className="text-sm underline">
        Back to admin
      </Link>
      <h1 className="mt-4 text-3xl font-semibold">Launch preview — private</h1>
      <p className="mt-2 max-w-3xl text-sm leading-6">
        Christmas Eve launch candidates from Petra. Every product here is{" "}
        <strong>Not yet available</strong> and is not linked from, or rendered on, any public
        page. Clearance requires all four gates per SKU: current stock, photo rights,
        per-SKU dropship eligibility confirmed by Petra, and a buyable Amazon listing
        matched to the exact model and variant.
      </p>
      <section className="mt-4 border border-[#deded7] bg-[#fafaf8] p-4 text-sm leading-6">
        <h2 className="font-medium">Standing holds</h2>
        <ul className="mt-2 list-inside list-disc">
          <li>
            HiBoost Home Lite — no coverage-area claim may be published (Amazon says
            4,000 sq ft, the Petra feed says 2,000; held until the manufacturer confirms
            the exact model). Copy already omits coverage.
          </li>
          <li>
            Pioneer TS-A2000LB — stays in preview regardless of other gates until UPC
            884938450447 is verified against the probable ASIN B0811X5S98.
          </li>
          <li>
            Pioneer DMH-WT6000NEX — stays in preview: feed stock (2 units) is not
            reserved stock; needs Petra&apos;s reconfirmation of stock and handling time.
          </li>
          <li>
            HiBoost 15K Smart Link — the Amazon listing found is a “Deluxe” variant whose
            model reference differs from Petra&apos;s F20G-5S-IOT; variant unmatched.
          </li>
        </ul>
      </section>

      <ul className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {previewStoreProducts.map((product) => (
          <li key={product.id} className="flex flex-col border border-[#deded7] bg-white p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="border border-[#deded7] bg-[#fafaf8] px-2 py-1 text-[11px] uppercase tracking-[0.28em]">
                {product.category}
              </span>
              <span className="border border-[#111111] px-2 py-1 text-[11px] font-medium uppercase tracking-[0.28em]">
                Not yet available
              </span>
            </div>

            {product.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={product.imageUrl}
                alt={product.name}
                loading="lazy"
                className="mt-4 aspect-square w-full border border-[#ededeb] object-cover"
              />
            ) : null}

            <h2 className="mt-4 text-lg font-medium">{product.name}</h2>
            <p className="mt-1 text-2xl font-semibold">{product.priceLabel}</p>
            <p className="mt-2 text-sm leading-6 text-[#5f5f59]">{product.description}</p>

            {product.specs && product.specs.length > 0 ? (
              <dl className="mt-4 space-y-2 border-t border-[#ededeb] pt-3 text-sm">
                {product.specs.map((spec) => (
                  <div key={spec.label} className="flex gap-2">
                    <dt className="shrink-0 font-medium">{spec.label}:</dt>
                    <dd>{spec.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}

            {product.source ? (
              <dl className="mt-4 space-y-1 border-t border-[#ededeb] pt-3 text-xs text-[#5f5f59]">
                <div className="flex gap-2">
                  <dt className="font-medium">Source:</dt>
                  <dd>
                    {product.source.provider} SKU {product.source.sku} · UPC{" "}
                    {product.source.upc} · feed {product.source.retrievedAt}
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="font-medium">Amazon match:</dt>
                  <dd>
                    {product.amazonAsin
                      ? `ASIN ${product.amazonAsin} (model-matched; evidence only — not a buy link until cleared)`
                      : "No verified ASIN match"}
                  </dd>
                </div>
              </dl>
            ) : null}
          </li>
        ))}
      </ul>
    </main>
  );
}
