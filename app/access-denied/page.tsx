import { headers } from "next/headers";
import { AccessDeniedActions } from "../../components/access-denied-actions";
import { operatorSsoAvailableOn } from "../../lib/site-session-core";

export const dynamic = "force-dynamic";

export default async function AccessDeniedPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const sessionUnavailable = (await searchParams).reason === "session";
  const host = ((await headers()).get("host") ?? "").split(":")[0];
  // Cloudflare Access only guards /admin on gearswipe.com. On workers.dev
  // previews it never runs, so operator sign-in can't work there at all.
  const ssoHere = operatorSsoAvailableOn(host);

  let title = "Access denied";
  let description = "This account does not have access to GearSwipe operator tools.";
  if (sessionUnavailable && ssoHere) {
    title = "Operator sign-in needed";
    description = "Sign in with Gold Shore's Google Workspace to open the admin dashboard.";
  } else if (sessionUnavailable) {
    title = "Operator sign-in isn't available on this address";
    description =
      "Admin sign-in runs through Cloudflare Access, which only protects gearswipe.com. Open the admin dashboard on gearswipe.com instead.";
  }

  return (
    <main className="gs-page-shell">
      <section className="gs-page-hero">
        <p className="gs-eyebrow">Operator access</p>
        <h1>{title}</h1>
        <p className="gs-page-description">{description}</p>
        <AccessDeniedActions mode={sessionUnavailable ? (ssoHere ? "sign-in" : "elsewhere") : "denied"} />
      </section>
    </main>
  );
}
