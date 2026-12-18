import { clearSessionCookies, logoutReturnPath } from "@/lib/site-session-core";

/**
 * One logout for everyone. It expires the customer (Auth.js) cookies and the
 * Cloudflare Access cookie on this hostname, then sends the person back to the
 * page they were reading, or home when that page needs a session.
 *
 * GET is allowed so a plain link works; nothing here can be abused beyond
 * signing someone out of this site.
 */
function logout(request: Request): Response {
  const url = new URL(request.url);
  const destination = new URL(logoutReturnPath(url.searchParams.get("return")), url.origin);
  const headers = new Headers({ location: destination.toString(), "cache-control": "no-store" });
  for (const cookie of clearSessionCookies(url.protocol === "https:")) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

export const GET = logout;
export const POST = logout;
