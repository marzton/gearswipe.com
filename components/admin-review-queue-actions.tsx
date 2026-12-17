"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type Props = {
  gsId: string;
  title: string;
  state: string;
  dropshipEligible: string;
  /** Suggested price to prefill the approve form: approved price if set, else MAP, else MSRP. */
  suggestedPriceCents: number | null;
};

const buttonClass =
  "border border-[#111111] bg-[#111111] px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-white disabled:opacity-50";
const quietButtonClass =
  "border border-[#deded7] bg-white px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-[#111111] disabled:opacity-50";
const dangerButtonClass =
  "border border-[#b42318] bg-white px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-[#b42318] disabled:opacity-50";

/** Approve / reject / set dropship eligibility for one inventory record (Phase 1 review queue). */
export function AdminReviewQueueActions({ gsId, title, state, dropshipEligible, suggestedPriceCents }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [price, setPrice] = useState(
    suggestedPriceCents !== null ? (suggestedPriceCents / 100).toFixed(2) : "",
  );

  async function post(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/inventory/${encodeURIComponent(gsId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await response.json().catch(() => null)) as
        | { ok?: boolean; message?: string }
        | null;
      if (!response.ok || !data?.ok) {
        setError(data?.message ?? `Request failed (${response.status}).`);
        return;
      }
      router.refresh();
      setApproving(false);
    } catch {
      setError("Network error. Reload to check.");
    } finally {
      setBusy(false);
    }
  }

  function onApprove() {
    const cents = Math.round(Number(price) * 100);
    if (!Number.isInteger(cents) || cents <= 0) {
      setError("Enter a selling price greater than $0.");
      return;
    }
    void post({ action: "approve", approvedSellingPriceCents: cents });
  }

  function onReject() {
    const reason = window.prompt(`Reject ${title} — why?`);
    if (reason === null) return;
    if (!reason.trim()) {
      setError("A rejection reason is required.");
      return;
    }
    void post({ action: "reject", reason: reason.trim() });
  }

  function onToggleEligibility() {
    const next = dropshipEligible === "confirmed" ? "unknown" : "confirmed";
    void post({ action: "set_eligibility", value: next });
  }

  function onAdvance() {
    void post({ action: "advance_to_review" });
  }

  function onPushToMedusa() {
    void post({ action: "push_to_medusa" });
  }

  // Mirrors lib/inventory/lifecycle.ts TRANSITIONS exactly — a button that
  // posts an action the lifecycle table doesn't allow only ever surfaces as
  // a confusing "always fails" error, never a crash, but it's still wrong.
  // rejected -> needs_review is the plan's explicit, operator-only
  // un-reject path (a changed supplier row must never revive it automatically).
  const canAdvance = state === "imported" || state === "rejected";
  const canApprove = state === "needs_review";
  const canReject = state !== "rejected" && state !== "listed";
  // approved -> pushed_draft is a create; pushed_draft -> pushed_draft is a
  // re-push (updates the same Medusa draft, per evaluatePushEligibility).
  const canPush = state === "approved" || state === "pushed_draft";

  return (
    <div className="space-y-2">
      {approving ? (
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-[#7a7a74]">$</span>
          <input
            type="number"
            step="0.01"
            min="0.01"
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            className="w-20 border border-[#111111] px-1.5 py-1 text-xs"
            aria-label="Approved selling price"
          />
          <button type="button" className={buttonClass} disabled={busy} onClick={onApprove}>
            Confirm
          </button>
          <button type="button" className={quietButtonClass} disabled={busy} onClick={() => setApproving(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {canAdvance ? (
            <button type="button" className={buttonClass} disabled={busy} onClick={onAdvance}>
              {state === "rejected" ? "Un-reject" : "Move to review"}
            </button>
          ) : null}
          {canApprove ? (
            <button type="button" className={buttonClass} disabled={busy} onClick={() => setApproving(true)}>
              Approve
            </button>
          ) : null}
          {canPush ? (
            <button type="button" className={quietButtonClass} disabled={busy} onClick={onPushToMedusa}>
              {state === "pushed_draft" ? "Re-push to Medusa" : "Push to Medusa"}
            </button>
          ) : null}
          <button
            type="button"
            className={quietButtonClass}
            disabled={busy}
            onClick={onToggleEligibility}
            title="Operator-confirmed only — no feed sets this"
          >
            {dropshipEligible === "confirmed" ? "Eligibility: confirmed" : "Confirm dropship eligible"}
          </button>
          {canReject ? (
            <button type="button" className={dangerButtonClass} disabled={busy} onClick={onReject}>
              Reject
            </button>
          ) : null}
        </div>
      )}
      {error ? (
        <p className="max-w-[16rem] text-xs text-[#b42318]" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
