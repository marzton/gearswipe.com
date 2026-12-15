import Stripe from "stripe";

import { getRuntimeEnv } from "@/db";
import type { D1Like } from "@/lib/license-pool";
import {
  cancelDropshipOrder,
  markOrderedWithSupplier,
  markShipped,
  type DropshipAdminResult,
  type DropshipOrderAdminRow,
  type StripeRefundClient,
} from "@/lib/dropship-orders-admin";
import { createResendMailSender, dropshipMailOptions } from "@/lib/dropship-mailer";
import { sendBuyerCancelled, sendBuyerShipped } from "@/lib/dropship-notifications";
import { authorizeOperator, operatorApiFailure } from "@/lib/operator-auth";
import {
  assertTestModeSecretKey,
  createStripeClient,
  isStripeLiveModeEnabled,
  getStripeEnv,
  StripeCheckoutError,
} from "@/lib/stripe-checkout";

export const runtime = "edge";

type EmailOutcome = "sent" | "already_sent" | "failed" | "no_recipient";

function getOrdersDb(): D1Like | null {
  return (getRuntimeEnv()?.DB as unknown as D1Like | undefined) ?? null;
}

/**
 * The shared client plus refunds. createStripeClient() rejects a missing key,
 * and a live key unless STRIPE_LIVE_MODE is on; the refund uses the same key.
 */
function createRefundClient(): StripeRefundClient {
  const base = createStripeClient();
  const secretKey = getStripeEnv().STRIPE_SECRET_KEY ?? "";
  assertTestModeSecretKey(secretKey, { allowLive: isStripeLiveModeEnabled() });
  const stripe = new Stripe(secretKey, { httpClient: Stripe.createFetchHttpClient() });
  return {
    ...base,
    refunds: {
      create: (params, options) => stripe.refunds.create(params, options),
    },
  };
}

function failureResponse(result: Extract<DropshipAdminResult, { ok: false }>): Response {
  const status = result.code === "not_found" ? 404 : result.code === "invalid_transition" ? 409 : 400;
  return Response.json({ ok: false, code: result.code, message: result.message }, { status });
}

async function sendQuietly(send: () => Promise<EmailOutcome>, orderId: string): Promise<EmailOutcome> {
  try {
    return await send();
  } catch (error) {
    console.error("Dropship buyer email failed for order", orderId, error);
    return "failed";
  }
}

/**
 * POST one operator step on a dropship order:
 *   { action: "ordered", supplierOrderRef }
 *   { action: "shipped", carrier, trackingNumber }
 *   { action: "cancel", refund: boolean, reason? }
 * After a shipped or cancel step the buyer is emailed; a mail failure is
 * reported as `email` and never fails the request.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authorization = await authorizeOperator();
  if (!authorization.authorized) return operatorApiFailure(authorization);

  // Order actions can move money: accept them only from this site's own
  // pages, as JSON, so another site can't post a form on the owner's behalf.
  const requestOrigin = request.headers.get("origin");
  const contentType = request.headers.get("content-type") ?? "";
  if (!requestOrigin || requestOrigin !== new URL(request.url).origin || !contentType.includes("application/json")) {
    return Response.json({ ok: false, code: "forbidden", message: "Request not allowed." }, { status: 403 });
  }

  const db = getOrdersDb();
  if (!db) {
    return Response.json({ ok: false, code: "database_unavailable" }, { status: 503 });
  }

  const { id } = await params;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = typeof body?.action === "string" ? body.action : "";
  const origin = new URL(request.url).origin;

  if (action === "ordered") {
    const result = await markOrderedWithSupplier(db, id, {
      supplierOrderRef: typeof body?.supplierOrderRef === "string" ? body.supplierOrderRef : "",
    });
    if (!result.ok) return failureResponse(result);
    return Response.json({ ok: true, order: result.order });
  }

  if (action === "shipped") {
    const result = await markShipped(db, id, {
      carrier: typeof body?.carrier === "string" ? body.carrier : "",
      trackingNumber: typeof body?.trackingNumber === "string" ? body.trackingNumber : "",
    });
    if (!result.ok) return failureResponse(result);
    const order: DropshipOrderAdminRow = result.order;
    const email = await sendQuietly(
      () => sendBuyerShipped(db, order, createResendMailSender(), dropshipMailOptions(origin)),
      order.id,
    );
    return Response.json({ ok: true, order, email });
  }

  if (action === "cancel") {
    if (typeof body?.refund !== "boolean") {
      return Response.json(
        { ok: false, code: "invalid_input", message: "Say whether to refund." },
        { status: 400 },
      );
    }
    const refund = body.refund;
    const reason = typeof body?.reason === "string" ? body.reason : undefined;

    let stripe: StripeRefundClient | null = null;
    if (refund) {
      try {
        stripe = createRefundClient();
      } catch (error) {
        console.error("Stripe client unavailable for dropship refund:", error);
        const message =
          error instanceof StripeCheckoutError && error.code === "live_key_rejected"
            ? "The configured Stripe key isn't allowed while live mode is off, so the refund wasn't made."
            : "Stripe isn't configured, so the refund wasn't made. Nothing changed.";
        return Response.json({ ok: false, code: "stripe_unavailable", message }, { status: 503 });
      }
    }

    let result: DropshipAdminResult;
    try {
      result = await cancelDropshipOrder(db, stripe, id, { refund, reason });
    } catch (error) {
      console.error("Stripe refund failed for dropship order", id, error);
      return Response.json(
        {
          ok: false,
          code: "stripe_error",
          message: "The refund didn't finish. Check the payment in Stripe before you ship or try again.",
        },
        { status: 502 },
      );
    }
    if (!result.ok) return failureResponse(result);
    const order: DropshipOrderAdminRow = result.order;
    const email = await sendQuietly(
      () =>
        sendBuyerCancelled(db, order, createResendMailSender(), {
          refunded: refund,
          ...dropshipMailOptions(origin),
        }),
      order.id,
    );
    return Response.json({ ok: true, order, email });
  }

  return Response.json(
    { ok: false, code: "invalid_input", message: "Unknown action." },
    { status: 400 },
  );
}
