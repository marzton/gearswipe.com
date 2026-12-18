import type { Metadata } from "next";
import type { CSSProperties, ReactNode } from "react";
import { SiteHeader } from "../components/SiteHeader";
import { SiteFooter } from "../components/SiteFooter";
import { LaunchSlider } from "../components/launch-slider";
import { getRuntimeEnv } from "../db";
import type { D1Like } from "../lib/license-pool";
import { loadListedInventoryProducts } from "../lib/shop-catalog";
import { launchHeadline, launchSlides } from "../lib/launch-slides";

// The going-live slider reads the shop's listed inventory on each request.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "GearSwipe — Quality survives the swipe.",
  description:
    "We find products worth owning, test what marketing doesn't, and revisit them after the hype is gone.",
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
  "text-[#111111] transition hover:border-[#FF5A1F] hover:text-gs-accent-text";

/** Diagonal-hatched placeholder standing in for unshot product photography. */
function Plate({
  gradient,
  className,
  figure,
  caption,
}: {
  gradient: string;
  className?: string;
  figure: string;
  caption?: string;
}) {
  const style: CSSProperties = {
    backgroundImage:
      "repeating-linear-gradient(135deg, rgba(17,17,17,.05) 0px, rgba(17,17,17,.05) 1px, transparent 1px, transparent 13px), " +
      gradient,
  };

  return (
    <div
      style={style}
      role="img"
      aria-label={caption ? `${figure} — ${caption}` : figure}
      className={`relative border ${LINE} transition group-hover:saturate-[1.15] ${className ?? ""}`}
    >
      <span
        aria-hidden="true"
        className={`${mono} absolute left-4 top-4 bg-[#F2F0EA] px-2 py-1 text-xs font-semibold uppercase tracking-[0.08em] text-gs-accent-text`}
      >
        {figure}
      </span>
      {caption ? (
        <span
          aria-hidden="true"
          className={`${mono} absolute bottom-4 left-4 bg-[#F2F0EA] px-2 py-1 text-xs uppercase tracking-[0.06em] text-[#111111]`}
        >
          {caption}
        </span>
      ) : null}
    </div>
  );
}

function Eyebrow({
  children,
  tone = "gray",
}: {
  children: ReactNode;
  tone?: "gray" | "orange";
}) {
  return (
    <p
      className={`${mono} text-xs font-semibold uppercase tracking-[0.12em] ${
        tone === "orange" ? "text-gs-accent-text" : "text-gs-muted"
      }`}
    >
      {children}
    </p>
  );
}

function Rule() {
  return <div className="h-px bg-[rgba(17,17,17,0.14)]" />;
}

function SpecRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between bg-[#F2F0EA] px-5 py-3.5">
      <span
        className={`${mono} text-xs uppercase tracking-[0.1em] text-gs-muted`}
      >
        {label}
      </span>
      <span className={`${mono} text-xs text-[#111111]`}>{value}</span>
    </div>
  );
}

const SHORTLIST = [
  { rank: "01", name: "Black Voyage", kind: "Field test", href: "#black-voyage", pending: false },
  { rank: "02", name: "AirVault", kind: "Comparison", href: "#airvault", pending: false },
  { rank: "03", name: "[ Value pick — TBD ]", kind: "Value pick", href: "#value-pick", pending: true },
  { rank: "04", name: "[ Long term — TBD ]", kind: "Long term", href: "#long-term", pending: true },
];

const CATEGORIES = [
  { title: "Carry", copy: "Backpacks, luggage, briefcases, wallets.", figure: "Fig. 02", href: "#carry", gradient: "linear-gradient(165deg, #E1DCCC 0%, #C3BCA8 100%)" },
  { title: "Wear", copy: "Outerwear, shoes, technical clothing.", figure: "Fig. 03", href: "#wear", gradient: "linear-gradient(165deg, #D8D2C2 0%, #B0A996 100%)" },
  { title: "Tools", copy: "Hand tools, EDC, workshop gear.", figure: "Fig. 04", href: "#tools", gradient: "linear-gradient(165deg, #CFC9B8 0%, #A29B87 100%)" },
  { title: "Home", copy: "Cookware, cutlery, furniture, appliances.", figure: "Fig. 05", href: "#home", gradient: "linear-gradient(165deg, #E4DFD1 0%, #C8C1AC 100%)" },
  { title: "Tech", copy: "Hardware and accessories where build quality matters.", figure: "Fig. 06", href: "#tech", gradient: "linear-gradient(165deg, #D2CCBC 0%, #A8A18C 100%)" },
  { title: "Travel", copy: "Adapters, chargers, packing systems, rain gear.", figure: "Fig. 07", href: "#travel", gradient: "linear-gradient(165deg, #DDD7C9 0%, #B9B29D 100%)" },
];

const METHOD_STEPS = [
  "Research",
  "Buy / Source",
  "Inspect",
  "Use",
  "Abuse",
  "Contact the company",
  "Revisit",
];

export default async function HomePage() {
  const slides = launchSlides(
    await loadListedInventoryProducts(getRuntimeEnv()?.DB as unknown as D1Like | undefined),
  );

  return (
    <main id="main-content" tabIndex={-1} className={`${body} min-h-screen bg-[#F2F0EA] text-[#111111]`}>
      <SiteHeader />

      <section className="px-6 pt-16 sm:px-12">
        <div className="mx-auto max-w-[1240px]">
          <h1
            className={`${display} max-w-[920px] text-5xl font-bold uppercase leading-[0.95] tracking-[-0.01em] sm:text-7xl lg:text-[92px]`}
          >
            Quality survives the swipe.
          </h1>
          <p className="mt-7 max-w-[540px] text-[19px] leading-[1.65]">
            We find products worth owning, test what marketing doesn&apos;t, and
            revisit them after the hype is gone.
          </p>
          <div className="mt-9 flex flex-wrap gap-3.5">
            <a href="#field-tests" className={PRIMARY_BUTTON}>Explore field tests</a>
            <a href="#methodology" className={SECONDARY_BUTTON}>How we test</a>
          </div>

          {slides.length > 0 ? (
            <div id="now-live" className="mt-16 scroll-mt-28">
              <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <Eyebrow tone="orange">Now live — the GearSwipe shop</Eyebrow>
                  <h2
                    className={`${display} mt-3 max-w-[720px] text-3xl font-bold uppercase leading-[1.05] tracking-[-0.005em] sm:text-[44px]`}
                  >
                    {launchHeadline(slides)}
                  </h2>
                </div>
                <a href="/shop" className={SECONDARY_BUTTON}>
                  Shop all
                </a>
              </div>
              <LaunchSlider slides={slides} />
            </div>
          ) : (
            <Plate
              className="mt-16 h-[360px] sm:h-[560px]"
              gradient="linear-gradient(165deg, #DAD5C8 0%, #B6B0A0 55%, #96917F 100%)"
              figure="Fig. 01"
              caption="Construction detail — Black Voyage Zephyr 60L"
            />
          )}
        </div>
      </section>

      <div className="mt-16">
        <Rule />
      </div>

      <section id="field-tests" className="px-6 py-16 sm:px-12">
        <div className="mx-auto grid max-w-[1240px] items-start gap-12 lg:grid-cols-[minmax(0,1.55fr)_minmax(300px,0.65fr)] lg:gap-16">
          <div>
            <Eyebrow tone="orange">Current field test — Europe / 2026</Eyebrow>
            <h2
              className={`${display} mt-4 max-w-[640px] text-3xl font-bold uppercase leading-[1.05] tracking-[-0.005em] sm:text-[44px]`}
            >
              One bag. Four cities. Which vacuum backpack actually holds up?
            </h2>
            <p className="mt-5 max-w-[56ch] text-base leading-[1.65]">
              Three bags, one route, real conditions — the ones marketing
              photography never shows you.
            </p>
            <div className={`${mono} mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs`}>
              <span>Black Voyage</span>
              <span className="text-gs-muted">·</span>
              <span>AirVault</span>
              <span className="text-gs-muted">·</span>
              <span>Commodity Amazon alternative</span>
            </div>
            <p className={`${mono} mt-5 text-xs uppercase tracking-[0.04em] text-gs-muted`}>
              Barcelona → Ibiza → Paris → Dublin
            </p>
            <a href="#field-tests" className={`${PRIMARY_BUTTON} mt-7 inline-block`}>
              Follow the test
            </a>
          </div>

          <div className="border border-[#111111] bg-[#F2F0EA]">
            <div className={`border-b ${LINE} px-5 py-4`}>
              <p className={`${mono} text-xs uppercase tracking-[0.1em] text-gs-muted`}>
                Field test
              </p>
              <p className={`${display} mt-0.5 text-lg font-semibold uppercase tracking-[0.01em]`}>
                GS-0018
              </p>
            </div>
            <div className="grid gap-px bg-[rgba(17,17,17,0.14)]">
              <SpecRow
                label="Status"
                value={
                  <span className="inline-flex items-center gap-2 font-semibold uppercase tracking-[0.08em] text-gs-accent-text">
                    <span className="inline-block h-[7px] w-[7px] rounded-full bg-[#FF5A1F]" />
                    In progress
                  </span>
                }
              />
              <SpecRow label="Route" value="BCN · IBZ · PAR · DUB" />
              <SpecRow label="Day" value="6 / 14" />
              <SpecRow label="Contenders" value="3" />
              <SpecRow label="Failures logged" value="0" />
            </div>
          </div>
        </div>
      </section>

      <Rule />

      <section id="compare" className="px-6 py-16 sm:px-12">
        <div className="mx-auto max-w-[1240px]">
          <Eyebrow>The shortlist</Eyebrow>
          <div className={`mt-6 border-t ${LINE}`}>
            {SHORTLIST.map((item) => (
              <a
                key={item.rank}
                href={item.href}
                className={`group flex items-center gap-6 border-b ${LINE} px-1 py-5 transition hover:bg-[rgba(17,17,17,0.045)]`}
              >
                <span className={`${mono} w-7 flex-none text-[13px] text-gs-accent-text`}>
                  {item.rank}
                </span>
                <span
                  className={`${display} flex-1 text-[22px] font-semibold uppercase tracking-[-0.005em] ${
                    item.pending ? "text-gs-muted" : "text-[#111111]"
                  }`}
                >
                  {item.name}
                </span>
                <span
                  className={`${mono} hidden text-xs uppercase tracking-[0.08em] text-gs-muted sm:block`}
                >
                  {item.kind}
                </span>
              </a>
            ))}
          </div>
        </div>
      </section>

      <Rule />

      <section id="worth-owning" className="px-6 py-16 sm:px-12">
        <div className="mx-auto max-w-[1240px]">
          <div className="mb-9 flex flex-wrap items-end justify-between gap-6">
            <Eyebrow>Worth owning</Eyebrow>
            <p className="max-w-[30ch] text-sm leading-[1.5] text-gs-muted sm:text-right">
              Not sponsored placement.
              <br />
              Products we would actually buy.
            </p>
          </div>

          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {CATEGORIES.map((category) => (
              <a key={category.title} href={category.href} className="group block">
                <Plate className="h-[200px]" gradient={category.gradient} figure={category.figure} />
                <p
                  className={`${display} mt-3.5 text-base font-semibold uppercase tracking-[0.02em] transition group-hover:text-gs-accent-text`}
                >
                  {category.title}
                </p>
                <p className="mt-1.5 text-[13px] leading-[1.5] text-gs-muted">
                  {category.copy}
                </p>
              </a>
            ))}
          </div>
        </div>
      </section>

      <Rule />

      <section
        id="under-the-surface"
        className="bg-[rgba(17,17,17,0.045)] px-6 py-16 sm:px-12"
      >
        <div className="mx-auto grid max-w-[1240px] items-end gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(260px,0.5fr)] lg:gap-12">
          <div>
            <Eyebrow tone="orange">Under the surface</Eyebrow>
            <h2
              className={`${display} mt-4 max-w-[680px] text-3xl font-bold uppercase leading-[1.08] tracking-[-0.005em] sm:text-[40px]`}
            >
              Why a $200 bag costs $200 — and when it shouldn&apos;t.
            </h2>
            <p className="mt-5 max-w-[60ch] text-[15px] leading-[1.65]">
              YKK vs. generic zippers. Cordura vs. ballistic nylon. Full-grain vs.
              corrected leather. The manufacturing decisions that actually
              determine whether something lasts.
            </p>
            <p className={`${mono} mt-6 text-xs uppercase tracking-[0.04em] text-gs-muted`}>
              Materials <span className="text-[rgba(17,17,17,0.14)]">/</span> Stitching{" "}
              <span className="text-[rgba(17,17,17,0.14)]">/</span> Hardware{" "}
              <span className="text-[rgba(17,17,17,0.14)]">/</span> Warranty{" "}
              <span className="text-[rgba(17,17,17,0.14)]">/</span> Manufacturing
            </p>
          </div>
          <div className="lg:justify-self-end">
            <a href="#under-the-surface" className={`${PRIMARY_BUTTON} inline-block`}>
              Read
            </a>
          </div>
        </div>
      </section>

      <Rule />

      <section id="still-here" className="px-6 py-16 sm:px-12">
        <div className="mx-auto grid max-w-[1240px] items-center gap-12 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-14">
          <Plate
            className="h-[300px] sm:h-[420px]"
            gradient="linear-gradient(165deg, #C7C0AC 0%, #8F8873 60%, #6E6858 100%)"
            figure="Fig. 08"
            caption="Worn edge detail — 1987 leather briefcase"
          />
          <div>
            <Eyebrow>Still here</Eyebrow>
            <p className="mt-4 max-w-[44ch] text-base leading-[1.65]">
              Objects our families bought decades ago that haven&apos;t needed
              replacing.
            </p>
            <h2
              className={`${display} mt-5 max-w-[520px] text-3xl font-bold uppercase leading-[1.08] tracking-[-0.005em] sm:text-[40px]`}
            >
              The briefcase that outlived its owner.
            </h2>
            <a href="#still-here" className={`${SECONDARY_BUTTON} mt-7 inline-block`}>
              Read the story
            </a>
          </div>
        </div>
      </section>

      <Rule />

      <section id="methodology" className="px-6 py-16 sm:px-12">
        <div className="mx-auto max-w-[1240px]">
          <Eyebrow tone="orange">Methodology</Eyebrow>
          <h2
            className={`${display} mt-4 max-w-[680px] text-3xl font-bold uppercase tracking-[-0.005em] sm:text-[40px]`}
          >
            We don&apos;t score products after opening the box.
          </h2>

          <div
            className={`mt-10 grid gap-px border ${LINE} bg-[rgba(17,17,17,0.14)] sm:grid-cols-2 lg:grid-cols-4`}
          >
            {METHOD_STEPS.map((step, index) => (
              <div key={step} className="bg-[#F2F0EA] px-5 py-6">
                <span className={`${mono} block text-[13px] text-gs-accent-text`}>
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span
                  className={`${display} mt-2 block text-base font-semibold uppercase`}
                >
                  {step}
                </span>
              </div>
            ))}
            <div className="flex items-center bg-[rgba(17,17,17,0.045)] px-5 py-6">
              <a
                href="#review-policy"
                className={`${mono} text-xs font-semibold uppercase tracking-[0.08em] transition hover:text-gs-accent-text`}
              >
                Our review policy →
              </a>
            </div>
          </div>
        </div>
      </section>

      <Rule />

      <SiteFooter />
    </main>
  );
}
