import type { NextRequest } from "next/server";
import { storeMailSubmission } from "../../../lib/mail-store";
import { resolveMailRoute } from "../../../lib/mail-routing";
import { sendMailRouteNotification } from "../../../lib/email-service";

export const runtime = "edge";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function asString(value: FormDataEntryValue | null) {
  return typeof value === "string" ? value.trim() : "";
}

function json(message: string, status = 200, extra: Record<string, unknown> = {}) {
  return Response.json({ ok: status < 400, message, ...extra }, { status });
}

export async function POST(request: NextRequest) {
  const formData = await request.formData().catch(() => null);
  if (!formData) {
    return json("Invalid form submission.", 400);
  }

  const workspace = asString(formData.get("workspace")) === "Gold Shore" ? "Gold Shore" : "Gearswipe";
  const name = asString(formData.get("name"));
  const email = asString(formData.get("email")).toLowerCase();
  const company = asString(formData.get("company"));
  const subject = asString(formData.get("subject"));
  const message = asString(formData.get("message"));

  if (name.length < 2 || !emailPattern.test(email) || message.length < 10) {
    return json("Please complete the required fields.", 400, {
      fieldErrors: {
        name: name.length < 2,
        email: !emailPattern.test(email),
        message: message.length < 10,
      },
    });
  }

  const result = await storeMailSubmission({
    workspace,
    formType: "contact",
    name,
    email,
    company,
    subject: subject || `${workspace} contact request`,
    message,
  });

  // The submission is already stored at this point; the notification email
  // is a separate step whose outcome must be reported, not swallowed.
  // `notification` reflects provider acceptance only — never delivery:
  //   "accepted"       Resend accepted the notification send
  //   "failed"         Resend was called and rejected/errored the send
  //   "not_configured" no RESEND_API_KEY, so no send was attempted
  const notificationResult = await sendMailRouteNotification({
    route: resolveMailRoute(workspace, "contact"),
    subject: subject || `${workspace} contact request`,
    name,
    email,
    company,
    message,
    formType: "contact",
  }).catch(() => null);

  const notification = notificationResult?.success
    ? "accepted"
    : notificationResult?.reason === "not_configured"
      ? "not_configured"
      : "failed";

  if (notification !== "accepted") {
    console.error("Contact submission stored but notification not sent.", {
      submissionId: result.row.id,
      workspace,
      email,
      notification,
      detail: notificationResult?.error ?? "notification send threw",
    });
  }

  return Response.json({
    ok: true,
    message:
      notification === "accepted"
        ? "Thanks — your message has been saved and the notification sent."
        : "Thanks — your message has been saved. The notification email could not be sent, but your message is on file and will be reviewed.",
    workspace,
    route: result.route,
    storage: result.source,
    notification,
  });
}

export async function GET() {
  return json("Method not allowed.", 405);
}
