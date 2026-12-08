"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { TurnstileField } from "./turnstile-field";

type Status = "idle" | "submitting" | "success" | "error";

type CaptureState = {
  status: Status;
  message: string;
};

const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign"] as const;

const inputClass =
  "w-full border border-[#cfcfc8] bg-white px-3.5 py-3 text-[15px] text-[#111111] outline-none transition placeholder:text-[#8B8D8F] focus:border-[#111111]";
const labelClass = "grid gap-2 text-sm font-medium text-[#33332f]";
const buttonClass =
  "w-full border border-[#111111] bg-[#111111] px-5 py-3.5 font-mono text-xs font-semibold uppercase tracking-[0.09em] text-[#F2F0EA] transition hover:border-[#FF5A1F] hover:bg-[#FF5A1F] hover:text-[#111111] disabled:cursor-wait disabled:opacity-60 sm:w-auto";

function addUtmFields(formData: FormData) {
  const params = new URLSearchParams(window.location.search);
  for (const key of UTM_KEYS) {
    const value = params.get(key)?.trim();
    if (value) formData.set(key, value.slice(0, 160));
  }
}

async function postCapture(
  form: HTMLFormElement,
  source: "carpe-diem-interest" | "carpe-diem-concierge",
) {
  const formData = new FormData(form);
  formData.set("workspace", "Gearswipe");
  formData.set("source", source);
  addUtmFields(formData);

  const response = await fetch("/api/subscribe", {
    method: "POST",
    body: formData,
  }).catch(() => null);

  const payload = (await response?.json().catch(() => null)) as
    | { ok?: boolean; message?: string }
    | null;

  return { response, payload };
}

function StatusMessage({ state }: { state: CaptureState }) {
  if (!state.message) return null;

  return (
    <p
      role={state.status === "error" ? "alert" : "status"}
      className={`border px-3.5 py-3 text-sm leading-6 ${
        state.status === "success"
          ? "border-[#b8d8c2] bg-[#eef7ef] text-[#1c5536]"
          : state.status === "error"
            ? "border-[#efc1c1] bg-[#f8efef] text-[#8a1f1f]"
            : "border-[#deded7] bg-[#fafaf8] text-[#5f5f59]"
      }`}
    >
      {state.message}
    </p>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className={labelClass}>
      <span>{label}</span>
      {children}
    </label>
  );
}

export function CarpeDiemInterestForm() {
  const [state, setState] = useState<CaptureState>({ status: "idle", message: "" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setState({ status: "submitting", message: "Saving your interest..." });

    const { response, payload } = await postCapture(form, "carpe-diem-interest");

    if (!response?.ok || !payload?.ok) {
      setState({
        status: "error",
        message: payload?.message ?? "We could not save your interest. Please try again.",
      });
      return;
    }

    form.reset();
    setState({
      status: "success",
      message:
        payload.message ??
        "You're in. Check your inbox to confirm, and you'll get first access if the cardigan is stocked.",
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-4" aria-label="Declare interest in the Carpe Diem cardigan">
      <Field label="Email address">
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          placeholder="you@email.com"
          className={inputClass}
        />
      </Field>

      <Field label="Her size (optional)">
        <input
          name="size"
          type="text"
          autoComplete="off"
          placeholder="XS, S, M, L, XL, or not sure"
          className={inputClass}
        />
      </Field>

      <TurnstileField action="subscribe" />
      <StatusMessage state={state} />

      <div>
        <button type="submit" disabled={state.status === "submitting"} className={buttonClass}>
          {state.status === "submitting" ? "Saving..." : "Declare Interest"}
        </button>
      </div>
    </form>
  );
}

export function CarpeDiemConciergeForm() {
  const [state, setState] = useState<CaptureState>({ status: "idle", message: "" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setState({ status: "submitting", message: "Starting your gift list..." });

    const { response, payload } = await postCapture(form, "carpe-diem-concierge");

    if (!response?.ok || !payload?.ok) {
      setState({
        status: "error",
        message: payload?.message ?? "We could not start your gift list. Please try again.",
      });
      return;
    }

    form.reset();
    setState({
      status: "success",
      message:
        payload.message ??
        "You're on the list. Check your inbox to confirm, and we'll take it from there.",
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-4" aria-label="Build a holiday gift list with GearSwipe">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Your name">
          <input
            name="name"
            type="text"
            required
            autoComplete="name"
            placeholder="Your name"
            className={inputClass}
          />
        </Field>

        <Field label="Email address">
          <input
            name="email"
            type="email"
            required
            autoComplete="email"
            placeholder="you@email.com"
            className={inputClass}
          />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Who are you buying for?">
          <select name="recipient" required defaultValue="" className={inputClass}>
            <option value="" disabled>
              Choose one
            </option>
            <option value="wife">Wife</option>
            <option value="girlfriend">Girlfriend</option>
            <option value="significant-other">Significant other</option>
            <option value="mom">Mom</option>
          </select>
        </Field>

        <Field label="Budget range">
          <select name="budgetRange" required defaultValue="" className={inputClass}>
            <option value="" disabled>
              Choose a range
            </option>
            <option value="under-100">Under $100</option>
            <option value="100-250">$100–$250</option>
            <option value="250-500">$250–$500</option>
            <option value="500-plus">$500+ — make it count</option>
          </select>
        </Field>
      </div>

      <TurnstileField action="subscribe" />
      <StatusMessage state={state} />

      <div>
        <button type="submit" disabled={state.status === "submitting"} className={buttonClass}>
          {state.status === "submitting" ? "Starting..." : "Build Her Gift List"}
        </button>
      </div>
    </form>
  );
}
