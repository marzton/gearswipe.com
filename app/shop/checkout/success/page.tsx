"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatMoney, removeFromCart } from "../../../../lib/cart";
import { trackOrderCompleted } from "../../../../lib/zaraz-ecommerce";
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
      kind: "license" | "dropship";
      number?: string;
      testMode?: boolean;
      tracking?: { carrier: string; number: string; url: string | null } | null;
      productName: string;
      amountCents: number;
      /** Each item of a cart paid in one checkout. */
      items?: Array<{ productId: string; productName: string; amountCents: number }>;
      status: string;
      licenseKey: string | null;
    };

/**
 * Checkout success page restyled on the vercel/shop framework (MIT):
 * shop chrome, layout primitives, and the mono price treatment.
 * Order polling and delivery behavior is unchanged.
 */
const SESSION_KEY = "gearswipe-checkout-session";

export default function CheckoutSuccessPage() {
  const [state, setState] = useState<OrderState>({ phase: "loading" });

  useEffect(() => {
    // Take the Stripe session id out of the address bar once it is read, so
    // events sent from this page don't carry it (page views on checkout
    // pages are kept out of Zaraz in its dashboard). Keep it for a refresh.
    let sessionId = new URLSearchParams(window.location.search).get("session_id");
    if (sessionId) {
      try {
        window.sessionStorage.setItem(SESSION_KEY, sessionId);
      } catch {
        // Storage blocked: a refresh will ask for the receipt link again.
      }
      window.history.replaceState(window.history.state, "", window.location.pathname);
    } else {
      try {
        sessionId = window.sessionStorage.getItem(SESSION_KEY);
      } catch {
        sessionId = null;
      }
    }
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
              kind?: "license" | "dropship";
              productId?: string;
              items?: Array<{ productId: string; productName: string; amountCents: number }>;
              number?: string;
              testMode?: boolean;
              tracking?: { carrier: string; number: string; url: string | null } | null;
              productName: string;
              amountCents: number;
              status: string;
              licenseKey: string | null;
            };
          };
          if (cancelled) return;
          const kind = data.order.kind === "dropship" ? "dropship" : "license";
          // A paid gear item leaves the cart, so the cart only holds what
          // is still to pay for.
          if (kind === "dropship" && ["paid", "ordered_with_supplier", "shipped"].includes(data.order.status)) {
            const paidIds = data.order.items?.length
              ? data.order.items.map((item) => item.productId)
              : data.order.productId
                ? [data.order.productId]
                : [];
            for (const id of paidIds) removeFromCart(id);
          }
          const settled =
            kind === "dropship"
              ? data.order.status !== "pending"
              : data.order.status === "fulfilled" || data.order.status === "fulfillment_failed";
          if (settled) {
            if (kind === "dropship") {
              void trackOrderCompleted({
                number: data.order.number,
                testMode: data.order.testMode,
                status: data.order.status,
                amountCents: data.order.amountCents,
                productId: data.order.productId,
                productName: data.order.productName,
                items: data.order.items,
              });
            }
            setState({
              phase: "ready",
              kind,
              number: data.order.number,
              testMode: data.order.testMode,
              tracking: data.order.tracking ?? null,
              productName: data.order.productName,
              amountCents: data.order.amountCents,
              items: data.order.items,
              status: data.order.status,
              licenseKey: data.order.licenseKey,
            });
            return;
          }
          setState({
            phase: "ready",
            kind,
            number: data.order.number,
            testMode: data.order.testMode,
            tracking: data.order.tracking ?? null,
            productName: data.order.productName,
            amountCents: data.order.amountCents,
            items: data.order.items,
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
                    {state.items && state.items.length > 1 ? (
                      <ul className="grid gap-2 border-b border-border pb-3">
                        {state.items.map((item) => (
                          <li key={item.productId} className="flex items-center justify-between gap-4">
                            <span className="text-sm text-muted-foreground">{item.productName}</span>
                            <Price label={formatMoney(item.amountCents)} className="text-sm" />
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    <div className="flex items-center justify-between border-b border-border pb-3">
                      <span className="text-sm text-muted-foreground">
                        {state.items && state.items.length > 1 ? "Items total" : state.productName}
                      </span>
                      <Price label={formatMoney(state.amountCents)} className="text-sm" />
                    </div>

            {state.kind === "dropship" && state.testMode ? (
              <p className="border border-[#deded7] bg-[#fafaf8] px-3 py-2 text-sm text-[#111111]">
                Test order: no money was charged.
              </p>
            ) : null}

            {state.kind === "dropship" && state.number ? (
              <p className="text-sm text-[#5f5f59]">
                Order number <span className="font-medium text-[#111111]">{state.number}</span>. A
                receipt is on its way to your email.
              </p>
            ) : null}

            {state.kind === "dropship" && state.tracking ? (
              <p className="text-sm leading-7 text-[#5f5f59]">
                Tracking ({state.tracking.carrier}):{" "}
                {state.tracking.url ? (
                  <a href={state.tracking.url} target="_blank" rel="noreferrer" className="font-medium text-[#111111] underline">
                    {state.tracking.number}
                  </a>
                ) : (
                  <span className="font-medium text-[#111111]">{state.tracking.number}</span>
                )}
              </p>
            ) : null}

            {state.kind === "dropship" ? (
              <p className="text-sm leading-7 text-[#5f5f59]">
                {state.status === "pending"
                  ? "We're confirming your payment. Refresh this page in a few seconds."
                  : state.status === "shipped"
                    ? "Your order has shipped."
                    : state.status === "expired" || state.status === "cancelled" || state.status === "refunded"
                      ? "This checkout didn't complete. If you were charged, contact us with your Stripe receipt."
                      : "Your order is confirmed. It ships directly from our supplier's warehouse, and we'll email you tracking once it's on the way."}
              </p>
            ) : null}

            {state.kind === "license" && state.status === "fulfilled" && state.licenseKey ? (
              <>
                <p className="text-sm leading-7 text-[#5f5f59]">
                  Your license key is ready. Save it somewhere safe — this page is
                  the delivery receipt.
                </p>
                <code className="block border border-[#111111] bg-[#fafaf8] px-4 py-3 text-base font-semibold tracking-wide text-[#111111] select-all">
                  {state.licenseKey}
                </code>
              </>
            ) : null}

            {state.kind === "license" && state.status === "fulfillment_failed" ? (
              <p className="text-sm leading-7 text-[#5f5f59]">
                Your payment went through but delivery needs a human touch. We
                have your order flagged — contact us with your Stripe receipt
                and we will deliver your key or refund you.
              </p>
            ) : null}

            {state.kind === "license" && state.status !== "fulfilled" && state.status !== "fulfillment_failed" ? (
              <p className="text-sm leading-7 text-[#5f5f59]">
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
