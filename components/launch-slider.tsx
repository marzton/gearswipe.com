"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LaunchSlide } from "../lib/launch-slides";

const AUTO_ADVANCE_MS = 5000;

/**
 * Going-live campaign slider for the home page hero: the products listed
 * for sale in the shop, one per slide, each linking to its /shop/[slug]
 * page. It scrolls by swipe, wheel or arrows, and moves on by itself every
 * few seconds unless the shopper is hovering over or focused on it, has
 * moved it themselves in any way, or prefers reduced motion.
 */
export function LaunchSlider({ slides }: { slides: ReadonlyArray<LaunchSlide> }) {
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);
  const [stopped, setStopped] = useState(false);

  const step = () => {
    const el = track.current;
    const first = el?.children[0] as HTMLElement | undefined;
    if (!el || !first) return 0;
    const second = el.children[1] as HTMLElement | undefined;
    return second ? second.offsetLeft - first.offsetLeft : first.offsetWidth;
  };

  const goTo = useCallback((index: number) => {
    const el = track.current;
    const width = step();
    if (!el || !width) return;
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
    // Past the last slide (or already scrolled to the end) wraps to the start.
    const target = index >= el.children.length || (index > active && atEnd)
      ? 0
      : index < 0
        ? el.scrollWidth
        : index * width;
    el.scrollTo({ left: target, behavior: "smooth" });
  }, [active]);

  // The leftmost slide in view counts as the current one, whether the
  // shopper swiped or the slider moved by itself.
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const onScroll = () => {
      const width = step();
      if (width) setActive(Math.round(el.scrollLeft / width));
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (paused || stopped || slides.length < 2) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setTimeout(() => goTo(active + 1), AUTO_ADVANCE_MS);
    return () => window.clearTimeout(timer);
  }, [active, paused, stopped, slides.length, goTo]);

  if (slides.length === 0) return null;

  return (
    <div
      className="relative"
      role="region"
      aria-roledescription="carousel"
      aria-label="Now live in the GearSwipe shop"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={() => setStopped(true)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      <div
        ref={track}
        // Any scroll the shopper makes by hand (wheel, trackpad, scrollbar
        // drag, keys) stops the automatic advance, like a swipe or arrow.
        onWheel={() => setStopped(true)}
        onPointerDown={() => setStopped(true)}
        onKeyDown={() => setStopped(true)}
        className="flex snap-x snap-mandatory gap-4 overflow-x-auto scroll-smooth pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {slides.map((slide, index) => (
          <Link
            key={slide.id}
            href={`/shop/${encodeURIComponent(slide.id)}`}
            aria-roledescription="slide"
            aria-label={`${index + 1} of ${slides.length}: ${slide.name}, ${slide.priceLabel}`}
            className="group grid w-full flex-none snap-start grid-rows-[auto_1fr] border border-[rgba(17,17,17,0.14)] bg-white sm:w-[calc(50%-0.5rem)] lg:w-[calc(33.333%-0.667rem)]"
          >
            <div className="relative aspect-[4/3] border-b border-[rgba(17,17,17,0.14)] bg-white">
              {slide.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={slide.imageUrl}
                  alt=""
                  loading={index < 3 ? "eager" : "lazy"}
                  className="h-full w-full object-contain p-6 transition group-hover:scale-[1.02]"
                />
              ) : null}
              <span className="absolute left-4 top-4 bg-[#F2F0EA] px-2 py-1 font-[family-name:var(--font-plex-mono)] text-xs font-semibold uppercase tracking-[0.08em] text-gs-accent-text">
                {slide.category}
              </span>
            </div>
            <div className="flex flex-col justify-between gap-4 p-5">
              <p className="font-[family-name:var(--font-oswald)] text-lg font-semibold uppercase leading-tight tracking-[0.01em] text-[#111111] transition group-hover:text-gs-accent-text">
                {slide.name}
              </p>
              <div className="flex items-end justify-between gap-3">
                <p className="text-2xl font-semibold text-[#111111]">{slide.priceLabel}</p>
                <span className="font-[family-name:var(--font-plex-mono)] text-xs font-semibold uppercase tracking-[0.09em] text-[#111111] group-hover:text-gs-accent-text">
                  Shop now →
                </span>
              </div>
            </div>
          </Link>
        ))}
      </div>

      {slides.length > 1 ? (
        <div className="mt-4 flex items-center justify-between gap-4">
          <div className="flex flex-wrap gap-1.5" aria-hidden="true">
            {slides.map((slide, index) => (
              <span
                key={slide.id}
                className={`h-1.5 transition-all ${
                  index === active ? "w-6 bg-[#FF5A1F]" : "w-1.5 bg-[rgba(17,17,17,0.25)]"
                }`}
              />
            ))}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              aria-pressed={stopped}
              onClick={() => setStopped((value) => !value)}
              className="border border-[#111111] px-4 py-2 font-[family-name:var(--font-plex-mono)] text-xs font-semibold uppercase tracking-[0.09em] transition hover:border-[#FF5A1F] hover:text-gs-accent-text"
            >
              {stopped ? "Play" : "Pause"}
            </button>
            <button
              type="button"
              aria-label="Previous product"
              onClick={() => {
                setStopped(true);
                goTo(active - 1);
              }}
              className="border border-[#111111] px-4 py-2 text-sm transition hover:border-[#FF5A1F] hover:text-gs-accent-text"
            >
              ←
            </button>
            <button
              type="button"
              aria-label="Next product"
              onClick={() => {
                setStopped(true);
                goTo(active + 1);
              }}
              className="border border-[#111111] px-4 py-2 text-sm transition hover:border-[#FF5A1F] hover:text-gs-accent-text"
            >
              →
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
