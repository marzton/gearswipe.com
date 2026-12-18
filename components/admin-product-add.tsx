"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

const inputClass = "w-full border border-[#111111] px-2 py-1.5 text-sm";
const labelClass = "block text-xs font-medium uppercase tracking-[0.08em] text-[#5f5f59]";

function parseDollars(value: string): number | null {
  if (!value.trim()) return null;
  const cents = Math.round(Number(value) * 100);
  return Number.isInteger(cents) && cents >= 0 ? cents : null;
}

/**
 * Add-a-product form for the combined Products page. Posts to
 * POST /api/admin/inventory, which creates the record in the `imported`
 * state under the "manual" provider — from there the row's own controls
 * (Move to review → Approve → List) take it live.
 */
export function AdminProductAdd() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sku, setSku] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [upc, setUpc] = useState("");
  const [cost, setCost] = useState("");
  const [msrp, setMsrp] = useState("");
  const [map, setMap] = useState("");
  const [qty, setQty] = useState("0");

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    const costCents = parseDollars(cost);
    if (costCents === null) {
      setError("Dealer cost must be $0 or more.");
      return;
    }
    const qtyValue = Number(qty);
    if (!Number.isInteger(qtyValue) || qtyValue < 0) {
      setError("Quantity on hand must be a whole number, 0 or more.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceId: sku.trim(),
          title: title.trim(),
          description: description.trim() ? description.trim() : null,
          upc: upc.trim() ? upc.trim() : null,
          dealerCostCents: costCents,
          msrpCents: parseDollars(msrp),
          mapCents: parseDollars(map),
          qtyOnHand: qtyValue,
        }),
      });
      const data = (await response.json().catch(() => null)) as
        | { ok?: boolean; message?: string }
        | null;
      if (!response.ok || !data?.ok) {
        setError(data?.message ?? `Request failed (${response.status}).`);
        return;
      }
      setSku("");
      setTitle("");
      setDescription("");
      setUpc("");
      setCost("");
      setMsrp("");
      setMap("");
      setQty("0");
      router.refresh();
    } catch {
      setError("Network error. Reload to check.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-6 border border-[#deded7] bg-white p-4">
      <h2 className="text-base font-semibold">Add a product</h2>
      <p className="mt-1 text-sm text-[#5f5f59]">
        Added by hand, it enters as Imported — move it to review, approve a price, then list it,
        using the controls on its row.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className={labelClass}>
          SKU / source id
          <input required value={sku} onChange={(e) => setSku(e.target.value)} className={inputClass} />
        </label>
        <label className={labelClass}>
          Title
          <input required value={title} onChange={(e) => setTitle(e.target.value)} className={inputClass} />
        </label>
        <label className={labelClass}>
          UPC (optional)
          <input value={upc} onChange={(e) => setUpc(e.target.value)} className={inputClass} />
        </label>
        <label className={labelClass}>
          Qty on hand
          <input required value={qty} onChange={(e) => setQty(e.target.value)} inputMode="numeric" className={inputClass} />
        </label>
        <label className={labelClass}>
          Dealer cost $
          <input required value={cost} onChange={(e) => setCost(e.target.value)} inputMode="decimal" className={inputClass} />
        </label>
        <label className={labelClass}>
          MSRP $ (optional)
          <input value={msrp} onChange={(e) => setMsrp(e.target.value)} inputMode="decimal" className={inputClass} />
        </label>
        <label className={labelClass}>
          MAP $ (optional)
          <input value={map} onChange={(e) => setMap(e.target.value)} inputMode="decimal" className={inputClass} />
        </label>
        <label className={labelClass}>
          Description (optional)
          <input value={description} onChange={(e) => setDescription(e.target.value)} className={inputClass} />
        </label>
      </div>
      <button
        type="submit"
        disabled={busy}
        className="mt-3 border border-[#111111] bg-[#111111] px-4 py-2 text-xs font-medium uppercase tracking-[0.18em] text-white disabled:opacity-50"
      >
        Add product
      </button>
      {error ? (
        <p className="mt-2 text-sm text-[#b42318]" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
