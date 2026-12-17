import type { MailSender } from "./dropship-notifications.ts";
import { sendEmail } from "./email-service.ts";

export const DROPSHIP_SUPPORT_EMAIL = "support@gearswipe.com";

/**
 * A MailSender backed by Resend (lib/email-service.ts). sendEmail has no
 * cc field, so cc addresses are added to `to`. It never throws: any
 * failure comes back as { success: false } so a mail problem can't fail
 * the operator action that triggered it.
 */
export function createResendMailSender(): MailSender {
  return async (message) => {
    const primary = Array.isArray(message.to) ? message.to : [message.to];
    const to = Array.from(
      new Set([...primary, ...(message.cc ?? [])].map((address) => address.trim()).filter(Boolean)),
    );
    if (to.length === 0) return { success: false, reason: "no_recipient" };
    try {
      const result = await sendEmail({
        to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        replyTo: message.replyTo,
        from: message.from,
      });
      return { success: result.success, reason: result.reason, error: result.error };
    } catch (error) {
      return {
        success: false,
        reason: "provider_error",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };
}

export function dropshipMailOptions(origin: string): { siteOrigin: string; supportEmail: string } {
  return { siteOrigin: origin, supportEmail: DROPSHIP_SUPPORT_EMAIL };
}
