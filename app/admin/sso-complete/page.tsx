import { SsoComplete } from "../../../components/sso-complete";
import { ADMIN_HOME, loginReturnPath } from "../../../lib/site-session-core";

export const dynamic = "force-dynamic";

/**
 * Landing page for the operator sign-in pop-up. It sits under /admin, so
 * Cloudflare Access signs the operator in before it loads, and the admin layout
 * has already checked the allowlist by the time this renders.
 */
export default async function SsoCompletePage({
  searchParams,
}: {
  searchParams: Promise<{ return?: string }>;
}) {
  const requested = loginReturnPath((await searchParams).return, ADMIN_HOME);
  // Only admin pages are a sensible destination for an operator sign-in.
  const next = requested.startsWith("/admin") ? requested : ADMIN_HOME;
  return <SsoComplete next={next} />;
}
