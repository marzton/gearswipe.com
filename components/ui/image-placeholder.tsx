import type { ComponentProps } from "react";
import { cn } from "../../lib/cn";

interface ImagePlaceholderProps extends ComponentProps<"div"> {
  iconClassName?: string;
}

/**
 * Ported from vercel/shop components/ui/image-placeholder.tsx (MIT).
 * The reference renders lucide's ImageIcon; the icon is inlined here
 * (lucide is ISC-licensed) because lucide-react does not load in this
 * repo's React Server Components layer.
 */
function ImagePlaceholder({ className, iconClassName, ...props }: ImagePlaceholderProps) {
  return (
    <div
      data-slot="image-placeholder"
      className={cn("flex items-center justify-center bg-white", className)}
      {...props}
    >
      <svg
        aria-hidden
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={cn("h-auto w-1/3 max-w-40 text-accent", iconClassName)}
      >
        <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
        <circle cx="9" cy="9" r="2" />
        <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
      </svg>
    </div>
  );
}

export { ImagePlaceholder };
