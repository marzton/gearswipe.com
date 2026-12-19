import type { ComponentProps } from "react";
import { cn } from "../../lib/cn";

/**
 * Ported from vercel/shop components/product/price.tsx (MIT). GearSwipe
 * catalog prices are pre-formatted labels, so the component renders the
 * label it is given in the framework's mono price treatment.
 */
interface PriceProps extends ComponentProps<"span"> {
  label: string;
}

export function Price({ label, className, ...props }: PriceProps) {
  return (
    <span
      className={cn("font-mono text-xl text-foreground tabular-nums tracking-tight", className)}
      {...props}
    >
      {label}
    </span>
  );
}
