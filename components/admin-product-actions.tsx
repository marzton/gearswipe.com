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
  /** False when a buy gate other than state fails; List is then disabled. */
  canList: boolean;
  openOrders: number;
  /** Current values, prefilled into the edit form. */
  gsTitle: string | null;
  gsDescription: string | null;
  category: string | null;
  dealerCostCents: number;
  msrpCents: number | null;
  mapCents: number | null;
  qtyOnHand: number;
};

const buttonClass =
  "border border-[#111111] bg-[#111111] px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-white disabled:opacity-50";
const quietButtonClass =
  "border border-[#deded7] bg-white px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-[#111111] disabled:opacity-50";
const dangerButtonClass =
  "border border-[#b42318] bg-white px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-[#b42318] disabled:opacity-50";
const inputClass = "w-full border border-[#111111] px-1.5 py-1 text-xs";
const labelClass = "block text-[11px] font-medium uppercase tracking-[0.08em] text-[#5f5f59]";

function dollars(cents: number | null): string {
  return cents === null ? "" : (cents / 100).toFixed(2);
}

function parseDollars(value: string): number | null {
  if (!value.trim()) return null;
  const cents = Math.round(Number(value) * 100);
  return Number.isInteger(cents) && cents >= 0 ? cents : null;
}

/**
 * Every operator control for one product, on the combined Products page.
 * Each button posts a real action to /api/admin/inventory/[id] (or DELETEs
 * it) and refreshes on success; failures surface the route's own message.
 * No control here is decorative.
 */
export function AdminProductActions(props: Props) {
  const { gsId, title, state, dropshipEligible, openOrders } = props;
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"idle" | "approve" | "edit">("idle");
  const [price, setPrice] = useState(dollars(props.suggestedPriceCents));

  const [editTitle, setEditTitle] = useState(props.gsTitle ?? "");
  const [editDescription, setEditDescription] = useState(props.gsDescription ?? "");
  const [editCategory, setEditCategory] = useState(props.category ?? "");
  const [editCost, setEditCost] = useState(dollars(props.dealerCostCents));
  const [editMsrp, setEditMsrp] = useState(dollars(props.msrpCents));
  const [editMap, setEditMap] = useState(dollars(props.mapCents));
  const [editQty, setEditQty] = useState(String(props.qtyOnHand));
  const [editChecked, setEditChecked] = useState(false);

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
        return false;
      }
      router.refresh();
      return true;
    } catch {
      setError("Network error. Reload to check.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function onDelete() {
    if (!window.confirm(`Delete ${title} for good? Its order history stays, the product record goes.`)) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/inventory/${encodeURIComponent(gsId)}`, {
        method: "DELETE",
      });
      const data = (await response.json().catch(() => null)) as
        | { ok?: boolean; message?: string }
        | null;
      if (!response.ok || !data?.ok) {
        setError(data?.message ?? `Request failed (${response.status}).`);
        return;
      }
      router.refresh();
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
    void post({ action: "approve", approvedSellingPriceCents: cents }).then((ok) => {
      if (ok) setMode("idle");
    });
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

  function onUnlist() {
    const orders =
      openOrders > 0
        ? ` Its ${openOrders} open order${openOrders === 1 ? "" : "s"} stay as they are.`
        : "";
    if (!window.confirm(`Take ${title} off the shop?${orders}`)) return;
    void post({ action: "unlist" });
  }

  function onSaveEdit() {
    const cost = parseDollars(editCost);
    if (cost === null) {
      setError("Dealer cost must be $0 or more.");
      return;
    }
    const qty = Number(editQty);
    if (!Number.isInteger(qty) || qty < 0) {
      setError("Quantity on hand must be a whole number, 0 or more.");
      return;
    }
    void post({
      action: "update",
      gsTitle: editTitle,
      gsDescription: editDescription,
      category: editCategory,
      dealerCostCents: cost,
      msrpCents: parseDollars(editMsrp),
      mapCents: parseDollars(editMap),
      qtyOnHand: qty,
      markStockChecked: editChecked,
    }).then((ok) => {
      if (ok) setMode("idle");
    });
  }

  const canAdvance = state === "imported" || state === "rejected";
  const canApprove = state === "needs_review";
  const canReject = state !== "rejected" && state !== "listed";
  const listEnabled = (state === "approved" || state === "pushed_draft") && props.canList;

  return (
    <div className="space-y-2">
      {mode === "approve" ? (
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
          <button type="button" className={quietButtonClass} disabled={busy} onClick={() => setMode("idle")}>
            Cancel
          </button>
        </div>
      ) : mode === "edit" ? (
        <div className="w-64 space-y-2 border border-[#deded7] bg-[#fafaf8] p-2">
          <label className={labelClass}>
            Display title
            <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className={inputClass} />
          </label>
          <label className={labelClass}>
            Description
            <textarea
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              className={inputClass}
              rows={2}
            />
          </label>
          <label className={labelClass}>
            Category
            <input value={editCategory} onChange={(e) => setEditCategory(e.target.value)} className={inputClass} />
          </label>
          <div className="grid grid-cols-3 gap-2">
            <label className={labelClass}>
              Cost $
              <input value={editCost} onChange={(e) => setEditCost(e.target.value)} inputMode="decimal" className={inputClass} />
            </label>
            <label className={labelClass}>
              MSRP $
              <input value={editMsrp} onChange={(e) => setEditMsrp(e.target.value)} inputMode="decimal" className={inputClass} />
            </label>
            <label className={labelClass}>
              MAP $
              <input value={editMap} onChange={(e) => setEditMap(e.target.value)} inputMode="decimal" className={inputClass} />
            </label>
          </div>
          <label className={labelClass}>
            Qty on hand
            <input value={editQty} onChange={(e) => setEditQty(e.target.value)} inputMode="numeric" className={inputClass} />
          </label>
          <label className="flex items-center gap-2 text-xs text-[#111111]">
            <input
              type="checkbox"
              checked={editChecked}
              onChange={(e) => setEditChecked(e.target.checked)}
            />
            I checked the stock just now
          </label>
          <div className="flex gap-1.5">
            <button type="button" className={buttonClass} disabled={busy} onClick={onSaveEdit}>
              Save
            </button>
            <button type="button" className={quietButtonClass} disabled={busy} onClick={() => setMode("idle")}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {canAdvance ? (
            <button
              type="button"
              className={buttonClass}
              disabled={busy}
              onClick={() => void post({ action: "advance_to_review" })}
            >
              {state === "rejected" ? "Un-reject" : "Move to review"}
            </button>
          ) : null}
          {canApprove ? (
            <button type="button" className={buttonClass} disabled={busy} onClick={() => setMode("approve")}>
              Approve
            </button>
          ) : null}
          {state === "listed" ? (
            <button type="button" className={quietButtonClass} disabled={busy} onClick={onUnlist}>
              Unlist
            </button>
          ) : state === "approved" || state === "pushed_draft" ? (
            <button
              type="button"
              className={buttonClass}
              disabled={busy || !listEnabled}
              title={listEnabled ? undefined : "Fix the blockers first"}
              onClick={() => void post({ action: "list" })}
            >
              List
            </button>
          ) : null}
          <button
            type="button"
            className={quietButtonClass}
            disabled={busy}
            onClick={() =>
              void post({
                action: "set_eligibility",
                value: dropshipEligible === "confirmed" ? "unknown" : "confirmed",
              })
            }
            title="Operator-confirmed only — no feed sets this"
          >
            {dropshipEligible === "confirmed" ? "Eligibility: confirmed" : "Confirm dropship eligible"}
          </button>
          <button type="button" className={quietButtonClass} disabled={busy} onClick={() => setMode("edit")}>
            Edit
          </button>
          {canReject ? (
            <button type="button" className={dangerButtonClass} disabled={busy} onClick={onReject}>
              Reject
            </button>
          ) : null}
          <button
            type="button"
            className={dangerButtonClass}
            disabled={busy || openOrders > 0}
            title={openOrders > 0 ? "Open orders need this record — unlist instead" : undefined}
            onClick={() => void onDelete()}
          >
            Delete
          </button>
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
