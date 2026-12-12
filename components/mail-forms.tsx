"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { TurnstileField } from "./turnstile-field";
import { Button, buttonClasses } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";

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
 *
 * Presentation rebuilt on the vercel/shop framework (MIT): the ui
 * Input/Label/Textarea/Button primitives and framework type styles.
 * Submission behavior is unchanged.
 */

type FormState = {
  status: "idle" | "submitting" | "success" | "notice" | "error";
  message: string;
};

const idleState: FormState = { status: "idle", message: "" };

function statusClass(status: FormState["status"]) {
  return status === "success"
    ? "border-positive/40 bg-positive/10 text-positive"
    : status === "notice"
      ? "border-[#e3d9a8] bg-[#faf6e3] text-[#6a5c14]"
      : status === "error"
        ? "border-destructive/40 bg-destructive/5 text-destructive"
        : "border-border bg-background text-muted-foreground";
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
    <form onSubmit={submitContact} className="grid gap-5">
      <div className="grid gap-2">
        <h2 className="text-2xl sm:text-3xl">Talk to Gearswipe</h2>
        <p className="max-w-lg text-sm text-muted-foreground">
          Ask about store setup, product sourcing, vendor licensing, or a custom build quote.
        </p>
      </div>

      <p className={`rounded-lg border px-4 py-3 text-sm ${statusClass(contactState.status)}`} role="status">
        {contactState.message || "Messages route to the right support inbox."}
      </p>

      <div className="grid gap-5">
        <div className="grid gap-5 md:grid-cols-2">
          <div className="grid gap-2.5">
            <Label htmlFor="contact-name">Name</Label>
            <Input id="contact-name" name="name" placeholder="Your name" />
          </div>
          <div className="grid gap-2.5">
            <Label htmlFor="contact-email">Email</Label>
            <Input id="contact-email" name="email" type="email" placeholder="you@example.com" />
          </div>
        </div>

        <div className="grid gap-2.5">
          <Label htmlFor="contact-company">Company</Label>
          <Input id="contact-company" name="company" placeholder="Optional" />
        </div>

        <div className="grid gap-2.5">
          <Label htmlFor="contact-subject">Subject</Label>
          <Input
            id="contact-subject"
            name="subject"
            placeholder="Product question, quote, vendor partnership..."
          />
        </div>

        <div className="grid gap-2.5">
          <Label htmlFor="contact-message">Message</Label>
          <Textarea id="contact-message" name="message" rows={5} placeholder="Tell us what you need..." />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <Button type="submit" size="lg">
          Send message
        </Button>
        <Link href="/signup" className={buttonClasses({ variant: "outline", size: "lg" })}>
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
    <form onSubmit={submitSubscribe} className="grid gap-4 rounded-lg bg-accent p-5 sm:p-6">
      <div className="grid gap-2">
        <h2 className="text-2xl sm:text-3xl">Get 100 points on join</h2>
        <p className="max-w-lg text-sm text-muted-foreground">
          Early members get points, order updates, and launch access without cluttering your inbox.
        </p>
      </div>
      <p className={`rounded-lg border px-4 py-3 text-sm ${statusClass(subscribeState.status)}`} role="status">
        {subscribeState.message || "Clean signup. Fast reward entry."}
      </p>
      <TurnstileField action="subscribe" />
      <div className="grid gap-2.5 sm:grid-cols-[1fr_auto]">
        <Input name="email" type="email" placeholder="Email address" aria-label="Email address" className="bg-background" />
        <Button type="submit" className="h-9">
          Join now
        </Button>
      </div>
    </form>
  );
}
