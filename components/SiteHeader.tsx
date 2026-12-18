"use client";

import Link from "next/link";
import { useState } from "react";
import { AccountControls } from "./account-controls";
import { useCartCount } from "./use-cart-count";

// Journal left the top menu (Rob, Dec 16, 2026) and stays linked from the
// footer. The custom PC build page was removed (Rob, Dec 18, 2026).
const NAV_LINKS = [
  { label: "Shop", href: "/shop" },
  { label: "Field Tests", href: "/#field-tests" },
  { label: "Compare", href: "/compare" },
  { label: "Rewards", href: "/rewards" },
];

const display = "font-[family-name:var(--font-oswald)]";
const mono = "font-[family-name:var(--font-plex-mono)]";

/** The swipe mark: two overlapping chevrons, off-white over orange. */
function Mark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className="flex-none">
      <rect width="40" height="40" fill="#111111" />
      <path d="M8 10 L22 20 L8 30" stroke="#F2F0EA" strokeWidth="4.5" strokeLinecap="square" fill="none" />
      <path d="M18 10 L32 20 L18 30" stroke="#FF5A1F" strokeWidth="4.5" strokeLinecap="square" fill="none" />
    </svg>
  );
}

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const cartCount = useCartCount();
  const cartLabel = cartCount > 0 ? `Cart (${cartCount})` : "Cart";

  return (
    <header className="sticky top-0 z-40 border-b border-[rgba(17,17,17,0.14)] bg-[#F2F0EA]/95 backdrop-blur">
      <div className="mx-auto flex max-w-[1240px] items-center justify-between px-6 py-5 sm:px-12">
        <Link href="/" className="flex items-center gap-3" aria-label="GearSwipe home">
          <Mark />
          <span className={`${display} text-xl font-bold uppercase tracking-[-0.01em]`}>
            GearSwipe
          </span>
        </Link>

        <nav
          className={`${mono} hidden items-center gap-x-7 text-[11px] uppercase tracking-[0.1em] lg:flex`}
          aria-label="Primary navigation"
        >
          {NAV_LINKS.map((link) => (
            <Link key={link.href} href={link.href} className="transition hover:text-[#FF5A1F]">
              {link.label}
            </Link>
          ))}
        </nav>

        <div className="hidden items-center gap-3 lg:flex">
          <Link
            href="/cart"
            className={`${mono} border border-[#111111] px-4 py-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] transition hover:border-[#FF5A1F] hover:text-[#FF5A1F]`}
          >
            {cartLabel}
          </Link>
          <AccountControls />
        </div>

        <div className="flex items-center gap-2 lg:hidden">
        {/* On phones the cart stays one tap away, outside the menu. */}
        <Link
          href="/cart"
          aria-label={cartCount > 0 ? `Cart, ${cartCount} items` : "Cart"}
          className={`${mono} flex h-10 items-center border border-[#111111] px-3 text-[11px] font-semibold uppercase tracking-[0.08em]`}
        >
          {cartLabel}
        </Link>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls="gs-mobile-nav"
          aria-label={open ? "Close menu" : "Open menu"}
          className="flex h-10 w-10 flex-none items-center justify-center border border-[#111111]"
        >
          <svg width="18" height="14" viewBox="0 0 18 14" aria-hidden="true">
            {open ? (
              <g stroke="#111111" strokeWidth="2" strokeLinecap="square">
                <line x1="1" y1="1" x2="17" y2="13" />
                <line x1="17" y1="1" x2="1" y2="13" />
              </g>
            ) : (
              <g stroke="#111111" strokeWidth="2">
                <line x1="0" y1="1" x2="18" y2="1" />
                <line x1="0" y1="7" x2="18" y2="7" />
                <line x1="0" y1="13" x2="18" y2="13" />
              </g>
            )}
          </svg>
        </button>
        </div>
      </div>

      {open ? (
        <nav
          id="gs-mobile-nav"
          aria-label="Mobile navigation"
          className={`${mono} border-t border-[rgba(17,17,17,0.14)] px-6 py-6 text-sm uppercase tracking-[0.08em] lg:hidden`}
        >
          <ul className="flex flex-col gap-5">
            {NAV_LINKS.map((link) => (
              <li key={link.href}>
                <Link href={link.href} onClick={() => setOpen(false)} className="block">
                  {link.label}
                </Link>
              </li>
            ))}
            <li>
              <Link href="/cart" onClick={() => setOpen(false)} className="block text-[#FF5A1F]">
                {cartLabel}
              </Link>
            </li>
            <li>
              <AccountControls layout="stack" onNavigate={() => setOpen(false)} />
            </li>
          </ul>
        </nav>
      ) : null}
    </header>
  );
}
