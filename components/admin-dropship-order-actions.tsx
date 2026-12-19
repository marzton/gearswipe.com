"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

type Props = {
  orderId: string;
  orderLabel: string;
  status: string;
  currentCarrier?: string | null;
  currentCarrierLabel?: string | null;
  currentTracking?: string | null;
  promisedShipDate?: string | null;
  /** The order is one item of a cart paid in one Stripe payment. */
  inCartOrder?: boolean;
  refundHold?: boolean;
  refundRecorded?: boolean;
};

const RESEND_OPTIONS: Array<{ value: string; label: string; statuses: string[] }> = [
  {
    value: "receipt",
    label: "Buyer receipt",
    statuses: ["paid", "ordered_with_supplier", "shipped", "refunded", "cancelled"],
  },
  {
    value: "owner",
    label: "Owner order notice",
    statuses: ["paid", "ordered_with_supplier", "shipped", "refunded", "cancelled"],
  },
  { value: "shipped", label: "Buyer shipped notice", statuses: ["shipped"] },
  { value: "cancelled", label: "Buyer cancellation notice", statuses: ["cancelled", "refunded"] },
];

/** Today in US Eastern time, YYYY-MM-DD (the date input's min). */
function easternToday(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

const CARRIERS = [
  { value: "ups", label: "UPS" },
  { value: "usps", label: "USPS" },
  { value: "fedex", label: "FedEx" },
  { value: "dhl", label: "DHL" },
  { value: "other", label: "Other" },
];

const inputClass = "w-full border border-[#deded7] bg-white px-2 py-1 text-sm text-[#111111]";
const buttonClass =
  "border border-[#111111] bg-[#111111] px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-white disabled:opacity-50";
const quietButtonClass =
  "border border-[#deded7] bg-white px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-[#111111] disabled:opacity-50";

/** Operator steps for one dropship order. Each posts to the admin API and refreshes the page. */
export function AdminDropshipOrderActions({
  orderId,
  orderLabel,
  status,
  currentCarrier,
  currentCarrierLabel,
  currentTracking,
  promisedShipDate,
  inCartOrder = false,
  refundHold = false,
  refundRecorded = false,
}: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [supplierRef, setSupplierRef] = useState("");
  const [carrier, setCarrier] = useState(currentCarrier ?? "ups");
  const [carrierName, setCarrierName] = useState(currentCarrierLabel ?? "");
  const [tracking, setTracking] = useState(currentTracking ?? "");
  const [reason, setReason] = useState("");
  const [shipDate, setShipDate] = useState(promisedShipDate ?? "");
  const [delayNote, setDelayNote] = useState("");
  const resendOptions = RESEND_OPTIONS.filter((option) => option.statuses.includes(status));
  const [resendChoice, setResendChoice] = useState(resendOptions[0]?.value ?? "");
  // The status can change after a refresh; fall back to an email that fits it.
  const resendWhich = resendOptions.some((o) => o.value === resendChoice)
    ? resendChoice
    : resendOptions[0]?.value ?? "";

  const canOrder = !refundHold && status === "paid";
  const canShip = !refundHold && (status === "paid" || status === "ordered_with_supplier" || status === "shipped");
  const canCancel = !refundHold && (status === "paid" || status === "ordered_with_supplier");
  const canDelay = canCancel;
  const canResend = resendOptions.length > 0;
  if (!canOrder && !canShip && !canCancel && !canDelay && !canResend && !refundHold) return null;

  async function post(payload: Record<string, unknown>, recipient: "buyer" | "owner" = "buyer") {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/dropship-orders/${encodeURIComponent(orderId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await response.json().catch(() => null)) as
        | { ok?: boolean; message?: string; code?: string; error?: string; email?: string; refundIssues?: { code: string }[] }
        | null;
      if (!response.ok || !data?.ok) {
        setError(data?.message ?? data?.error ?? `Request failed (${response.status}).`);
        if (data?.code?.startsWith("refund_") || data?.code === "stripe_error") router.refresh();
        return;
      }
      if (data.refundIssues?.length) {
        setError("Only completed lines were marked refunded. Check the remaining lines in Stripe before continuing.");
      }
      if (data.email) {
        const who = recipient === "owner" ? "Owner" : "Buyer";
        const emailText: Record<string, string> = {
          sent: `${who} email sent.`,
          already_sent: `${who} was already emailed for this step.`,
          failed: `Saved, but the ${who.toLowerCase()} email failed to send. Try Resend.`,
          no_recipient: `Saved. No ${who.toLowerCase()} email address on file, so no email was sent.`,
        };
        setNotice(emailText[data.email] ?? null);
      }
      router.refresh();
    } catch {
      setError("Network error. Nothing may have been saved; reload to check.");
    } finally {
      setBusy(false);
    }
  }

  function onOrdered(event: FormEvent) {
    event.preventDefault();
    void post({ action: "ordered", supplierOrderRef: supplierRef });
  }

  function onShipped(event: FormEvent) {
    event.preventDefault();
    void post({
      action: "shipped",
      carrier,
      trackingNumber: tracking,
      ...(carrier === "other" ? { carrierName: carrierName.trim() } : {}),
    });
  }

  function onDelay(event: FormEvent) {
    event.preventDefault();
    const question =
      shipDate === promisedShipDate
        ? `${orderLabel} already has ${shipDate} as its ship date; the buyer was told once. Save again?`
        : `Email the buyer of ${orderLabel} that it's delayed to ${shipDate}, with the option to cancel for a full refund?`;
    if (!window.confirm(question)) return;
    void post({ action: "delay", newShipDate: shipDate, note: delayNote.trim() || undefined });
  }

  function onResend(event: FormEvent) {
    event.preventDefault();
    const option = RESEND_OPTIONS.find((o) => o.value === resendWhich);
    if (!option) return;
    if (!window.confirm(`Send the ${option.label.toLowerCase()} for ${orderLabel} again?`)) return;
    void post({ action: "resend", email: option.value }, option.value === "owner" ? "owner" : "buyer");
  }

  function onCancel(refund: boolean) {
    const question = refund
      ? inCartOrder
        ? `Cancel ${orderLabel} and refund this item's price and tax through Stripe? This can't be undone.`
        : `Cancel ${orderLabel} and refund the buyer in full through Stripe? This can't be undone.`
      : `Cancel ${orderLabel} without a refund? This can't be undone.`;
    if (!window.confirm(question)) return;
    void post({ action: "cancel", refund, reason: reason.trim() || undefined });
  }

  function onCancelWholeOrder(refund: boolean) {
    const question = refund
      ? `Cancel every item of the cart order that ${orderLabel} belongs to, and refund each through Stripe? Items already shipped are left alone. This can't be undone.`
      : `Cancel every item of the cart order that ${orderLabel} belongs to, without a refund? This can't be undone.`;
    if (!window.confirm(question)) return;
    void post({ action: "cancel_order", refund, reason: reason.trim() || undefined });
  }

  return (
    <div className="mt-3 space-y-3 border-t border-[#ededeb] pt-3 text-sm">
      {refundHold ? (
        <div className="space-y-1" role="status">
          <p>Refund review: fulfillment is on hold.</p>
          {refundRecorded ? (
            <button type="button" className={quietButtonClass} disabled={busy} onClick={() => void post({ action: "cancel", refund: true, checkOnly: true })}>
              Check Stripe refund
            </button>
          ) : <p>Check Stripe manually before taking another action. No refund reference was saved.</p>}
        </div>
      ) : null}
      {canOrder ? (
        <form onSubmit={onOrdered} className="flex flex-wrap items-end gap-2">
          <label className="min-w-[12rem] flex-1">
            <span className="block text-xs text-[#5f5f59]">Petra order reference</span>
            <input
              className={inputClass}
              value={supplierRef}
              maxLength={100}
              required
              onChange={(event) => setSupplierRef(event.target.value)}
            />
          </label>
          <button type="submit" className={buttonClass} disabled={busy}>
            Placed with Petra
          </button>
        </form>
      ) : null}

      {canShip ? (
        <form onSubmit={onShipped} className="flex flex-wrap items-end gap-2">
          <label>
            <span className="block text-xs text-[#5f5f59]">Carrier</span>
            <select
              className={inputClass}
              value={carrier}
              onChange={(event) => setCarrier(event.target.value)}
            >
              {CARRIERS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {carrier === "other" ? (
            <label>
              <span className="block text-xs text-[#5f5f59]">Carrier name</span>
              <input
                className={inputClass}
                value={carrierName}
                maxLength={100}
                required
                placeholder="e.g. OnTrac"
                onChange={(event) => setCarrierName(event.target.value)}
              />
            </label>
          ) : null}
          <label className="min-w-[12rem] flex-1">
            <span className="block text-xs text-[#5f5f59]">Tracking number</span>
            <input
              className={inputClass}
              value={tracking}
              maxLength={40}
              pattern="[A-Za-z0-9 \-]{4,40}"
              required
              onChange={(event) => setTracking(event.target.value)}
            />
          </label>
          <button type="submit" className={buttonClass} disabled={busy}>
            {status === "shipped" ? "Correct tracking" : "Shipped"}
          </button>
        </form>
      ) : null}

      {canCancel ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-[12rem] flex-1">
            <span className="block text-xs text-[#5f5f59]">Cancel reason (optional, internal)</span>
            <input
              className={inputClass}
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <button type="button" className={quietButtonClass} disabled={busy} onClick={() => onCancel(false)}>
            Cancel
          </button>
          <button type="button" className={quietButtonClass} disabled={busy} onClick={() => onCancel(true)}>
            {inCartOrder ? "Cancel and refund this item" : "Cancel and refund"}
          </button>
          {inCartOrder ? (
            <>
              <button type="button" className={quietButtonClass} disabled={busy} onClick={() => onCancelWholeOrder(false)}>
                Cancel whole order
              </button>
              <button type="button" className={quietButtonClass} disabled={busy} onClick={() => onCancelWholeOrder(true)}>
                Cancel and refund whole order
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {canDelay ? (
        <form onSubmit={onDelay} className="flex flex-wrap items-end gap-2">
          <label>
            <span className="block text-xs text-[#5f5f59]">New ship date</span>
            <input
              type="date"
              className={inputClass}
              value={shipDate}
              min={easternToday()}
              required
              onChange={(event) => setShipDate(event.target.value)}
            />
          </label>
          <label className="min-w-[12rem] flex-1">
            <span className="block text-xs text-[#5f5f59]">Delay note (optional, internal)</span>
            <input
              className={inputClass}
              value={delayNote}
              maxLength={500}
              onChange={(event) => setDelayNote(event.target.value)}
            />
          </label>
          <button type="submit" className={quietButtonClass} disabled={busy}>
            Send delay notice
          </button>
        </form>
      ) : null}

      {canResend ? (
        <form onSubmit={onResend} className="flex flex-wrap items-end gap-2">
          <label>
            <span className="block text-xs text-[#5f5f59]">Resend email</span>
            <select
              className={inputClass}
              value={resendWhich}
              onChange={(event) => setResendChoice(event.target.value)}
            >
              {resendOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className={quietButtonClass} disabled={busy || !resendWhich}>
            Resend
          </button>
        </form>
      ) : null}

      {error ? <p className="text-sm text-[#b42318]" role="alert">{error}</p> : null}
      {notice ? <p className="text-xs text-[#5f5f59]">{notice}</p> : null}
    </div>
  );
}
