import { clearSessionCookies, logoutRedirectUrl } from "@/lib/site-session-core";

/**
 * One logout for everyone. It expires the customer (Auth.js) cookies and the
 * Cloudflare Access cookie on this hostname, ends the Access session through
 * /cdn-cgi/access/logout on gearswipe.com, then sends the person back to the
 * page they were reading, or home when that page needs a session.
 *
 * GET is allowed so a plain link works; nothing here can be abused beyond
 * signing someone out of this site.
 */
function logout(request: Request): Response {
  const url = new URL(request.url);
  const location = logoutRedirectUrl(url.origin, url.hostname, url.searchParams.get("return"));
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const cookie of clearSessionCookies(url.protocol === "https:", request.headers.get("cookie"))) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

export const GET = logout;
export const POST = logout;
