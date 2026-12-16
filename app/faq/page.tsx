import type { Metadata } from "next";
import Link from "next/link";
import { LegalLayout } from "../legal-layout";

export const metadata: Metadata = {
  title: "FAQ | GearSwipe",
  description: "Answers about GearSwipe orders: shipping, returns, warranty, payment, sales tax and contact.",
};

const QUESTIONS: Array<{ q: string; a: React.ReactNode }> = [
  { q: "Where does my order ship from?", a: "It ships directly from our authorized US distribution partner, so it may arrive in plain packaging." },
  { q: "How long until it ships?", a: "Most orders ship within 3 business days. You'll get an email with tracking as soon as it does." },
  { q: "Where do you ship?", a: "Anywhere in the United States." },
  { q: "Is shipping free?", a: "Yes. Shipping is included in the price." },
  { q: "What if my order is late?", a: "If we can't ship by the time we promised, we'll email you a new date, and you can cancel for a full refund any time before it ships." },
  { q: "Can I cancel my order?", a: "Yes, for a full refund, any time before it ships." },
  {
    q: "How do I return something?",
    a: (
      <>
        Email <a href="mailto:support@gearswipe.com">support@gearswipe.com</a> with your order number within 30 days of delivery.
        We&apos;ll send a return number and the address to ship to. Please don&apos;t send anything back before you have that number.
        Returns that aren&apos;t for a defect have a 15% restocking fee, and you pay the return shipping. Details are in our{" "}
        <Link href="/returns">returns policy</Link>.
      </>
    ),
  },
  { q: "My item arrived damaged. What now?", a: "Email us within 5 days with photos of the box and the item, and keep all the packaging. We'll send a replacement at no cost to you." },
  { q: "Is there a warranty?", a: "Items carry the manufacturer's warranty. For the first 30 days we handle defects directly; after that, we'll point you to the manufacturer's warranty service." },
  { q: "Do I need to do anything before using a signal booster?", a: "Yes. US rules require you to register a consumer signal booster with your wireless provider before use. The steps are in your receipt." },
  { q: "How do I pay?", a: "Through Stripe, by card, Apple Pay, Google Pay, Link, Cash App Pay or Amazon Pay, or over time with Klarna or Affirm. We never see or store your card number." },
  { q: "Do you charge sales tax?", a: "We collect sales tax on orders shipped to New York, shown at checkout before you pay. Other states aren't charged sales tax at this time." },
  {
    q: "How do I contact you?",
    a: (
      <>
        Email <a href="mailto:support@gearswipe.com">support@gearswipe.com</a>. We reply within 1 business day.
      </>
    ),
  },
];

export default function FaqPage() {
  return (
    <LegalLayout title="Frequently Asked Questions" eyebrow="Help · Orders and shipping">
      {QUESTIONS.map(({ q, a }) => (
        <section key={q}>
          <h2>{q}</h2>
          <p className="mt-3">{a}</p>
        </section>
      ))}
    </LegalLayout>
  );
}
