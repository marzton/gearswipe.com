import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/cn";
import type { StoreProduct } from "../lib/store-catalog";
import { Price } from "./product/price";
import { ImagePlaceholder } from "./ui/image-placeholder";

/**
 * Card parts ported from vercel/shop components/product-card/components.tsx
 * (MIT): same slots, same classes. Two adaptations for GearSwipe's model:
 * the title/image link to the product page directly instead of the
 * reference's stretched link (GearSwipe cards carry a real purchase action
 * that must stay clickable), and an action row sits under the price for
 * that purchase action, styled with the framework's button system.
 */

function ProductCardRoot({ className, children, ...props }: ComponentProps<"article">) {
  return (
    <article
      data-slot="product-card"
      className={cn("relative flex flex-col h-full overflow-hidden", className)}
      {...props}
    >
      {children}
    </article>
  );
}

function ProductCardImageContainer({ className, children, ...props }: ComponentProps<"div">) {
  return (
    <div data-slot="product-card-image-container" className={cn("flex flex-col", className)} {...props}>
      {children}
    </div>
  );
}

interface ProductCardImageProps {
  alt: string;
  href: string;
  outOfStock?: boolean;
  outOfStockText?: string;
  src?: string | null;
}

function ProductCardImage({ alt, href, outOfStock = false, outOfStockText, src }: ProductCardImageProps) {
  return (
    <div data-slot="product-card-image" className="relative aspect-square overflow-hidden bg-accent">
      <Link href={href} aria-label={alt} className="absolute inset-0">
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt={alt} className="absolute inset-0 size-full object-cover" loading="lazy" />
        ) : (
          <ImagePlaceholder className="size-full" />
        )}
      </Link>
      {outOfStock && (
        <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
          <span className="text-destructive-foreground font-medium text-xs px-2 py-1 bg-destructive rounded">
            {outOfStockText}
          </span>
        </div>
      )}
    </div>
  );
}

function ProductCardContent({ className, children, ...props }: ComponentProps<"div">) {
  return (
    <div data-slot="product-card-content" className={cn("flex flex-col flex-1 py-2.5", className)} {...props}>
      {children}
    </div>
  );
}

function ProductCardTitle({ className, children, ...props }: ComponentProps<"h3">) {
  return (
    <h3
      data-slot="product-card-title"
      className={cn("text-sm font-medium text-foreground line-clamp-1", className)}
      {...props}
    >
      {children}
    </h3>
  );
}

export interface StoreProductCardProps {
  product: StoreProduct;
  soldOut?: boolean;
  /** Purchase action rendered under the price (cart / buy / quote / external). */
  action?: ReactNode;
}

export function StoreProductCard({ product, soldOut = false, action }: StoreProductCardProps) {
  const href = `/shop/${product.id}`;
  return (
    <ProductCardRoot>
      <ProductCardImageContainer>
        <ProductCardImage
          src={product.imageUrl}
          alt={product.name}
          href={href}
          outOfStock={soldOut}
          outOfStockText="Sold out"
        />
        <ProductCardContent>
          <ProductCardTitle>
            <Link href={href}>{product.name}</Link>
          </ProductCardTitle>
          <div data-slot="product-card-price">
            {product.priceCents !== null ? (
              <Price label={product.priceLabel} className="text-sm text-foreground" />
            ) : (
              <span className="text-sm text-muted-foreground">{product.priceLabel}</span>
            )}
          </div>
          {action ? <div className="mt-2.5">{action}</div> : null}
        </ProductCardContent>
      </ProductCardImageContainer>
    </ProductCardRoot>
  );
}
