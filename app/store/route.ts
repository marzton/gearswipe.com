/**
 * Phase 0 shop consolidation (docs/SHOP-UX-PLAN.md §3): /shop is the one
 * canonical storefront. The old /store page permanently redirects to /shop,
 * preserving any query string. The contact and subscribe forms that used to
 * live on /store now live on /shop, so nothing the redirect carries a
 * visitor away from is lost.
 */
export function GET(request: Request) {
  const url = new URL(request.url);
  url.pathname = "/shop";
  return Response.redirect(url, 301);
}
