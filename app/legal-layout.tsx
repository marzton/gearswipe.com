import Link from "next/link";
import type { ReactNode } from "react";
import { SkipLink } from "../components/skip-link";

type LegalLayoutProps = {
  title: string;
  eyebrow: string;
  children: ReactNode;
};

export function LegalLayout({ title, eyebrow, children }: LegalLayoutProps) {
  return (
    <main id="main-content" tabIndex={-1} className="min-h-screen bg-[#F2F0EA] px-6 py-10 text-[#111111] sm:px-12 sm:py-14">
      <SkipLink />
      <div className="mx-auto max-w-3xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-black/15 pb-6">
          <Link href="/" className="text-sm font-semibold uppercase tracking-[0.12em] hover:text-gs-accent-text">
            GearSwipe
          </Link>
          <nav aria-label="Legal navigation" className="flex flex-wrap gap-4 text-sm text-[#5f5f59]">
            <Link href="/faq" className="hover:text-gs-accent-text">FAQ</Link>
            <Link href="/shipping" className="hover:text-gs-accent-text">Shipping</Link>
            <Link href="/returns" className="hover:text-gs-accent-text">Returns</Link>
            <Link href="/privacy" className="hover:text-gs-accent-text">Privacy</Link>
            <Link href="/terms" className="hover:text-gs-accent-text">Terms</Link>
            <Link href="/accessibility" className="hover:text-gs-accent-text">Accessibility</Link>
          </nav>
        </header>
        <article className="py-12">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-gs-accent-text">{eyebrow}</p>
          <h1 className="mt-3 text-4xl font-semibold tracking-tight sm:text-6xl">{title}</h1>
          <div className="mt-10 space-y-7 text-[1rem] leading-7 text-[#34342f] [&_h2]:mt-10 [&_h2]:text-2xl [&_h2]:font-semibold [&_a]:text-[#a63817] [&_a]:underline [&_a]:underline-offset-4">
            {children}
          </div>
        </article>
        <footer className="border-t border-black/15 py-6 text-sm text-[#5f5f59]">
          <Link href="/legal" className="hover:text-gs-accent-text">Legal &amp; trust</Link>
        </footer>
      </div>
    </main>
  );
}
