"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type Props = {
  gsId: string;
  title: string;
  state: string;
  /** False when a gate other than state fails; List is then disabled. */
  canList: boolean;
  openOrders: number;
};

const buttonClass =
  "border border-[#111111] bg-[#111111] px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-white disabled:opacity-50";
const quietButtonClass =
  "border border-[#deded7] bg-white px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-[#111111] disabled:opacity-50";

/** List / Unlist for one inventory record. Posts to the admin API and refreshes the page. */
export function AdminInventoryActions({ gsId, title, state, canList, openOrders }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function post(action: "list" | "unlist") {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/inventory/${encodeURIComponent(gsId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = (await response.json().catch(() => null)) as
        | { ok?: boolean; message?: string; error?: string }
        | null;
      if (!response.ok || !data?.ok) {
        setError(data?.message ?? data?.error ?? `Request failed (${response.status}).`);
        return;
      }
      router.refresh();
    } catch {
      setError("Network error. Reload to check.");
    } finally {
      setBusy(false);
    }
  }

  function onUnlist() {
    const orders =
      openOrders > 0
        ? ` Its ${openOrders} open order${openOrders === 1 ? "" : "s"} stay as they are.`
        : "";
    if (!window.confirm(`Take ${title} off the shop?${orders}`)) return;
    void post("unlist");
  }

  return (
    <div className="space-y-1">
      {state === "listed" ? (
        <button type="button" className={quietButtonClass} disabled={busy} onClick={onUnlist}>
          Unlist
        </button>
      ) : (
        <button
          type="button"
          className={buttonClass}
          disabled={busy || !canList}
          title={canList ? undefined : "Fix the blockers first"}
          onClick={() => void post("list")}
        >
          List
        </button>
      )}
      {error ? (
        <p className="max-w-[14rem] text-xs text-[#b42318]" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
