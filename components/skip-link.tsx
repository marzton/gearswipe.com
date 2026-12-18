/**
 * Skip-to-content link (accessibility audit M1): the first focusable element
 * on the page, invisible until a keyboard user tabs to it, jumping past the
 * header/nav to the page's <main id="main-content">.
 */
export function SkipLink() {
  return (
    <a
      href="#main-content"
      className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:bg-[#111111] focus:px-4 focus:py-3 focus:text-sm focus:font-semibold focus:text-[#F2F0EA]"
    >
      Skip to content
    </a>
  );
}
