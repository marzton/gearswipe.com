import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Page not found — GearSwipe",
};

/**
 * Branded 404 for the storefront, using the same chrome as the shop
 * pages (light paper surface, hairline header, tracked uppercase
 * wordmark) with the shop orange as the action color.
 */
export default function NotFound() {
  return (
    <main className="min-h-screen bg-[#fbfbf8] text-gs-ink">
      <div className="mx-auto flex min-h-screen w-full max-w-4xl flex-col px-4 py-4 sm:px-6 lg:px-8">
        <header className="flex items-center justify-between border-b border-gs-hairline py-4">
          <Link href="/" className="text-sm uppercase tracking-[0.42em] text-gs-muted">
            Gearswipe
          </Link>
          <Link href="/shop" className="border border-gs-hairline px-3 py-2 text-sm">
            Back to shop
          </Link>
        </header>

        <section className="flex flex-1 flex-col items-start justify-center py-16">
          <span className="text-xs font-semibold uppercase tracking-[0.28em] text-gs-accent-text">
            404 — Page not found
          </span>
          <h1 className="mt-4 text-4xl font-semibold tracking-[-0.05em]">
            This page took a wrong swipe.
          </h1>
          <p className="mt-4 max-w-xl text-base leading-8 text-gs-muted">
            The page you were looking for doesn&apos;t exist or has moved.
            The shop is still right where you left it.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              href="/shop"
              className="bg-[#ff5a1f] px-4 py-3 text-sm font-medium text-[#111111]"
            >
              Browse the shop
            </Link>
            <Link href="/" className="border border-gs-hairline px-4 py-3 text-sm">
              Go home
            </Link>
          </div>
        </section>
      </div>
    </main>
  );
}
