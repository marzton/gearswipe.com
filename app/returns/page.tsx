import type { Metadata } from "next";
import Link from "next/link";
import { LegalLayout } from "../legal-layout";

export const metadata: Metadata = {
  title: "Returns & Refunds | GearSwipe",
  description: "GearSwipe's 30-day return policy, restocking fee, refunds, cancellations and defective items.",
};

export default function ReturnsPage() {
  return (
    <LegalLayout title="Returns & Refunds" eyebrow="Store policy · Effective December 15, 2026">
      <h2>Return window</h2>
      <p>You can return most items within 30 days of delivery.</p>
      <h2>Condition and restocking fee</h2>
      <p>Items should be unused and in the original packaging, with all parts and manuals. Returns for any reason other than a defect have a 15% restocking fee.</p>
      <h2>How to return an item</h2>
      <p>Email <a href="mailto:support@gearswipe.com">support@gearswipe.com</a> with your order number before sending anything back. We&apos;ll reply with a return authorization number and the address of our distribution center. Write the number on the outside of the shipping box, put the item in its original box inside another box, and don&apos;t put labels on the product&apos;s own box. Returns sent without authorization may not be accepted.</p>
      <h2>Return shipping</h2>
      <p>You pay return shipping, unless the item was wrong, damaged or defective.</p>
      <h2>Refunds</h2>
      <p>Once the return arrives and is checked, we refund your original payment method within 5 business days. Your bank may take a few more days to show it.</p>
      <h2>Defective items</h2>
      <p>If an item doesn&apos;t work, email us. Within 30 days we&apos;ll replace it at no cost to you or refund it. After that, the manufacturer&apos;s warranty applies, and we&apos;ll point you to the manufacturer&apos;s warranty service.</p>
      <h2>Cancelling an order</h2>
      <p>You can cancel for a full refund any time before your order ships. Once it ships, this return policy applies.</p>
      <h2>Signal boosters</h2>
      <p>HiBoost signal boosters must be registered with your wireless provider before use. The registration notice is in your receipt and on the product page.</p>
      <p>See our <Link href="/shipping">shipping policy</Link> and <Link href="/faq">FAQ</Link> for more.</p>
    </LegalLayout>
  );
}
