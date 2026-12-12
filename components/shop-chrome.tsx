"use client";

import { HandbagIcon, Menu, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { getCartCount, readCart } from "../lib/cart";
import { Container } from "./ui/container";
import { Sections } from "./ui/sections";

/**
 * Shop header/footer ported from vercel/shop (MIT):
 * - components/nav/index.tsx — sticky nav, h-16 Container row, text-xl
 *   wordmark, quick links, right-side actions.
 * - components/nav/quick-links.tsx — hidden md:flex gap-5, text-sm links
 *   with hover:opacity-70.
 * - components/nav/cart-client.tsx — HandbagIcon size-5 with the count
 *   badge; GearSwipe's cart is a page, so the icon links to /cart and the
 *   count comes from the local cart store.
 * - components/nav/mobile-menu.tsx — md:hidden trigger (-ml-2 p-2, Menu
 *   size-5) opening a left panel with an h-16 header row; the reference
 *   uses base-ui Sheet, this port uses a fixed panel with the same
 *   geometry and classes.
 * - components/footer/index.tsx — Container pt-20 pb-10, Sections gap-10,
 *   policy links text-sm text-muted-foreground.
 */

const NAV_ITEMS = [
  { title: "Shop", url: "/shop" },
  { title: "Compare", url: "/compare" },
  { title: "Field Tests", url: "/field-tests" },
] as const;

function CartLink() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    const sync = () => setCount(getCartCount(readCart()));
    sync();
    window.addEventListener("gearswipe-cart-changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("gearswipe-cart-changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return (
    <Link
      href="/cart"
      className="flex items-center justify-center gap-1.5 text-foreground hover:text-foreground/80 transition-colors"
      aria-label="Cart"
    >
      <span className="relative">
        <HandbagIcon className="size-5" />
        {count > 0 && (
          <span className="absolute -top-2 -right-1 flex size-4 items-center justify-center rounded-full bg-foreground text-xxs leading-none text-background">
            {count}
          </span>
        )}
      </span>
      <span className="sr-only">Cart</span>
    </Link>
  );
}

function MobileMenu() {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open ]);

  return (
    <>
      <button type="button" className="md:hidden -ml-2 p-2" aria-label="Menu" onClick={() => setOpen(true)}>
        <Menu className="size-5" />
      </button>
      {open && (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/40" onClick={close} />
          <div className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-background shadow-lg">
            <div className="flex h-16 items-center justify-between px-5">
              <span className="text-lg font-semibold">Menu</span>
              <button type="button" className="-mr-2 p-2" aria-label="Close menu" onClick={close}>
                <X className="size-5" />
              </button>
            </div>
            <nav className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
              <ul className="flex flex-col gap-2.5">
                {NAV_ITEMS.map((item) => (
                  <li key={item.url}>
                    <Link
                      href={item.url}
                      onClick={close}
                      className="text-base transition-colors hover:text-muted-foreground"
                    >
                      {item.title}
                    </Link>
                  </li>
                ))}
                <li>
                  <Link
                    href="/shop#contact"
                    onClick={close}
                    className="text-base transition-colors hover:text-muted-foreground"
                  >
                    Contact
                  </Link>
                </li>
                <li>
                  <Link
                    href="/signup"
                    onClick={close}
                    className="text-base transition-colors hover:text-muted-foreground"
                  >
                    Sign up
                  </Link>
                </li>
                <li>
                  <Link
                    href="/admin"
                    onClick={close}
                    className="text-base transition-colors hover:text-muted-foreground"
                  >
                    Admin
                  </Link>
                </li>
              </ul>
            </nav>
          </div>
        </div>
      )}
    </>
  );
}

export function ShopNav() {
  return (
    <nav
      className="sticky top-0 z-30 w-full bg-background pt-[env(safe-area-inset-top,0px)] transition-shadow duration-250"
      id="nav-outer"
    >
      <Container className="flex h-16 items-center gap-2.5 md:gap-5">
        <MobileMenu />

        <Link className="flex items-center shrink-0" href="/">
          <span className="text-xl leading-4">GearSwipe</span>
        </Link>

        <ul className="hidden md:flex items-center gap-5">
          {NAV_ITEMS.map((item) => (
            <li key={item.url} className="flex items-center h-16">
              <Link
                href={item.url}
                className="flex items-center gap-1 text-sm hover:opacity-70 transition-opacity"
              >
                {item.title}
              </Link>
            </li>
          ))}
        </ul>

        <div className="flex items-center gap-5 ml-auto">
          <Link
            href="/shop#contact"
            className="hidden text-sm hover:opacity-70 transition-opacity sm:block"
          >
            Contact
          </Link>
          <Link href="/signup" className="hidden text-sm hover:opacity-70 transition-opacity sm:block">
            Sign up
          </Link>
          <Link href="/admin" className="hidden text-sm hover:opacity-70 transition-opacity sm:block">
            Admin
          </Link>
          <CartLink />
        </div>
      </Container>
    </nav>
  );
}

export function ShopFooter({ children }: { children?: ReactNode }) {
  return (
    <footer>
      <Container className="pt-20 pb-10">
        <Sections className="gap-10">
          {children}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-5">
            <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 sm:justify-start">
              <Link
                href="/privacy"
                className="cursor-pointer text-sm text-muted-foreground transition-colors hover:text-foreground"
              >
                Privacy
              </Link>
              <Link
                href="/terms"
                className="cursor-pointer text-sm text-muted-foreground transition-colors hover:text-foreground"
              >
                Terms
              </Link>
              <Link
                href="/accessibility"
                className="cursor-pointer text-sm text-muted-foreground transition-colors hover:text-foreground"
              >
                Accessibility
              </Link>
            </div>
            <p className="text-sm text-muted-foreground">GearSwipe — Quality survives the swipe.</p>
          </div>
        </Sections>
      </Container>
    </footer>
  );
}
