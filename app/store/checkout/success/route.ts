/**
 * Phase 0 shop consolidation (docs/SHOP-UX-PLAN.md §3): the checkout
 * success page moved to /shop/checkout/success. This redirect keeps
 * existing order links — including Stripe's success_url, which still
 * points here — working: the query string (session_id) is preserved, so
 * the moved page receives exactly what this URL used to receive.
 */
export function GET(request: Request) {
  const url = new URL(request.url);
  url.pathname = "/shop/checkout/success";
  return Response.redirect(url, 301);
}
