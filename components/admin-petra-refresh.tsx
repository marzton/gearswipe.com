"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

type PlanSummary = {
  file: string;
  generated: string | null;
  checkedAt: number;
  refresh: {
    sku: string;
    qtyBefore: number | null;
    qtyAfter: number;
    notes: string[];
  }[];
  held: { sku: string; reason: string }[];
};

type ApiResponse = {
  ok?: boolean;
  error?: string;
  plan?: PlanSummary;
  applied?: string[];
  skipped?: string[];
};

const buttonClass =
  "border border-[#111111] bg-[#111111] px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-white disabled:opacity-50";
const quietButtonClass =
  "border border-[#deded7] bg-white px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-[#111111] disabled:opacity-50";

function formatTime(ms: number): string {
  return new Date(ms).toLocaleString("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Upload Petra's prodlist.csv, review what changes, then apply. */
export function AdminPetraRefresh() {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<PlanSummary | null>(null);
  // The file the shown plan was made from. Apply always sends this file, and
  // a response for a file that is no longer selected is discarded, so what is
  // applied is always what was shown.
  const [planFile, setPlanFile] = useState<File | null>(null);
  const selected = useRef<File | null>(null);
  const [result, setResult] = useState<{
    applied: string[];
    skipped: string[];
  } | null>(null);

  async function send(action: "plan" | "apply") {
    const target = action === "apply" ? planFile : file;
    if (!target || target !== selected.current) return;
    setBusy(true);
    setError(null);
    try {
      const body = new FormData();
      body.set("file", target);
      body.set("action", action);
      const response = await fetch("/api/admin/inventory/petra-refresh", {
        method: "POST",
        body,
      });
      const data = (await response
        .json()
        .catch(() => null)) as ApiResponse | null;
      if (target !== selected.current) return;
      if (!response.ok || !data?.ok || !data.plan) {
        setError(data?.error ?? `Request failed (${response.status}).`);
        return;
      }
      setPlan(data.plan);
      setPlanFile(target);
      if (action === "apply") {
        setResult({ applied: data.applied ?? [], skipped: data.skipped ?? [] });
        router.refresh();
      } else {
        setResult(null);
      }
    } catch {
      setError("Network error. Reload to check.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="file"
          accept=".csv,text/csv"
          aria-label="Petra product list (prodlist.csv)"
          disabled={busy}
          onChange={(event) => {
            const next = event.target.files?.[0] ?? null;
            selected.current = next;
            setFile(next);
            setPlan(null);
            setPlanFile(null);
            setResult(null);
            setError(null);
          }}
          className="text-sm"
        />
        <button
          type="button"
          className={quietButtonClass}
          disabled={!file || busy}
          onClick={() => send("plan")}
        >
          Check file
        </button>
      </div>

      {error ? <p className="text-sm text-[#b42318]">{error}</p> : null}

      {plan ? (
        <div className="space-y-3 border border-[#deded7] bg-white p-4 text-sm">
          <p>
            <strong>{plan.file}</strong>
            {plan.generated ? `: ${plan.generated}` : null}. New stock check
            time {formatTime(plan.checkedAt)}.
          </p>
          <p>
            {plan.refresh.length} to refresh, {plan.held.length} held.
          </p>
          {plan.refresh.length ? (
            <ul className="list-disc space-y-1 pl-5">
              {plan.refresh.map((item) => (
                <li key={item.sku} className="break-words">
                  {item.sku}: qty {item.qtyBefore ?? "—"} → {item.qtyAfter}
                  {item.notes.length ? ` (${item.notes.join("; ")})` : ""}
                </li>
              ))}
            </ul>
          ) : null}
          {plan.held.length ? (
            <ul className="list-disc space-y-1 pl-5 text-[#b42318]">
              {plan.held.map((item) => (
                <li key={item.sku} className="break-words">
                  Held {item.sku}: {item.reason}
                </li>
              ))}
            </ul>
          ) : null}
          {result ? (
            <p>
              Applied {result.applied.length}
              {result.skipped.length
                ? `; ${result.skipped.length} skipped because the record changed since the check (${result.skipped.join(", ")})`
                : ""}
              .
            </p>
          ) : plan.refresh.length ? (
            <button
              type="button"
              className={buttonClass}
              disabled={busy || !planFile || planFile !== file}
              onClick={() => send("apply")}
            >
              Apply {plan.refresh.length} stock updates
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
