/**
 * Minimal classnames joiner with the same call shape as the `cn` helper
 * used across vercel/shop (clsx-style inputs). GearSwipe does not carry
 * clsx/tailwind-merge; class lists here are authored to be conflict-free.
 */
export type ClassValue = string | number | false | null | undefined;

export function cn(...inputs: ClassValue[]): string {
  return inputs.filter(Boolean).join(" ");
}
