"use client";

import { useState, type FormEvent } from "react";
import { ShopFooter, ShopNav } from "../../components/shop-chrome";
import { TurnstileField } from "../../components/turnstile-field";
import { Button } from "../../components/ui/button";
import { Container } from "../../components/ui/container";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Page } from "../../components/ui/page";
import { Sections } from "../../components/ui/sections";

/**
 * Signup page restyled on the vercel/shop framework (MIT): shop chrome,
 * layout primitives, and ui form primitives. Signup flow is unchanged.
 */
export default function SignupPage() {
  const [stage, setStage] = useState<"form" | "code">("form");
  const [message, setMessage] = useState("Join with email to get 100 points.");
  const [loading, setLoading] = useState(false);
  const [pendingEmail, setPendingEmail] = useState("");
  const [code, setCode] = useState("");

  async function submitDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setMessage("Sending your verification code...");

    const formData = new FormData(event.currentTarget);
    formData.set("workspace", "Gearswipe");
    const email = String(formData.get("email") ?? "");

    const response = await fetch("/api/signup", {
      method: "POST",
      body: formData,
    });

    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; message?: string }
      | null;

    if (!response.ok || !payload?.ok) {
      setMessage(payload?.message ?? "We could not start the signup.");
      setLoading(false);
      return;
    }

    setPendingEmail(email);
    setMessage(payload.message ?? "Check your email for a 6-digit verification code.");
    setStage("code");
    setLoading(false);
  }

  async function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setMessage("Verifying...");

    const response = await fetch("/api/signup/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: pendingEmail, code }),
    });

    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; message?: string; pointsAwarded?: number }
      | null;

    if (!response.ok || !payload?.ok) {
      setMessage(payload?.message ?? "We could not verify that code.");
      setLoading(false);
      return;
    }

    setMessage(`${payload.message ?? "Welcome aboard."} ${payload.pointsAwarded ?? 100} points ready.`);
    setStage("form");
    setCode("");
    setPendingEmail("");
    setLoading(false);
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <ShopNav />
      <main className="flex flex-1 flex-col min-w-0">
        <Page>
          <Container>
            <Sections>
              <div className="grid gap-10 lg:grid-cols-10 lg:items-start lg:gap-5">
                <div className="grid gap-4 lg:col-span-6">
                  <h1 className="text-4xl sm:text-5xl">Create a clean rewards account.</h1>
                  <p className="max-w-2xl text-base text-muted-foreground">
                    Use one simple sign-up to unlock points, checkout updates, and account
                    access later.
                  </p>
                  <p className="rounded-lg border border-border px-4 py-3 text-sm text-muted-foreground" role="status">
                    {message}
                  </p>
                </div>

                <div className="lg:col-span-4">
                  {stage === "form" ? (
                    <form onSubmit={submitDetails} className="grid gap-5 rounded-lg bg-accent p-5 sm:p-6">
                      <div className="grid gap-2.5">
                        <Label htmlFor="signup-name">Name</Label>
                        <Input id="signup-name" name="name" required placeholder="Your name" className="bg-background" />
                      </div>
                      <div className="grid gap-2.5">
                        <Label htmlFor="signup-email">Email</Label>
                        <Input
                          id="signup-email"
                          name="email"
                          type="email"
                          required
                          placeholder="you@example.com"
                          className="bg-background"
                        />
                      </div>
                      <div className="grid gap-2.5">
                        <Label htmlFor="signup-interest">Primary interest</Label>
                        <Input
                          id="signup-interest"
                          name="interest"
                          placeholder="Builds, keys, security, parts..."
                          className="bg-background"
                        />
                      </div>
                      <TurnstileField action="signup" />
                      <Button type="submit" size="lg" disabled={loading}>
                        {loading ? "Sending code..." : "Send verification code"}
                      </Button>
                    </form>
                  ) : (
                    <form onSubmit={submitCode} className="grid gap-5 rounded-lg bg-accent p-5 sm:p-6">
                      <p className="text-sm text-muted-foreground">
                        We sent a 6-digit code to <strong className="text-foreground">{pendingEmail}</strong>.
                      </p>
                      <div className="grid gap-2.5">
                        <Label htmlFor="signup-code">Verification code</Label>
                        <Input
                          id="signup-code"
                          name="code"
                          inputMode="numeric"
                          pattern="\d{6}"
                          maxLength={6}
                          required
                          value={code}
                          onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                          className="bg-background text-center font-mono text-xl tracking-[0.5em]"
                          placeholder="000000"
                        />
                      </div>
                      <Button type="submit" size="lg" disabled={loading || code.length !== 6}>
                        {loading ? "Verifying..." : "Verify and join"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="lg"
                        onClick={() => {
                          setStage("form");
                          setCode("");
                          setMessage("Join with email to get 100 points.");
                        }}
                      >
                        Use a different email
                      </Button>
                    </form>
                  )}
                </div>
              </div>
            </Sections>
          </Container>
        </Page>
      </main>
      <ShopFooter />
    </div>
  );
}
