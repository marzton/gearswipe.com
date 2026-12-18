import Link from "next/link";
import { SiteHeader } from "../../components/SiteHeader";
import { SiteFooter } from "../../components/SiteFooter";

const tiers = [
  ["Join", "100 points", "Signup bonus for new members."],
  ["Shop", "1 point / $1", "Earn on eligible orders."],
  ["Refer", "250 points", "Rewarded when a referral converts."],
];

export default function RewardsPage() {
  return (
    <main id="main-content" tabIndex={-1} className="min-h-screen bg-[#F2F0EA] text-[#111111]">
      <SiteHeader />
      <div className="mx-auto flex w-full max-w-5xl flex-col px-4 py-4 sm:px-6 lg:px-8">
        <div className="flex justify-end py-4">
          <Link href="/signup" className="border border-[#111111] bg-[#111111] px-3 py-2 text-sm text-[#F2F0EA]">
            Join rewards
          </Link>
        </div>

        <section className="py-8">
          <p className="text-xs uppercase tracking-[0.42em] text-gs-label">Rewards</p>
          <h1 className="mt-3 text-5xl font-semibold tracking-[-0.06em]">Points that feel earned.</h1>
          <p className="mt-4 max-w-2xl text-base leading-8 text-[#5f5f59]">
            Keep the program simple: earn points when you sign up, shop, and refer.
            No clutter, no confusing badges.
          </p>
        </section>

        <section className="grid gap-4 md:grid-cols-3">
          {tiers.map(([title, value, copy]) => (
            <article key={title} className="border border-[#deded7] bg-white p-5">
              <p className="text-xs uppercase tracking-[0.28em] text-gs-label">{title}</p>
              <h2 className="mt-3 text-3xl font-semibold">{value}</h2>
              <p className="mt-2 text-sm leading-7 text-[#5f5f59]">{copy}</p>
            </article>
          ))}
        </section>
      </div>
      <SiteFooter />
    </main>
  );
}
