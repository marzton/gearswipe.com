"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatMoney } from "../../../../lib/cart";

type OrderState =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | {
      phase: "ready";
      kind: "license" | "dropship";
      productName: string;
      amountCents: number;
      status: string;
      licenseKey: string | null;
    };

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
              kind?: "license" | "dropship";
              productName: string;
              amountCents: number;
              status: string;
              licenseKey: string | null;
            };
          };
          if (cancelled) return;
          const kind = data.order.kind === "dropship" ? "dropship" : "license";
          const settled =
            kind === "dropship"
              ? data.order.status !== "pending"
              : data.order.status === "fulfilled" || data.order.status === "fulfillment_failed";
          if (settled) {
            setState({
              phase: "ready",
              kind,
              productName: data.order.productName,
              amountCents: data.order.amountCents,
              status: data.order.status,
              licenseKey: data.order.licenseKey,
            });
            return;
          }
          setState({
            phase: "ready",
            kind,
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
    <main className="mx-auto w-full max-w-3xl px-4 py-12 sm:px-6">
      <p className="text-[11px] uppercase tracking-[0.42em] text-[#7a7a74]">Gearswipe</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-[-0.05em] text-[#111111]">
        Payment received
      </h1>

      <section className="mt-6 border border-[#deded7] bg-white p-5 sm:p-6">
        {state.phase === "loading" ? (
          <p className="text-sm leading-7 text-[#5f5f59]">Confirming your order…</p>
        ) : null}

        {state.phase === "error" ? (
          <p className="text-sm leading-7 text-[#5f5f59]">{state.message}</p>
        ) : null}

        {state.phase === "ready" ? (
          <div className="grid gap-4">
            <div className="flex items-center justify-between border-b border-[#ededeb] pb-3">
              <span className="text-sm text-[#5f5f59]">{state.productName}</span>
              <span className="text-sm font-medium text-[#111111]">
                {formatMoney(state.amountCents)}
              </span>
            </div>

            {state.kind === "dropship" ? (
              <p className="text-sm leading-7 text-[#5f5f59]">
                {state.status === "pending"
                  ? "We're confirming your payment. Refresh this page in a few seconds."
                  : state.status === "shipped"
                    ? "Your order has shipped. Tracking is in your email."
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

      <Link
        href="/shop"
        className="mt-6 inline-block border border-[#111111] bg-[#111111] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#262626]"
      >
        Back to the shop
      </Link>
    </main>
  );
}
