import Link from "next/link";
import { FieldTestSignup } from "./field-test-signup";

const FOOTER_LINKS = [
  { label: "Shop", href: "/shop" },
  { label: "Field Tests", href: "/#field-tests" },
  { label: "Compare", href: "/#compare" },
  { label: "Build a PC", href: "/build/custom-pc" },
  { label: "Journal", href: "/blog" },
  { label: "Rewards", href: "/rewards" },
  { label: "FAQ", href: "/faq" },
  { label: "Shipping", href: "/shipping" },
  { label: "Returns", href: "/returns" },
  { label: "Privacy", href: "/privacy" },
  { label: "Terms", href: "/terms" },
];

const display = "font-[family-name:var(--font-oswald)]";
const mono = "font-[family-name:var(--font-plex-mono)]";
const LINE = "border-[rgba(17,17,17,0.14)]";

export function SiteFooter() {
  return (
    <footer className="border-t border-[rgba(17,17,17,0.14)] px-6 pb-10 pt-14 sm:px-12">
      <div className="mx-auto max-w-[1240px]">
        <div
          className={`grid items-start gap-12 border-b ${LINE} pb-9 lg:grid-cols-[minmax(0,1fr)_minmax(280px,0.5fr)]`}
        >
          <div>
            <p className={`${display} text-xl font-bold uppercase tracking-[-0.01em]`}>
              GearSwipe
            </p>
            <p className="mt-3 max-w-[42ch] text-sm leading-[1.6] text-[#8B8D8F]">
              Find it. Test it. Keep what lasts.
            </p>
          </div>
          <FieldTestSignup />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-6">
          <div
            className={`${mono} flex flex-wrap gap-x-6 gap-y-2 text-[11px] uppercase tracking-[0.06em]`}
          >
            {FOOTER_LINKS.map((link) => (
              <Link key={link.href} href={link.href} className="transition hover:text-[#FF5A1F]">
                {link.label}
              </Link>
            ))}
          </div>
          <p className={`${mono} text-[10px] uppercase tracking-[0.06em] text-[#8B8D8F]`}>
            © {new Date().getFullYear()} GearSwipe — Quality survives the swipe.
          </p>
        </div>
      </div>
    </footer>
  );
}
