import Link from "next/link";

import { getRuntimeEnv } from "@/db";
import type { D1Like } from "@/lib/license-pool";
import {
  getStripeAdminEnv,
  loadStripeCommerce,
  summarizeStripeConfig,
  webhookActivityState,
  type StripeAdminOrder,
  type StripeConfigSummary,
  type WebhookActivity,
} from "@/lib/stripe-admin";

// Operator-only surface (the /admin layout enforces requireAdminAuth).
export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

function formatDate(ms: number | null | undefined): string {
  if (!ms) return "";
  return new Date(ms).toLocaleString("en-US", {
    timeZone: "America/New_York",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatAmount(cents: number, currency: string | null): string {
  if (!currency) return `${(cents / 100).toFixed(2)}`;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(cents / 100);
}

const CHIP_BASE = "border px-2 py-0.5 text-[11px] font-medium uppercase tracking-[0.2em]";
const CHIP_OK = "border-[#111111] bg-[#111111] text-white";
const CHIP_WARN = "border-[#f0b75e] bg-[#fff4e5] text-[#7a4a00]";
const CHIP_OFF = "border-[#deded7] text-[#5f5f59]";

function HealthRow({
  label,
  chip,
  chipClass,
  evidence,
}: {
  label: string;
  chip: string;
  chipClass: string;
  evidence: string;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#ededeb] py-3 last:border-b-0">
      <div className="max-w-2xl">
        <dt className="text-sm font-medium">{label}</dt>
        <dd className="mt-0.5 text-sm leading-6 text-[#5f5f59]">{evidence}</dd>
      </div>
      <span className={`${CHIP_BASE} ${chipClass}`}>{chip}</span>
    </div>
  );
}

function modeRow(config: StripeConfigSummary): { chip: string; chipClass: string; evidence: string } {
  switch (config.mode) {
    case "live":
      return {
        chip: "Live mode",
        chipClass: CHIP_OK,
        evidence:
          "A live secret key is configured and STRIPE_LIVE_MODE is on, so checkout can take real payments.",
      };
    case "test":
      return {
        chip: "Test mode",
        chipClass: CHIP_OK,
        evidence:
          "A test secret key is configured. Checkout runs against Stripe's test mode; no real charges are possible.",
      };
    case "live_key_blocked":
      return {
        chip: "Live key blocked",
        chipClass: CHIP_WARN,
        evidence:
          "A live secret key is configured, but STRIPE_LIVE_MODE is not \"1\", so checkout rejects the key. No payments can be taken until live mode is deliberately switched on.",
      };
    default:
      return config.secretKey.configured
        ? {
            chip: "Not configured",
            chipClass: CHIP_OFF,
            evidence:
              "A secret key value is set, but it is not a recognized Stripe key format, so checkout refuses it.",
          }
        : {
            chip: "Not configured",
            chipClass: CHIP_OFF,
            evidence: "STRIPE_SECRET_KEY is not set on this Worker, so checkout cannot create sessions.",
          };
  }
}

function activityRow(
  activity: WebhookActivity,
  lastPaymentEventAt: number | null,
): { chip: string; chipClass: string; evidence: string } {
  switch (activity) {
    case "recent":
      return {
        chip: "Pulling",
        chipClass: CHIP_OK,
        evidence: `The webhook is recording payments. Last payment recorded ${formatDate(lastPaymentEventAt)}.`,
      };
    case "stale":
      return {
        chip: "Stale",
        chipClass: CHIP_WARN,
        evidence: `The webhook is configured, but the last payment it recorded was ${formatDate(lastPaymentEventAt)}. Either no one has paid since, or events stopped arriving.`,
      };
    case "no_events":
      return {
        chip: "No events yet",
        chipClass: CHIP_WARN,
        evidence:
          "The webhook is configured, but no payment has been recorded in the store's database yet. A completed test purchase is the proof this pipe works end to end.",
      };
    default:
      return {
        chip: "Not pulling",
        chipClass: CHIP_OFF,
        evidence:
          "STRIPE_WEBHOOK_SECRET is not set on this Worker, so the webhook handler refuses every event (503) and no payment can be recorded.",
      };
  }
}

const OPEN_DISPUTE_STATUSES = new Set([
  "needs_response",
  "under_review",
  "warning_needs_response",
  "warning_under_review",
]);

function OrderCard({ order }: { order: StripeAdminOrder }) {
  const disputeOpen = order.disputeStatus ? OPEN_DISPUTE_STATUSES.has(order.disputeStatus) : false;
  return (
    <li className="border border-[#deded7] bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-lg font-semibold">{order.label}</span>
          <span className="border border-[#deded7] px-2 py-0.5 text-[11px] uppercase tracking-[0.2em] text-[#5f5f59]">
            {order.lane === "dropship" ? "Dropship" : "Digital"}
          </span>
          <span
            className={`${CHIP_BASE} ${
              order.status === "paid" || order.status === "fulfilled"
                ? CHIP_OK
                : "border-[#deded7] text-[#5f5f59]"
            }`}
          >
            {order.status.replace(/_/g, " ")}
          </span>
          {order.livemode === false ? (
            <span className={`${CHIP_BASE} ${CHIP_WARN}`}>Test</span>
          ) : null}
          {order.disputeStatus ? (
            <span
              className={`${CHIP_BASE} ${
                disputeOpen
                  ? "border-[#b42318] bg-[#fef3f2] text-[#b42318]"
                  : "border-[#deded7] text-[#5f5f59]"
              }`}
            >
              Dispute: {order.disputeStatus.replace(/_/g, " ")}
            </span>
          ) : null}
        </div>
        <span className="text-sm text-[#5f5f59]">{formatDate(order.createdAt)}</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <span>
          {order.productName}
          {order.quantity ? ` × ${order.quantity}` : ""}
        </span>
        <span>{formatAmount(order.amountCents, order.currency)}</span>
        {order.paidAt ? (
          <span className="text-[#5f5f59]">Paid {formatDate(order.paidAt)}</span>
        ) : null}
        {order.stripeRefundId ? (
          <span className="text-[#5f5f59]">Stripe refund {order.stripeRefundId}</span>
        ) : null}
      </div>
    </li>
  );
}

export default async function AdminStripePage() {
  const config = summarizeStripeConfig(getStripeAdminEnv());
  const db = (getRuntimeEnv()?.DB as unknown as D1Like | undefined) ?? null;
  const commerce = db ? await loadStripeCommerce(db, { limit: 50 }) : null;
  const activity = webhookActivityState({
    webhookHandlerReady: config.webhookHandlerReady,
    lastPaymentEventAt: commerce?.lastPaymentEventAt ?? null,
    now: Date.now(),
  });

  const mode = modeRow(config);
  const activityInfo = activityRow(activity, commerce?.lastPaymentEventAt ?? null);

  return (
    <main className="mx-auto max-w-6xl p-6 text-[#111111]">
      <Link href="/admin" className="text-sm underline">
        Back to admin
      </Link>
      <h1 className="mt-4 text-3xl font-semibold">Stripe</h1>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-[#5f5f59]">
        Read-only evidence about the store&apos;s Stripe setup: which settings are configured on
        this Worker (presence only — key values are never shown) and what payments the store&apos;s
        own database has recorded. Nothing here calls the Stripe API, and there are no actions on
        this page: refunds and other money moves stay in the order workflow.
      </p>

      <section className="mt-6 border border-[#deded7] bg-white p-4">
        <h2 className="text-xs font-semibold uppercase tracking-[0.18em]">Connection health</h2>
        <dl className="mt-2">
          <HealthRow label="Stripe mode" {...mode} />
          <HealthRow
            label="Secret key (STRIPE_SECRET_KEY)"
            chip={config.secretKey.configured ? "Configured" : "Missing"}
            chipClass={config.secretKey.configured ? CHIP_OK : CHIP_OFF}
            evidence={
              config.secretKey.configured
                ? `Configured (${config.secretKey.kind} key). Checkout is ${config.checkoutConfigured ? "ready" : "not ready"} with this key.`
                : "Missing. Checkout returns stripe_not_configured until a secret key is set on the Worker."
            }
          />
          <HealthRow
            label="Publishable key (NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)"
            chip={config.publishableKey.configured ? "Configured" : "Missing"}
            chipClass={config.publishableKey.configured ? CHIP_OK : CHIP_OFF}
            evidence={
              config.publishableKey.configured
                ? `Configured (${config.publishableKey.kind} key). Reserved for the storefront; the hosted Checkout redirect does not need it yet.`
                : "Missing. Only needed by storefront code that talks to Stripe.js; hosted Checkout works without it."
            }
          />
          <HealthRow
            label="Webhook signing secret (STRIPE_WEBHOOK_SECRET)"
            chip={config.webhookSecretConfigured ? "Configured" : "Missing"}
            chipClass={config.webhookSecretConfigured ? CHIP_OK : CHIP_OFF}
            evidence={
              config.webhookSecretConfigured
                ? "Configured. POST /api/stripe/webhook can verify event signatures."
                : "Missing. POST /api/stripe/webhook refuses every event (503) until this is set, and each Worker needs the signing secret of its own Stripe endpoint (live for production, test for preview)."
            }
          />
          <HealthRow label="Webhook activity" {...activityInfo} />
          <HealthRow
            label="Resend API key (RESEND_API_KEY)"
            chip={config.resendConfigured ? "Configured" : "Missing"}
            chipClass={config.resendConfigured ? CHIP_OK : CHIP_WARN}
            evidence={
              config.resendConfigured
                ? "Configured. Order confirmations and operator notices can be sent."
                : "Missing on this Worker. Buyer confirmations and operator order notices fail as not_configured; orders still record here and on the Orders page."
            }
          />
        </dl>
      </section>

      <section className="mt-6">
        <h2 className="text-xs font-semibold uppercase tracking-[0.18em]">Recorded orders</h2>
        {!db ? (
          <p className="mt-3 border border-[#deded7] bg-[#fafaf8] p-4 text-sm">
            The database isn&apos;t available, so recorded orders can&apos;t be shown.
          </p>
        ) : commerce && commerce.orders.length === 0 ? (
          <p className="mt-3 border border-[#deded7] bg-[#fafaf8] p-4 text-sm">
            No orders recorded yet. Orders appear here once a checkout is started, in either lane.
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm text-[#5f5f59]">
              {commerce
                ? `${commerce.counts.dropship} dropship and ${commerce.counts.digital} digital orders on record; showing the newest ${commerce.orders.length}. Fulfillment work lives on the Orders page.`
                : ""}
            </p>
            <ul className="mt-3 space-y-4">
              {commerce?.orders.map((order) => <OrderCard key={`${order.lane}-${order.id}`} order={order} />)}
            </ul>
          </>
        )}
      </section>

      <section className="mt-6">
        <h2 className="text-xs font-semibold uppercase tracking-[0.18em]">Refunds</h2>
        {!db ? (
          <p className="mt-3 border border-[#deded7] bg-[#fafaf8] p-4 text-sm">
            The database isn&apos;t available, so recorded refunds can&apos;t be shown.
          </p>
        ) : commerce && commerce.refunds.length === 0 ? (
          <p className="mt-3 border border-[#deded7] bg-[#fafaf8] p-4 text-sm">
            No refunds recorded. Refunds are recorded on dropship orders when an order is cancelled
            with a refund; the digital lane records none.
          </p>
        ) : (
          <ul className="mt-3 space-y-4">
            {commerce?.refunds.map((order) => <OrderCard key={`refund-${order.id}`} order={order} />)}
          </ul>
        )}
      </section>
    </main>
  );
}
