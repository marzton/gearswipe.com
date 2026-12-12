/**
 * Email service using Resend (SMTP relay)
 * Logs all sent emails to D1 database for audit trail
 */

interface EmailOptions {
  to: string | string[]
  subject: string
  html: string
  text?: string
  replyTo?: string
  from?: string
}

/**
 * Why a send did not happen:
 * - 'not_configured': RESEND_API_KEY is missing, so no send was attempted.
 *   This is the ONLY configuration problem this module can detect. In
 *   particular it cannot detect an unverifiable sender: a `from` address
 *   whose domain is not verified with Resend is only rejected by Resend at
 *   send time and therefore surfaces as 'provider_error'.
 * - 'provider_error': Resend was called and rejected the send, or the
 *   request itself failed (network, malformed response, ...).
 */
export type EmailFailureReason = 'not_configured' | 'provider_error'

interface SendEmailResult {
  /**
   * `success` means the provider ACCEPTED the send (Resend returned a
   * message id). Acceptance is not delivery: nothing in this module can
   * observe whether the message reached an inbox, and callers must not
   * word outcomes as delivery.
   */
  success: boolean
  messageId?: string
  error?: string
  /** Present on every failure; distinguishes the two operator problems. */
  reason?: EmailFailureReason
}

export async function sendEmail(options: EmailOptions): Promise<SendEmailResult> {
  const { to, subject, html, text, replyTo, from } = options

  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    console.error('Missing RESEND_API_KEY environment variable')
    return {
      success: false,
      reason: 'not_configured',
      error: 'Email service not configured',
    }
  }

  // Sender precedence: a caller-provided `from` wins over EMAIL_FROM.
  // Mail-route notifications (sendMailRouteNotification below) always pass
  // the route's `from` from lib/mail-routing.ts — for the Gearswipe contact
  // route that is no-reply@gearswipe.com — so THAT address's domain is the
  // one that must be verified with Resend; setting EMAIL_FROM alone does
  // not change the sender for those notifications.
  const fromEmail = from || process.env.EMAIL_FROM || 'noreply@example.com'

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        from: fromEmail,
        to: Array.isArray(to) ? to : [to],
        subject,
        html,
        text,
        reply_to: replyTo,
      }),
    })

    if (!response.ok) {
      const error = await response.json()
      throw new Error(JSON.stringify(error))
    }

    const data = await response.json()

    // A 2xx without a message id is not an accepted send: Resend accepted
    // nothing we can reference, so report it as a provider failure rather
    // than a success with an undefined id.
    if (typeof data?.id !== 'string' || data.id.length === 0) {
      console.error('Email send failed: Resend response missing message id')
      return {
        success: false,
        reason: 'provider_error',
        error: 'Resend response missing message id',
      }
    }

    // Log successful send (optional - implement D1 logging if needed)
    console.log(`Email sent: ${data.id} to ${to}`)

    return {
      success: true,
      messageId: data.id,
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    console.error(`Email send failed: ${errorMessage}`)

    return {
      success: false,
      reason: 'provider_error',
      error: errorMessage,
    }
  }
}

// Helper: Send welcome email to new user
export async function sendWelcomeEmail(
  email: string,
  name: string,
  siteName: string
): Promise<SendEmailResult> {
  return sendEmail({
    to: email,
    subject: `Welcome to ${siteName}!`,
    html: `
      <h1>Welcome, ${name}!</h1>
      <p>Your account has been created successfully.</p>
      <p>Start exploring below.</p>
      <a href="${process.env.NEXTAUTH_URL}/">Visit ${siteName}</a>
    `,
    text: `Welcome to ${siteName}! Visit us at ${process.env.NEXTAUTH_URL}/`,
  })
}

// Helper: Send password reset email
export async function sendPasswordResetEmail(
  email: string,
  resetUrl: string,
  siteName: string
): Promise<SendEmailResult> {
  return sendEmail({
    to: email,
    subject: `Reset your ${siteName} password`,
    html: `
      <h1>Password Reset Request</h1>
      <p>We received a request to reset your password.</p>
      <p>Click the link below to reset it (valid for 24 hours):</p>
      <a href="${resetUrl}">Reset Password</a>
      <p>If you didn't request this, you can ignore this email.</p>
    `,
    text: `Password reset link: ${resetUrl}`,
  })
}

// Helper: Send contact form response
export async function sendContactFormResponse(
  to: string,
  name: string,
  siteName: string
): Promise<SendEmailResult> {
  return sendEmail({
    to,
    subject: `We received your message - ${siteName}`,
    html: `
      <h1>Thank you for contacting us!</h1>
      <p>Hi ${name},</p>
      <p>We've received your message and will get back to you as soon as possible.</p>
      <p>Best regards,<br/>The ${siteName} Team</p>
    `,
    text: `Thank you for contacting ${siteName}. We'll be in touch soon.`,
  })
}

// Helper: Send auto-reply from worker
export async function sendAutoReply(
  to: string,
  subject: string,
  message: string
): Promise<SendEmailResult> {
  return sendEmail({
    to,
    subject: `Auto-reply: ${subject}`,
    html: `
      <p>${message}</p>
      <p>This is an automated response. We will review your message shortly.</p>
    `,
    text: message,
  })
}

// Helper: Notify a mail route's internal recipients about a form submission.
// `route` comes from lib/mail-routing.ts's resolveMailRoute() and carries the
// `to`/`cc`/`from` addresses for the workspace + form type being notified.
export async function sendMailRouteNotification(options: {
  route: { to: string[]; cc: string[]; from: string; subjectPrefix: string }
  subject: string
  name: string
  email: string
  company?: string
  message: string
  formType: 'contact' | 'quote' | 'auth' | 'support' | 'subscribe'
}): Promise<SendEmailResult> {
  const { route, subject, name, email, company, message, formType } = options

  const typeLabel = {
    contact: 'Contact Form',
    quote: 'Quote Request',
    auth: 'Access Request',
    support: 'Support Request',
    subscribe: 'Newsletter Signup',
  }[formType]

  const bodyLines = [
    name ? `Name: ${name}` : null,
    email ? `Email: ${email}` : null,
    company ? `Company: ${company}` : null,
    '',
    message,
  ].filter((line): line is string => line !== null)

  return sendEmail({
    to: route.to,
    from: route.from,
    replyTo: email || undefined,
    subject: `${route.subjectPrefix} ${typeLabel}: ${subject}`,
    html: `
      <h2>${typeLabel} Received</h2>
      ${bodyLines.map((line) => `<p>${line}</p>`).join('\n')}
      <p>Review this submission in the admin dashboard.</p>
    `,
    text: bodyLines.join('\n'),
  })
}

// Helper: Send a signup email-verification code to the person signing up.
export async function sendVerificationCodeEmail(
  to: string,
  code: string,
  siteName: string
): Promise<SendEmailResult> {
  // No email provider configured outside production: log instead of failing
  // closed, so the verify step stays testable locally without a real key.
  if (!process.env.RESEND_API_KEY && process.env.NODE_ENV !== 'production') {
    console.log(`[dev] Verification code for ${to}: ${code}`)
    return { success: true, messageId: 'dev-console-log' }
  }

  return sendEmail({
    to,
    subject: `Your ${siteName} verification code: ${code}`,
    html: `
      <h1>Verify your email</h1>
      <p>Your verification code is:</p>
      <p style="font-size: 32px; font-weight: 700; letter-spacing: 4px;">${code}</p>
      <p>This code expires in 10 minutes. If you didn't request this, you can ignore this email.</p>
    `,
    text: `Your ${siteName} verification code is ${code}. It expires in 10 minutes.`,
  })
}
