import Link from "next/link";
import type { ReactNode } from "react";

/**
 * The one shared product card (docs/SHOP-UX-PLAN.md §6 extraction;
 * docs/VERCEL-SHOP-ALIGNMENT.md §1.1 — Vercel Shop card composition:
 * image container, title with stretched link, price block, availability
 * state on the image). Used by the shop grid and the catalog lanes.
 *
 * Presentation only: purchasability is decided by the caller. Interactive
 * actions passed as children render above the stretched link; a card with
 * actions should normally be passed no `href`.
 */
export type ProductCardAvailability = {
  label: string;
  tone: "available" | "unavailable" | "preview";
};

type ProductCardProps = {
  title: string;
  href?: string;
  imageUrl?: string;
  imageAlt?: string;
  /** Small label above the title (category / lane). */
  eyebrow?: string;
  /** Small label overlaid on the image's top-right corner. */
  badge?: string;
  description?: string;
  clampDescription?: boolean;
  priceLabel?: string;
  /** Label above the price ("From", "Price", "Pricing"). */
  priceCaption?: string;
  /** Muted line shown in the price block when there is no price to show. */
  note?: string;
  availability?: ProductCardAvailability;
  children?: ReactNode;
};

const availabilityToneClass: Record<ProductCardAvailability["tone"], string> = {
  available: "border-gs-hairline bg-gs-paper text-gs-body",
  unavailable: "border-gs-hairline bg-gs-paper text-gs-faint",
  preview: "border-gs-hairline bg-gs-paper text-gs-body",
};

export function ProductCard({
  title,
  href,
  imageUrl,
  imageAlt,
  eyebrow,
  badge,
  description,
  clampDescription = false,
  priceLabel,
  priceCaption,
  note,
  availability,
  children,
}: ProductCardProps) {
  return (
    <article className="relative flex h-full flex-col border border-gs-hairline bg-gs-surface">
      <div className="relative border-b border-gs-hairline-soft bg-gs-paper">
        {imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imageUrl}
            alt={imageAlt ?? title}
            loading="lazy"
            className="aspect-square w-full object-cover"
          />
        ) : (
          <div className="flex aspect-square w-full items-center justify-center px-6 text-center">
            <span className="gs-label text-gs-faint">GearSwipe</span>
          </div>
        )}
        {badge ? (
          <span className="absolute right-3 top-3 border border-gs-hairline bg-gs-paper px-2 py-1 text-[11px] uppercase tracking-[0.28em] text-gs-body">
            {badge}
          </span>
        ) : null}
        {availability ? (
          <span
            className={`absolute bottom-3 left-3 border px-2 py-1 text-[11px] uppercase tracking-[0.28em] ${availabilityToneClass[availability.tone]}`}
          >
            {availability.label}
          </span>
        ) : null}
      </div>

      <div className="flex flex-1 flex-col p-4">
        {eyebrow ? <p className="gs-label text-gs-faint">{eyebrow}</p> : null}
        <h3 className="mt-2 text-xl font-medium text-gs-ink">
          {href ? (
            <Link href={href} className="after:absolute after:inset-0">
              {title}
            </Link>
          ) : (
            title
          )}
        </h3>
        {description ? (
          <p className={`mt-2 text-sm leading-7 text-gs-body ${clampDescription ? "line-clamp-3" : ""}`}>
            {description}
          </p>
        ) : null}

        <div className="mt-auto flex items-end justify-between gap-3 border-t border-gs-hairline-soft pt-4">
          <div>
            {priceLabel ? (
              <>
                {priceCaption ? <p className="gs-label text-gs-faint">{priceCaption}</p> : null}
                <p className="mt-1 text-2xl font-semibold text-gs-ink">{priceLabel}</p>
              </>
            ) : note ? (
              <p className="text-sm text-gs-faint">{note}</p>
            ) : null}
          </div>
          {children ? <div className="relative z-10 shrink-0">{children}</div> : null}
        </div>
      </div>
    </article>
  );
}
