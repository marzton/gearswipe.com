import type { NextRequest } from "next/server";
import { storeNewsletterSignup } from "../../../lib/mail-store";
import { resolveMailRoute } from "../../../lib/mail-routing";
import { sendMailRouteNotification } from "../../../lib/email-service";
import { verifyTurnstile } from "../../../lib/turnstile";

export const runtime = "edge";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const DEFAULT_SUBSCRIBE_SOURCE = "gearswipe-subscribe";
const SUBSCRIBE_SOURCES = new Set([
  DEFAULT_SUBSCRIBE_SOURCE,
  "carpe-diem-interest",
  "carpe-diem-concierge",
]);

const CAPTURE_METADATA_FIELDS = [
  ["size", "size"],
  ["recipient", "recipient"],
  ["budgetRange", "budgetRange"],
  ["utm_source", "utmSource"],
  ["utm_medium", "utmMedium"],
  ["utm_campaign", "utmCampaign"],
] as const;

function asString(value: FormDataEntryValue | null | undefined) {
  return typeof value === "string" ? value.trim() : "";
}

function subscribeSource(value: FormDataEntryValue | null | undefined) {
  const source = asString(value);
  return SUBSCRIBE_SOURCES.has(source) ? source : DEFAULT_SUBSCRIBE_SOURCE;
}

function captureMetadata(formData: FormData | null) {
  if (!formData) return undefined;

  const metadata = Object.fromEntries(
    CAPTURE_METADATA_FIELDS.flatMap(([formField, metadataField]) => {
      const value = asString(formData.get(formField)).slice(0, 160);
      return value ? [[metadataField, value]] : [];
    }),
  );

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

function metadataSummary(metadata: Record<string, string> | undefined) {
  if (!metadata) return "";
  return Object.entries(metadata)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
}

function json(message: string, status = 200, extra: Record<string, unknown> = {}) {
  return Response.json({ ok: status < 400, message, ...extra }, { status });
}

export async function POST(request: NextRequest) {
  const runtimeEnv = (globalThis as typeof globalThis & {
    __GEARSWIPE_ENV__?: { GS_API?: { fetch(input: Request): Promise<Response> } };
  }).__GEARSWIPE_ENV__;
  if (runtimeEnv?.GS_API) {
    const formData = await request.clone().formData().catch(() => null);
    const email = asString(formData?.get("email")).toLowerCase();
    const name = asString(formData?.get("name"));
    const source = subscribeSource(formData?.get("source"));
    const metadata = captureMetadata(formData);
    const turnstileToken = asString(formData?.get("cf-turnstile-response"));
    const response = await runtimeEnv.GS_API.fetch(new Request("https://gs-api.internal/v1/forms/newsletter/submissions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, name, source, turnstileToken, ...(metadata ? { metadata } : {}) }),
    }));
    return new Response(response.body, { status: response.status, headers: response.headers });
  }
  if (!(await verifyTurnstile(request, "subscribe"))) {
    return json("Please complete the bot verification.", 403);
  }
  const formData = await request.formData().catch(() => null);
  if (!formData) {
    return json("Invalid form submission.", 400);
  }

  const workspace = asString(formData.get("workspace")) === "Gold Shore" ? "Gold Shore" : "Gearswipe";
  const email = asString(formData.get("email")).toLowerCase();
  const source = subscribeSource(formData.get("source"));
  const metadata = captureMetadata(formData);

  if (!emailPattern.test(email)) {
    return json("Please enter a valid email address.", 400, {
      fieldErrors: {
        email: true,
      },
    });
  }

  const result = await storeNewsletterSignup({ workspace, email });

  await sendMailRouteNotification({
    route: resolveMailRoute(workspace, "subscribe"),
    subject: `${workspace} newsletter signup`,
name: asString(formData.get("name")),
    email,
    message: [
      `Newsletter signup received for ${workspace}.`,
      `Source: ${source}.`,
      metadataSummary(metadata),
    ]
      .filter(Boolean)
      .join("\n"),
    formType: "subscribe",
  }).catch(() => null);

  return Response.json({
    ok: true,
    message: "Subscription saved. Check your inbox for updates.",
    workspace,
    source,
    route: result.route,
    storage: result.source,
  });
}

export async function GET() {
  return json("Method not allowed.", 405);
}
