import type { Metadata } from "next";
import { ContactForm } from "../../components/mail-forms";
import { SiteFooter } from "../../components/SiteFooter";
import { SiteHeader } from "../../components/SiteHeader";

export const metadata: Metadata = {
  title: "Contact | GearSwipe",
  description:
    "Contact GearSwipe about an order, a product, or a custom build quote.",
};

/**
 * The contact form's home (moved off /shop in the Gemini Clean Catalog
 * transplant): every "contact" link across the site lands here, and the form
 * itself — heading, fields, and the /api/contact submit path — is the same
 * one that used to sit at the bottom of the shop page.
 */
export default function ContactPage() {
  return (
    <main className="min-h-screen bg-gs-paper text-gs-ink">
      <SiteHeader />
      <div className="mx-auto flex w-full max-w-6xl flex-col px-4 py-4 sm:px-6 lg:px-8">
        <section className="py-8">
          <p className="text-[11px] uppercase tracking-[0.3em] text-gs-muted">Contact</p>
          <h1 className="mt-3 text-[clamp(2.25rem,7vw,3rem)] font-semibold leading-tight tracking-[-0.05em]">
            Get in touch.
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-8 text-[#5f5f59]">
            Questions about an order or a product, or a custom system you want quoted —
            send it here and it routes straight to the GearSwipe inbox.
          </p>
        </section>

        <section className="border-t border-gs-hairline py-8">
          <ContactForm />
        </section>
      </div>
      <SiteFooter />
    </main>
  );
}
