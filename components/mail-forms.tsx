"use client";

import Link from "next/link";
import { useState, type FormEvent, type ReactNode } from "react";
import { TurnstileField } from "./turnstile-field";

/**
 * The site's contact and newsletter subscribe forms.
 *
 * These lived on /store until the Phase 0 shop consolidation
 * (docs/SHOP-UX-PLAN.md §3) moved them to /shop: the contact form in the
 * Contact section, the subscribe form in the shop footer. The contact form
 * posts to /api/contact and the subscribe form posts to /api/subscribe
 * with its Turnstile field, exactly as both behaved on /store.
 *
 * Both endpoints store the submission first, then attempt a notification
 * email and report its outcome as `notification`
 * ("accepted" | "failed" | "not_configured" — provider acceptance, never
 * delivery). The forms render that truthfully: full success only when the
 * notification was accepted; a "notice" state when the submission was
 * saved but the notification was not sent.
 */

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <p className="text-xs uppercase tracking-[0.42em] text-gs-muted">
      {children}
    </p>
  );
}

type FormState = {
  status: "idle" | "submitting" | "success" | "notice" | "error";
  message: string;
};

const idleState: FormState = { status: "idle", message: "" };

function statusClass(status: FormState["status"]) {
  return status === "success"
    ? "border-[#b8d8c2] bg-[#eef7ef] text-[#1c5536]"
    : status === "notice"
      ? "border-[#e3d9a8] bg-[#faf6e3] text-[#6a5c14]"
      : status === "error"
        ? "border-[#efc1c1] bg-[#f8efef] text-[#8a1f1f]"
        : "border-gs-hairline bg-white text-gs-muted";
}

type MailFormPayload = {
  ok?: boolean;
  message?: string;
  notification?: "accepted" | "failed" | "not_configured";
} | null;

// The submission was stored either way once `ok` is true; only the
// notification outcome decides between full success and the notice state.
function storedState(
  payload: MailFormPayload,
  successFallback: string,
  noticeFallback: string,
): FormState {
  if (payload?.notification !== "accepted") {
    return {
      status: "notice",
      message: payload?.message ?? noticeFallback,
    };
  }
  return {
    status: "success",
    message: payload?.message ?? successFallback,
  };
}

export function ContactForm() {
  const [contactState, setContactState] = useState<FormState>(idleState);

  async function submitContact(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setContactState({ status: "submitting", message: "Routing your message..." });

    const form = event.currentTarget;
    const formData = new FormData(form);
    formData.set("workspace", "Gearswipe");

    const response = await fetch("/api/contact", {
      method: "POST",
      body: formData,
    });

    const payload = (await response.json().catch(() => null)) as MailFormPayload;

    if (!response.ok || !payload?.ok) {
      setContactState({
        status: "error",
        message: payload?.message ?? "We could not send the request.",
      });
      return;
    }

    form.reset();
    setContactState(
      storedState(
        payload,
        "Thanks — your message has been saved and the notification sent.",
        "Thanks — your message has been saved.",
      ),
    );
  }

  return (
    <form
      onSubmit={submitContact}
      className="border border-gs-hairline bg-white p-5 shadow-[0_1px_0_rgba(16,16,16,0.03)] sm:p-6"
    >
      <div className="flex items-start justify-between gap-4 border-b border-[#ededeb] pb-4">
        <div>
          <SectionLabel>Contact</SectionLabel>
          <h2 className="mt-2 text-2xl font-semibold tracking-[-0.05em] text-gs-ink">
            Talk to Gearswipe
          </h2>
          <p className="mt-2 max-w-lg text-sm leading-7 text-[#5f5f59]">
            Ask about store setup, product sourcing, vendor licensing, or a custom
            build quote.
          </p>
        </div>
        <p className={`border px-3 py-2 text-sm ${statusClass(contactState.status)}`}>
          {contactState.message || "Messages route to the right support inbox."}
        </p>
      </div>

      <div className="mt-5 grid gap-3">
        <div className="grid gap-3 md:grid-cols-2">
          <label className="grid gap-2">
            <span className="text-sm text-[#44443f]">Name</span>
            <input
              name="name"
              autoComplete="name"
              className="border border-[#dcdcd6] px-3 py-3 text-base text-gs-ink outline-none transition focus:border-gs-ink"
              placeholder="Your name"
            />
          </label>
          <label className="grid gap-2">
            <span className="text-sm text-[#44443f]">Email</span>
            <input
              name="email"
              type="email"
              autoComplete="email"
              className="border border-[#dcdcd6] px-3 py-3 text-base text-gs-ink outline-none transition focus:border-gs-ink"
              placeholder="you@example.com"
            />
          </label>
        </div>

        <label className="grid gap-2">
          <span className="text-sm text-[#44443f]">Company</span>
          <input
            name="company"
            className="border border-[#dcdcd6] px-3 py-3 text-base text-gs-ink outline-none transition focus:border-gs-ink"
            placeholder="Optional"
          />
        </label>

        <label className="grid gap-2">
          <span className="text-sm text-[#44443f]">Subject</span>
          <input
            name="subject"
            className="border border-[#dcdcd6] px-3 py-3 text-base text-gs-ink outline-none transition focus:border-gs-ink"
            placeholder="Product question, quote, vendor partnership..."
          />
        </label>

        <label className="grid gap-2">
          <span className="text-sm text-[#44443f]">Message</span>
          <textarea
            name="message"
            rows={5}
            className="border border-[#dcdcd6] px-3 py-3 text-base text-gs-ink outline-none transition focus:border-gs-ink"
            placeholder="Tell us what you need..."
          />
        </label>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="submit"
          className="border border-gs-ink bg-gs-ink px-4 py-3 text-sm font-medium text-white transition hover:bg-[#262626]"
        >
          Send message
        </button>
        <Link
          href="/signup"
          className="border border-[#dcdcd6] px-4 py-3 text-sm text-gs-ink transition hover:border-gs-ink"
        >
          Join rewards
        </Link>
      </div>
    </form>
  );
}

export function SubscribeForm() {
  const [subscribeState, setSubscribeState] = useState<FormState>(idleState);

  async function submitSubscribe(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubscribeState({ status: "submitting", message: "Saving your email..." });

    const form = event.currentTarget;
    const formData = new FormData(form);
    formData.set("workspace", "Gearswipe");

    const response = await fetch("/api/subscribe", {
      method: "POST",
      body: formData,
    });

    const payload = (await response.json().catch(() => null)) as MailFormPayload;

    if (!response.ok || !payload?.ok) {
      setSubscribeState({
        status: "error",
        message: payload?.message ?? "We could not save your subscription.",
      });
      return;
    }

    form.reset();
    setSubscribeState(
      storedState(payload, "Subscription saved.", "Subscription saved."),
    );
  }

  return (
    <form
      onSubmit={submitSubscribe}
      className="border border-gs-hairline bg-gs-paper p-5 sm:p-6"
    >
      <SectionLabel>Rewards signup</SectionLabel>
      <h2 className="mt-2 text-2xl font-semibold tracking-[-0.05em] text-gs-ink">
        Get 100 points on join
      </h2>
      <p className="mt-2 text-sm leading-7 text-[#5f5f59]">
        Early members get points, order updates, and launch access without
        cluttering your inbox.
      </p>
      <p className={`mt-4 border px-3 py-2 text-sm ${statusClass(subscribeState.status)}`}>
        {subscribeState.message || "Clean signup. Fast reward entry."}
      </p>
      <TurnstileField action="subscribe" />
      <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto]">
        <input
          name="email"
          type="email"
          autoComplete="email"
          aria-label="Email address"
          className="border border-[#dcdcd6] bg-white px-3 py-3 text-base text-gs-ink outline-none transition focus:border-gs-ink"
          placeholder="Email address"
        />
        <button
          type="submit"
          className="border border-gs-ink bg-gs-ink px-4 py-3 text-sm font-medium text-white transition hover:bg-[#262626]"
        >
          Join now
        </button>
      </div>
    </form>
  );
}
