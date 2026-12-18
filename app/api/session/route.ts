import { getSiteSession } from "@/lib/site-session";

/**
 * The header's sign-in state. Never cached: it differs per person and changes
 * the moment someone logs in or out.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const session = await getSiteSession({
    headers: request.headers,
    hostname: url.hostname,
    logoutReturn: url.searchParams.get("return") ?? "/",
  });
  return Response.json(session, {
    headers: { "cache-control": "private, no-store", vary: "cookie" },
  });
}
