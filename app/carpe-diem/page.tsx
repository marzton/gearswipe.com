import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { IBM_Plex_Mono, IBM_Plex_Sans, Oswald } from "next/font/google";
import type { ReactNode } from "react";
import {
  CarpeDiemConciergeForm,
  CarpeDiemInterestForm,
} from "../../components/carpe-diem-capture";

// Scoped to this route, following the editorial treatment on the home page.
const oswald = Oswald({
  variable: "--font-oswald",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const plexSans = IBM_Plex_Sans({
  variable: "--font-plex-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

export const metadata: Metadata = {
  title: "Carpe Diem Cardigan | GearSwipe",
  description:
    "Declare interest in Shannon's split two-tone leopard cardigan or let GearSwipe build a holiday gift list for her.",
};

const display = "font-[family-name:var(--font-oswald)]";
const body = "font-[family-name:var(--font-plex-sans)]";
const mono = "font-[family-name:var(--font-plex-mono)]";
const LINE = "border-[rgba(17,17,17,0.14)]";

const PRIMARY_BUTTON =
  `${mono} border border-[#111111] bg-[#111111] px-6 py-4 text-xs font-semibold uppercase tracking-[0.09em] ` +
  "text-[#F2F0EA] transition hover:border-[#FF5A1F] hover:bg-[#FF5A1F] hover:text-[#111111]";

const SECONDARY_BUTTON =
  `${mono} border border-[#111111] px-6 py-4 text-xs font-semibold uppercase tracking-[0.09em] ` +
  "text-[#111111] transition hover:border-[#FF5A1F] hover:text-[#FF5A1F]";

function Eyebrow({
  children,
  tone = "gray",
}: {
  children: ReactNode;
  tone?: "gray" | "orange";
}) {
  return (
    <p
      className={`${mono} text-[11px] font-semibold uppercase tracking-[0.12em] ${
        tone === "orange" ? "text-[#FF5A1F]" : "text-[#8B8D8F]"
      }`}
    >
      {children}
    </p>
  );
}

function Rule() {
  return <div className="h-px bg-[rgba(17,17,17,0.14)]" />;
}

function SpecRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-5 bg-[#F2F0EA] px-5 py-3.5">
      <span className={`${mono} text-[10px] uppercase tracking-[0.1em] text-[#8B8D8F]`}>
        {label}
      </span>
      <span className={`${mono} text-right text-xs text-[#111111]`}>{value}</span>
    </div>
  );
}

const CONCIERGE_STEPS = [
  {
    title: "Tell us about her",
    copy: "Style, sizes, and what she actually likes. Two minutes, tops.",
  },
  {
    title: "Get the list",
    copy: "A short list of considered picks at your budget, with links that just work.",
  },
  {
    title: "Be the hero",
    copy: "She walks in wearing it. You picked it out. Carpe diem.",
  },
];

export default function CarpeDiemPage() {
  return (
    <main
      className={`${oswald.variable} ${plexSans.variable} ${plexMono.variable} ${body} min-h-screen bg-[#F2F0EA] text-[#111111]`}
    >
      <header
        className={`flex items-center justify-between border-b ${LINE} px-6 py-6 sm:px-12`}
      >
        <Link
          href="/"
          className={`${display} text-[22px] font-bold uppercase tracking-[-0.01em]`}
        >
          GearSwipe
        </Link>
        <nav
          className={`${mono} flex flex-wrap items-center gap-x-6 gap-y-2 text-[11px] uppercase tracking-[0.1em] sm:gap-x-8`}
        >
          <Link className="transition hover:text-[#FF5A1F]" href="/">
            Field Tests
          </Link>
          <Link className="transition hover:text-[#FF5A1F]" href="/store">
            Store
          </Link>
          <a className="transition hover:text-[#FF5A1F]" href="#interest">
            Declare Interest
          </a>
        </nav>
      </header>

      <section className="px-6 pb-16 pt-12 sm:px-12 lg:pt-16">
        <div className="mx-auto grid max-w-[1240px] items-center gap-12 lg:grid-cols-[minmax(0,1.05fr)_minmax(340px,0.95fr)] lg:gap-16">
          <div>
            <Eyebrow tone="orange">GearSwipe · Shannon&apos;s Pick · Demand Test</Eyebrow>
            <h1
              className={`${display} mt-5 text-6xl font-bold uppercase leading-[0.92] tracking-[-0.015em] sm:text-7xl lg:text-[104px]`}
            >
              Carpe
              <span className="block text-[#FF5A1F]">Diem</span>
            </h1>
            <p className="mt-7 max-w-[560px] text-[19px] leading-[1.65]">
              The split two-tone leopard cardigan from Shannon&apos;s post — the
              one everyone&apos;s asking about. We&apos;re deciding whether to
              stock it, and your click is the vote.
            </p>

            <div className="mt-9 flex flex-wrap gap-3.5">
              <a href="#interest" className={PRIMARY_BUTTON}>
                Declare Interest
              </a>
              <a href="#concierge" className={SECONDARY_BUTTON}>
                Build Her Gift List
              </a>
            </div>

            <p className="mt-6 max-w-[520px] text-sm leading-6 text-[#6f7072]">
              No payment. No obligation. Interest decides if it gets stocked —
              that&apos;s the GearSwipe way: quality survives the swipe.
            </p>

            <div className="mt-10 border border-[#111111] bg-[#F2F0EA]">
              <div className={`border-b ${LINE} px-5 py-4`}>
                <p className={`${mono} text-[11px] uppercase tracking-[0.1em] text-[#8B8D8F]`}>
                  Demand test
                </p>
                <p className={`${display} mt-0.5 text-lg font-semibold uppercase tracking-[0.01em]`}>
                  Split Two-Tone Leopard Cardigan
                </p>
              </div>
              <div className="grid gap-px bg-[rgba(17,17,17,0.14)]">
                <SpecRow label="Status" value="Measuring interest" />
                <SpecRow label="Payment today" value="None" />
                <SpecRow label="If it stocks" value="List members get first access" />
              </div>
            </div>
          </div>

          <figure className={`relative aspect-[3/4] overflow-hidden border ${LINE} bg-[#111111]`}>
            <Image
              src="/carpe-diem.jpg"
              alt="Shannon wearing the split two-tone leopard cardigan"
              fill
              priority
              sizes="(min-width: 1024px) 44vw, 100vw"
              className="object-cover"
            />
            <span
              className={`${mono} absolute left-4 top-4 bg-[#F2F0EA] px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[#FF5A1F]`}
            >
              Shannon&apos;s Pick
            </span>
            <figcaption
              className={`${mono} absolute bottom-4 left-4 bg-[#F2F0EA] px-2 py-1 text-[10px] uppercase tracking-[0.06em] text-[#111111]`}
            >
              Cream / teal split leopard cardigan
            </figcaption>
          </figure>
        </div>
      </section>

      <Rule />

      <section id="interest" className="scroll-mt-8 px-6 py-16 sm:px-12">
        <div className="mx-auto grid max-w-[1240px] items-start gap-12 lg:grid-cols-[minmax(0,0.9fr)_minmax(360px,1.1fr)] lg:gap-16">
          <div>
            <Eyebrow tone="orange">01 — The cardigan</Eyebrow>
            <h2
              className={`${display} mt-4 text-3xl font-bold uppercase leading-[1.05] sm:text-[44px]`}
            >
              Declare interest
            </h2>
            <p className="mt-5 max-w-[54ch] text-base leading-[1.7]">
              If enough people want it, we stock it. Everyone on this list gets
              first access and the launch price before the cardigan goes public.
            </p>
            <p className={`${mono} mt-6 text-xs uppercase tracking-[0.08em] text-[#8B8D8F]`}>
              Email first · Confirm in your inbox · No card required
            </p>
          </div>

          <div className="border border-[#111111] bg-[#faf8f2] p-5 sm:p-7">
            <CarpeDiemInterestForm />
          </div>
        </div>
      </section>

      <Rule />

      <section id="concierge" className="scroll-mt-8 bg-[rgba(17,17,17,0.045)] px-6 py-16 sm:px-12">
        <div className="mx-auto max-w-[1240px]">
          <div className="grid items-start gap-12 lg:grid-cols-[minmax(0,0.9fr)_minmax(360px,1.1fr)] lg:gap-16">
            <div>
              <Eyebrow tone="orange">02 — GearSwipe Gift Concierge</Eyebrow>
              <h2
                className={`${display} mt-4 text-3xl font-bold uppercase leading-[1.05] sm:text-[44px]`}
              >
                We&apos;ll build her gift list for you
              </h2>
              <p className="mt-5 max-w-[56ch] text-base leading-[1.7]">
                Tell us who you&apos;re buying for and what you want to spend.
                GearSwipe builds a short, considered holiday gift list — the
                cardigan included if it stocks — so you can skip the guessing.
              </p>

              <div className="mt-9 grid gap-px border border-[rgba(17,17,17,0.14)] bg-[rgba(17,17,17,0.14)] sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
                {CONCIERGE_STEPS.map((step, index) => (
                  <article key={step.title} className="bg-[#F2F0EA] p-5">
                    <span className={`${mono} text-[13px] text-[#FF5A1F]`}>
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <h3 className={`${display} mt-3 text-base font-semibold uppercase`}>
                      {step.title}
                    </h3>
                    <p className="mt-2 text-sm leading-6 text-[#6f7072]">{step.copy}</p>
                  </article>
                ))}
              </div>
            </div>

            <div className="border border-[#111111] bg-[#faf8f2] p-5 sm:p-7">
              <CarpeDiemConciergeForm />
            </div>
          </div>
        </div>
      </section>

      <footer className="px-6 py-10 sm:px-12">
        <div className="mx-auto flex max-w-[1240px] flex-wrap items-center justify-between gap-4">
          <p className={`${display} text-lg font-bold uppercase`}>GearSwipe</p>
          <p className={`${mono} text-[10px] uppercase tracking-[0.06em] text-[#8B8D8F]`}>
            © GearSwipe — Quality survives the swipe.
          </p>
        </div>
      </footer>
    </main>
  );
}
