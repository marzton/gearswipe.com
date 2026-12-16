import type { Metadata } from "next";
import Link from "next/link";
import { LegalLayout } from "../legal-layout";

export const metadata: Metadata = {
  title: "Shipping Policy | GearSwipe",
  description: "Where GearSwipe ships, how fast orders ship, and what happens if an order is delayed or damaged.",
};

export default function ShippingPage() {
  return (
    <LegalLayout title="Shipping Policy" eyebrow="Store policy · Effective December 15, 2026">
      <p>We ship to addresses in the United States. Orders ship directly from our authorized US distribution partner, so your item may arrive in packaging that doesn&apos;t mention GearSwipe.</p>
      <h2>When it ships</h2>
      <p>Most orders ship within 3 business days of payment. You&apos;ll get an email with the carrier and tracking number as soon as your order ships.</p>
      <h2>If your order is delayed</h2>
      <p>If we can&apos;t ship by the time we promised, we&apos;ll email you a new expected date. You can cancel for a full refund at any time before your order ships.</p>
      <h2>Shipping cost</h2>
      <p>Shipping is included in the price.</p>
      <h2>Sales tax</h2>
      <p>We collect sales tax on orders shipped to New York. It&apos;s shown at checkout before you pay.</p>
      <h2>Damaged in transit</h2>
      <p>If your package arrives damaged, email <a href="mailto:support@gearswipe.com">support@gearswipe.com</a> within 5 days with photos of the box and the item, and keep all the packaging. We&apos;ll arrange a replacement or refund.</p>
      <p>See our <Link href="/returns">returns policy</Link> and <Link href="/faq">FAQ</Link> for more.</p>
    </LegalLayout>
  );
}
