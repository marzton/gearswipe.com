import type { ComponentProps } from "react";
import { cn } from "../../lib/cn";

/** Ported from vercel/shop components/ui/page.tsx (MIT). */
export function Page({ children, className, ...props }: ComponentProps<"div">) {
  return (
    <div className={cn("pt-10", className)} {...props}>
      {children}
    </div>
  );
}
