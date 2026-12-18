import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SiteHeader } from "../../components/SiteHeader";
import { SiteFooter } from "../../components/SiteFooter";
import { getSiteSession } from "../../lib/site-session";
import { ACCOUNT_HOME, ADMIN_HOME } from "../../lib/site-session-core";
import { getRewardTotalsForEmail } from "../../lib/rewards-store";

export const dynamic = "force-dynamic";

const mono = "font-[family-name:var(--font-plex-mono)]";

/** The $USER button's page: who is signed in, how, and their rewards. */
export default async function AccountPage() {
  const requestHeaders = await headers();
  const host = (requestHeaders.get("host") ?? "gearswipe.com").split(":")[0];
  const session = await getSiteSession({ headers: requestHeaders, hostname: host, logoutReturn: "/" });
  if (!session.authenticated) redirect(`/login?return=${encodeURIComponent(ACCOUNT_HOME)}`);

  const rewards = await getRewardTotalsForEmail(session.user.email).catch(() => ({ entries: 0, points: 0 }));

  return (
    <main className="min-h-screen bg-[#F2F0EA] text-[#111111]">
      <SiteHeader />
      <section className="mx-auto w-full max-w-3xl px-6 py-14">
        <p className={`${mono} text-[10px] uppercase tracking-[0.12em] text-[#FF5A1F]`}>Your account</p>
        <h1 className="mt-2 font-[family-name:var(--font-oswald)] text-4xl font-bold uppercase">{session.user.name}</h1>

        <dl className="mt-8 grid gap-4 border-t border-[rgba(17,17,17,0.14)] pt-6 sm:grid-cols-2">
          <div>
            <dt className={`${mono} text-[10px] uppercase tracking-[0.1em] text-[rgba(17,17,17,0.6)]`}>Email</dt>
            <dd className="mt-1 break-all">{session.user.email}</dd>
          </div>
          <div>
            <dt className={`${mono} text-[10px] uppercase tracking-[0.1em] text-[rgba(17,17,17,0.6)]`}>Signed in with</dt>
            <dd className="mt-1">{session.source === "access" ? "Gold Shore Google Workspace (operator)" : "Google"}</dd>
          </div>
          <div>
            <dt className={`${mono} text-[10px] uppercase tracking-[0.1em] text-[rgba(17,17,17,0.6)]`}>Access</dt>
            <dd className="mt-1">{session.role === "admin" ? "Administrator" : "Customer"}</dd>
          </div>
          <div>
            <dt className={`${mono} text-[10px] uppercase tracking-[0.1em] text-[rgba(17,17,17,0.6)]`}>Rewards points</dt>
            <dd className="mt-1">{rewards.entries ? rewards.points : "Not a rewards member yet"}</dd>
          </div>
        </dl>

        <div className="mt-10 flex flex-wrap gap-3">
          {session.isAdmin ? (
            <Link href={ADMIN_HOME} className={`${mono} border border-[#111111] bg-[#111111] px-4 py-3 text-[11px] uppercase tracking-[0.08em] text-[#F2F0EA]`}>
              Open the admin dashboard
            </Link>
          ) : null}
          {!rewards.entries ? (
            <Link href="/signup" className={`${mono} border border-[#111111] px-4 py-3 text-[11px] uppercase tracking-[0.08em]`}>
              Join rewards
            </Link>
          ) : null}
          <a href="/logout?return=%2F" className={`${mono} border border-[rgba(255,90,31,0.45)] px-4 py-3 text-[11px] uppercase tracking-[0.08em]`}>
            Log out
          </a>
        </div>
      </section>
      <SiteFooter />
    </main>
  );
}
