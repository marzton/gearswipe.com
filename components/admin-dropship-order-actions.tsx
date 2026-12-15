"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

type Props = {
  orderId: string;
  orderLabel: string;
  status: string;
  currentCarrier?: string | null;
  currentTracking?: string | null;
};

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
  currentTracking,
}: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [supplierRef, setSupplierRef] = useState("");
  const [carrier, setCarrier] = useState(currentCarrier ?? "ups");
  const [tracking, setTracking] = useState(currentTracking ?? "");
  const [reason, setReason] = useState("");

  const canOrder = status === "paid";
  const canShip = status === "paid" || status === "ordered_with_supplier" || status === "shipped";
  const canCancel = status === "paid" || status === "ordered_with_supplier";
  if (!canOrder && !canShip && !canCancel) return null;

  async function post(payload: Record<string, unknown>) {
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
        | { ok?: boolean; message?: string; error?: string; email?: string }
        | null;
      if (!response.ok || !data?.ok) {
        setError(data?.message ?? data?.error ?? `Request failed (${response.status}).`);
        return;
      }
      if (data.email) {
        const emailText: Record<string, string> = {
          sent: "Buyer email sent.",
          already_sent: "Buyer was already emailed for this step.",
          failed: "Saved, but the buyer email failed to send.",
          no_recipient: "Saved. No buyer email on file, so no email was sent.",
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
    void post({ action: "shipped", carrier, trackingNumber: tracking });
  }

  function onCancel(refund: boolean) {
    const question = refund
      ? `Cancel ${orderLabel} and refund the buyer in full through Stripe? This can't be undone.`
      : `Cancel ${orderLabel} without a refund? This can't be undone.`;
    if (!window.confirm(question)) return;
    void post({ action: "cancel", refund, reason: reason.trim() || undefined });
  }

  return (
    <div className="mt-3 space-y-3 border-t border-[#ededeb] pt-3 text-sm">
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
            Cancel and refund
          </button>
        </div>
      ) : null}

      {error ? <p className="text-sm text-[#b42318]" role="alert">{error}</p> : null}
      {notice ? <p className="text-xs text-[#5f5f59]">{notice}</p> : null}
    </div>
  );
}
