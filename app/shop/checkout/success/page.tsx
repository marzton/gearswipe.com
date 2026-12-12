"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatMoney } from "../../../../lib/cart";
import { Price } from "../../../../components/product/price";
import { ShopFooter, ShopNav } from "../../../../components/shop-chrome";
import { buttonClasses } from "../../../../components/ui/button";
import { Container } from "../../../../components/ui/container";
import { Page } from "../../../../components/ui/page";
import { Sections } from "../../../../components/ui/sections";

type OrderState =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | {
      phase: "ready";
      productName: string;
      amountCents: number;
      status: string;
      licenseKey: string | null;
    };

/**
 * Checkout success page restyled on the vercel/shop framework (MIT):
 * shop chrome, layout primitives, and the mono price treatment.
 * Order polling and delivery behavior is unchanged.
 */
export default function CheckoutSuccessPage() {
  const [state, setState] = useState<OrderState>({ phase: "loading" });

  useEffect(() => {
    const sessionId = new URLSearchParams(window.location.search).get("session_id");
    if (!sessionId) {
      setState({ phase: "error", message: "This page needs the session_id from your Stripe receipt." });
      return;
    }

    let cancelled = false;
    (async () => {
      // The webhook can land a moment after the redirect; poll briefly.
      for (let attempt = 0; attempt < 6 && !cancelled; attempt += 1) {
        const response = await fetch(
          `/api/store/order?session_id=${encodeURIComponent(sessionId)}`,
        ).catch(() => null);
        if (response?.ok) {
          const data = (await response.json()) as {
            order: {
              productName: string;
              amountCents: number;
              status: string;
              licenseKey: string | null;
            };
          };
          if (cancelled) return;
          if (data.order.status === "fulfilled" || data.order.status === "fulfillment_failed") {
            setState({
              phase: "ready",
              productName: data.order.productName,
              amountCents: data.order.amountCents,
              status: data.order.status,
              licenseKey: data.order.licenseKey,
            });
            return;
          }
          setState({
            phase: "ready",
            productName: data.order.productName,
            amountCents: data.order.amountCents,
            status: data.order.status,
            licenseKey: null,
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      if (!cancelled) {
        setState((current) =>
          current.phase === "loading"
            ? { phase: "error", message: "We could not find this order yet. Keep your Stripe receipt email — it proves your purchase." }
            : current,
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="flex min-h-dvh flex-col">
      <ShopNav />
      <main className="flex flex-1 flex-col min-w-0">
        <Page>
          <Container>
            <Sections>
              <h1 className="text-3xl sm:text-4xl">Payment received</h1>

              <section className="max-w-3xl rounded-lg bg-accent p-5 sm:p-6">
                {state.phase === "loading" ? (
                  <p className="text-sm leading-6 text-muted-foreground">Confirming your order…</p>
                ) : null}

                {state.phase === "error" ? (
                  <p className="text-sm leading-6 text-muted-foreground">{state.message}</p>
                ) : null}

                {state.phase === "ready" ? (
                  <div className="grid gap-4">
                    <div className="flex items-center justify-between border-b border-border pb-3">
                      <span className="text-sm text-muted-foreground">{state.productName}</span>
                      <Price label={formatMoney(state.amountCents)} className="text-sm" />
                    </div>

                    {state.status === "fulfilled" && state.licenseKey ? (
                      <>
                        <p className="text-sm leading-6 text-muted-foreground">
                          Your license key is ready. Save it somewhere safe — this page is
                          the delivery receipt.
                        </p>
                        <code className="block rounded-lg bg-background px-4 py-3 font-mono text-base font-medium tracking-wide select-all">
                          {state.licenseKey}
                        </code>
                      </>
                    ) : null}

                    {state.status === "fulfillment_failed" ? (
                      <p className="text-sm leading-6 text-muted-foreground">
                        Your payment went through but delivery needs a human touch. We
                        have your order flagged — contact us with your Stripe receipt
                        and we will deliver your key or refund you.
                      </p>
                    ) : null}

                    {state.status !== "fulfilled" && state.status !== "fulfillment_failed" ? (
                      <p className="text-sm leading-6 text-muted-foreground">
                        Your payment is confirmed and your key is being prepared. Refresh
                        this page in a few seconds.
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </section>

              <div>
                <Link href="/shop" className={buttonClasses({ size: "lg" })}>
                  Back to the shop
                </Link>
              </div>
            </Sections>
          </Container>
        </Page>
      </main>
      <ShopFooter />
    </div>
  );
}
