import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SiteHeader } from "../../components/SiteHeader";
import { SiteFooter } from "../../components/SiteFooter";
import { LoginPanel } from "../../components/account-controls";
import { getSiteSession } from "../../lib/site-session";
import { loginReturnPath } from "../../lib/site-session-core";

export const dynamic = "force-dynamic";

/**
 * The sign-in choices as a page, for the mobile menu and for old /login links.
 * Someone already signed in goes straight back to where they were heading.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ return?: string }>;
}) {
  const returnTo = loginReturnPath((await searchParams).return, "/");
  const requestHeaders = await headers();
  const host = (requestHeaders.get("host") ?? "gearswipe.com").split(":")[0];
  const session = await getSiteSession({ headers: requestHeaders, hostname: host });
  if (session.authenticated) redirect(returnTo);

  return (
    <main id="main-content" tabIndex={-1} className="min-h-screen bg-[#F2F0EA] text-[#111111]">
      <SiteHeader />
      <section className="mx-auto w-full max-w-md px-6 py-16">
        <LoginPanel session={session} returnTo={returnTo} />
      </section>
      <SiteFooter />
    </main>
  );
}
