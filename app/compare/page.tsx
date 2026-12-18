import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "../../components/SiteHeader";
import { SiteFooter } from "../../components/SiteFooter";
import { getRuntimeEnv } from "../../db";
import { loadCompareGroups, type CompareGroup } from "../../lib/compare-specs";
import type { D1Like } from "../../lib/license-pool";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Compare — GearSwipe",
  description:
    "Side-by-side specs and prices for the car stereos, subwoofers and signal boosters GearSwipe sells.",
};

const display = "font-[family-name:var(--font-oswald)]";
const mono = "font-[family-name:var(--font-plex-mono)]";
const LINE = "border-[rgba(17,17,17,0.14)]";

/**
 * /compare: one side-by-side table per category of products that are
 * actually for sale. Products and specs come from listed inventory
 * (lib/compare-specs.ts), never from this file, so a newly listed product
 * joins its table without a code change.
 */
export default async function ComparePage() {
  const groups = await loadCompareGroups(getRuntimeEnv()?.DB as unknown as D1Like | undefined);

  return (
    <main id="main-content" tabIndex={-1} className="min-h-screen bg-[#F2F0EA] text-[#111111]">
      <SiteHeader />

      <section className="px-6 pb-10 pt-14 sm:px-12">
        <div className="mx-auto max-w-[1240px]">
          <p className={`${mono} text-xs font-semibold uppercase tracking-[0.12em] text-gs-accent-text`}>
            Compare
          </p>
          <h1
            className={`${display} mt-4 max-w-[760px] text-[40px] font-bold uppercase leading-[1.02] tracking-[-0.01em] sm:text-[64px]`}
          >
            Side by side, before you buy.
          </h1>
          <p className="mt-5 max-w-[60ch] text-[15px] leading-[1.65] text-[#3d3d3a]">
            Every product we sell, lined up against the others in its category. Specs are taken
            from the maker&apos;s listing through our supplier. A dash means the listing doesn&apos;t
            say, so we don&apos;t guess.
          </p>

          {groups.length > 0 ? (
            <nav aria-label="Comparison categories" className="mt-8 flex flex-wrap gap-2">
              {groups.map((group) => (
                <a
                  key={group.id}
                  href={`#${group.id}`}
                  className={`${mono} border border-[#111111] px-4 py-3 text-xs font-semibold uppercase tracking-[0.09em] transition hover:border-[#FF5A1F] hover:text-gs-accent-text`}
                >
                  {group.title} <span className="text-gs-muted">· {group.products.length}</span>
                </a>
              ))}
            </nav>
          ) : null}
        </div>
      </section>

      {groups.length === 0 ? (
        <section className={`border-t ${LINE} px-6 py-16 sm:px-12`}>
          <div className="mx-auto max-w-[1240px]">
            <p className="max-w-[52ch] text-[15px] leading-[1.65]">
              Nothing to compare right now. Comparisons appear here once at least two products in
              the same category are in stock.
            </p>
            <Link
              href="/shop"
              className={`${mono} mt-6 inline-block border border-[#111111] bg-[#111111] px-6 py-4 text-xs font-semibold uppercase tracking-[0.09em] text-[#F2F0EA] transition hover:border-[#FF5A1F] hover:bg-[#FF5A1F] hover:text-[#111111]`}
            >
              Go to the shop
            </Link>
          </div>
        </section>
      ) : (
        groups.map((group) => <CompareTable key={group.id} group={group} />)
      )}

      <SiteFooter />
    </main>
  );
}

function CompareTable({ group }: { group: CompareGroup }) {
  const labelCell = `sticky left-0 z-10 bg-[#F2F0EA] ${mono} w-[118px] min-w-[118px] border-r ${LINE} py-3 pr-3 text-left align-top text-xs font-semibold uppercase tracking-[0.1em] text-gs-muted sm:w-[170px] sm:min-w-[170px]`;
  const valueCell = "min-w-[150px] px-4 py-3 align-top text-sm leading-[1.4]";

  return (
    <section id={group.id} className={`scroll-mt-24 border-t ${LINE} px-6 py-14 sm:px-12`}>
      <div className="mx-auto max-w-[1240px]">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2
            className={`${display} text-[34px] font-bold uppercase leading-none tracking-[-0.005em] sm:text-[48px]`}
          >
            {group.title}
          </h2>
          <p className={`${mono} text-xs uppercase tracking-[0.08em] text-gs-muted`}>
            {group.products.length} in stock · lowest price first
          </p>
        </div>
        <p className="mt-3 max-w-[62ch] text-sm leading-[1.6] text-[#3d3d3a]">{group.intro}</p>

        <div className={`mt-8 overflow-x-auto border-y ${LINE}`}>
          <table className="w-full border-collapse">
            <caption className="sr-only">{group.title} compared side by side</caption>
            <thead>
              <tr className={`border-b ${LINE}`}>
                <th scope="col" className={labelCell}>
                  <span className="sr-only">Spec</span>
                </th>
                {group.products.map(({ product, model }) => (
                  <th key={product.id} scope="col" className={`${valueCell} text-left font-normal`}>
                    <Link href={`/shop/${product.id}`} className="group block">
                      {product.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={product.imageUrl}
                          alt=""
                          loading="lazy"
                          className={`aspect-square w-full max-w-[160px] border ${LINE} bg-white object-contain`}
                        />
                      ) : null}
                      {model ? (
                        <span className={`${mono} mt-3 block text-xs uppercase tracking-[0.08em] text-gs-accent-text`}>
                          {model}
                        </span>
                      ) : null}
                      <span className="mt-1 block text-[13px] font-semibold leading-[1.35] transition group-hover:text-gs-accent-text">
                        {product.name}
                      </span>
                    </Link>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className={`border-b ${LINE} bg-[rgba(17,17,17,0.045)]`}>
                <th scope="row" className={`${labelCell} bg-[#E8E6E0]`}>
                  Price
                </th>
                {group.products.map(({ product }) => (
                  <td key={product.id} className={`${valueCell} ${display} text-[22px] font-semibold`}>
                    {product.priceLabel}
                  </td>
                ))}
              </tr>
              {group.rowLabels.map((label, rowIndex) => (
                <tr key={label} className={`border-b ${LINE}`}>
                  <th scope="row" className={labelCell}>
                    {label}
                  </th>
                  {group.products.map(({ product, cells }) => {
                    const value = cells[rowIndex]?.value ?? null;
                    return (
                      <td key={product.id} className={valueCell}>
                        {value ?? (
                          <span className="text-gs-muted" title="Not stated in the maker's listing">
                            <span aria-hidden="true">—</span>
                            <span className="sr-only">Not listed</span>
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr>
                <th scope="row" className={labelCell}>
                  <span className="sr-only">Product page</span>
                </th>
                {group.products.map(({ product }) => (
                  <td key={product.id} className={`${valueCell} py-4`}>
                    <Link
                      href={`/shop/${product.id}`}
                      className={`${mono} inline-block border border-[#111111] px-4 py-3 text-xs font-semibold uppercase tracking-[0.09em] transition hover:border-[#FF5A1F] hover:bg-[#FF5A1F]`}
                      aria-label={`View ${product.name}`}
                    >
                      View
                    </Link>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
