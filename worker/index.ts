/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { resolveMailRoute } from "../lib/mail-routing";
import { searchCatalog } from "../lib/catalog-search";
import { sendAutoReply } from "../lib/email-service";
import { storeMailSubmission } from "../lib/mail-store";
import { LANDING_PAGE_HTML } from "./landing-page";
import { runStockAlert } from "../lib/inventory/stock-alert";
import { createResendMailSender } from "../lib/dropship-mailer";
import {
  importPetraMail,
  importPetraUrl,
  MAX_FEED_MAIL_BYTES,
  PETRA_FEED_ADDRESS,
  readBounded,
  sendImportSummary,
} from "../lib/inventory/petra-auto-import";

export { GearSwipeProductResearchWorkflow } from "./workflows/product-research";
export { GearSwipeDiscoveryWorkflow } from "./workflows/discovery";
export { GearSwipeTargetedSearchWorkflow } from "./workflows/targeted-search";
export { GearSwipeEditorialWorkflow } from "./workflows/editorial";

interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  GS_API: Fetcher;
  CLOUDFLARE_ACCESS_AUDIENCE?: string;
  CLOUDFLARE_ACCESS_TEAM_DOMAIN?: string;
  /** Optional: https link to Petra's product list, fetched by the daily cron. */
  PETRA_FEED_URL?: string;
  /** Who may email Petra files to petra-feed@: addresses and @domains, comma separated. */
  PETRA_FEED_SENDERS?: string;
  EMAIL?: {
    send(input: {
      to: string | string[];
      from: { email: string; name?: string };
      subject: string;
      text: string;
      html: string;
      replyTo?: string;
      headers?: Record<string, string>;
    }): Promise<unknown>;
  };
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

// Baseline security headers applied to every response at the edge.
//
// HSTS is deliberately in "safe mode": a one-day max-age with no
// includeSubDomains and no preload. Browsers cache HSTS, so a long or
// preloaded policy cannot be undone by shipping a fix — it has to expire.
// Raise to 31536000 with preload only once every hostname on the domain,
// including any future api. subdomain, is confirmed HTTPS-only.
//
// Content-Security-Policy is intentionally NOT set here. A CSP strict enough
// to be worth having would need testing against React hydration and any
// Shopify/analytics scripts added later; shipping one blind would risk
// breaking the storefront. Add it deliberately, behind a preview deploy.
const SECURITY_HEADERS: Record<string, string> = {
  "Strict-Transport-Security": "max-age=86400",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "SAMEORIGIN",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

function withSecurityHeaders(response: Response): Response {
  // WebSocket upgrades (101) carry no body and cannot be reconstructed.
  if (response.status === 101 || (response as Response & { webSocket?: unknown }).webSocket) {
    return response;
  }

  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    // Never clobber a header the app set deliberately.
    if (!headers.has(name)) headers.set(name, value);
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function landingResponse(status = 200): Response {
  return new Response(LANDING_PAGE_HTML, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Short TTL: this page is edited often while the app router is brought up.
      "cache-control": "public, max-age=0, must-revalidate",
    },
  });
}

function wantsHtml(request: Request): boolean {
  return (request.headers.get("accept") ?? "").includes("text/html");
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    (globalThis as typeof globalThis & { __GEARSWIPE_ENV__?: Env }).__GEARSWIPE_ENV__ = env;
    const url = new URL(request.url);

    // Internal service-binding surface. Requests addressed to the fake
    // gearswipe.internal host can only arrive through a Cloudflare service
    // binding (e.g. gs-api's GEARSWIPE binding); they are never routable
    // from the public internet. Mirrors the gs-api.internal pattern
    // GearSwipe itself uses when calling gs-api.
    if (url.hostname === "gearswipe.internal") {
      if (url.pathname === "/internal/catalog/search") {
        const query = url.searchParams.get("q") ?? "";
        return Response.json({ query, results: searchCatalog(query) });
      }
      return Response.json({ error: "Not found" }, { status: 404 });
    }

    try {
      if (url.pathname === "/_vinext/image") {
        const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
        const imageResponse = await handleImageOptimization(request, {
          fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
          transformImage: async (body, { width, format, quality }) => {
            const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
            return result.response();
          },
        }, allowedWidths);
        return withSecurityHeaders(imageResponse);
      }

      return withSecurityHeaders(await handler.fetch(request, env, ctx));
    } catch (error) {
      // Anything thrown past this point used to reach the client as Cloudflare
      // error 1101. The app router now serves every route directly (the
      // unconditional "/" bypass to the static landing page was removed once
      // app/page.tsx proved reliable); this static page is now only a
      // last-resort fallback if the app router itself throws. Log the cause
      // so `wrangler tail` still shows it.
      console.error(`Unhandled error serving ${url.pathname}:`, error);

      if (wantsHtml(request)) {
        return withSecurityHeaders(landingResponse(503));
      }

      return withSecurityHeaders(
        Response.json({ error: "Service temporarily unavailable" }, { status: 503 }),
      );
    }
  },

  async email(message: {
    from: string;
    to: string;
    headers: Headers;
    raw: ReadableStream<Uint8Array>;
  }, env: Env, ctx: ExecutionContext): Promise<void> {
    (globalThis as typeof globalThis & { __GEARSWIPE_ENV__?: Env }).__GEARSWIPE_ENV__ = env;

    // Petra product lists sent to petra-feed@ update stock automatically.
    if (message.to.trim().toLowerCase() === PETRA_FEED_ADDRESS) {
      // Anyone can mail this address: stop reading oversized mail before
      // parsing it, and drop it without a summary.
      const declared = (message as { rawSize?: number }).rawSize;
      const raw =
        typeof declared === "number" && declared > MAX_FEED_MAIL_BYTES
          ? null
          : await readBounded(new Response(message.raw), MAX_FEED_MAIL_BYTES);
      if (!raw) {
        console.log("petra email import: message over the size limit, dropped");
        return;
      }
      const result = await importPetraMail(
        env.DB as unknown as Parameters<typeof importPetraMail>[0],
        { from: message.from, to: message.to, raw },
        { allowedSenders: env.PETRA_FEED_SENDERS },
      ).catch((error) => {
        console.error("petra email import failed:", error);
        return null;
      });
      if (result) {
        console.log(
          `petra email import: ok=${result.ok} applied=${result.applied.length} held=${result.held.length}` +
            (result.reason ? ` reason=${result.reason}` : ""),
        );
        await sendImportSummary(result, createResendMailSender(), "https://gearswipe.com").catch(() => false);
      }
      return;
    }

    const route = resolveMailRoute(
      message.to.includes("goldshore") ? "Gold Shore" : "Gearswipe",
      message.to.includes("quote")
        ? "quote"
        : message.to.includes("subscribe")
          ? "subscribe"
          : message.to.includes("access") || message.to.includes("admin")
            ? "auth"
            : "contact",
    );

    const rawText = await new Response(message.raw).text();
    const subject = message.headers.get("subject") || "";
    const extractedSubject =
      rawText.match(/^Subject:\s*(.*)$/im)?.[1]?.trim() || subject;
    const extractedReplyTo =
      rawText.match(/^Reply-To:\s*(.*)$/im)?.[1]?.trim() || message.from;

    await storeMailSubmission({
      workspace: route.workspace,
      formType: route.formType,
      name: "",
      email: extractedReplyTo,
      company: "",
      subject: extractedSubject,
      message: rawText.slice(0, 8000),
    }).catch(() => null);

    if (env.EMAIL) {
      await sendAutoReply({
        to: message.from,
        from: route.from,
        subject: `Re: ${extractedSubject || "Your message"}`,
        workspace: route.workspace,
        body:
          `Thanks — we received your ${route.formType} message for ${route.workspace}.\n\n` +
          `We’ve logged it and routed it to the right inbox.\n\n` +
          `Route: ${route.alias} → ${route.to.join(", ")}`,
      }).catch(() => null);
    }

    ctx.waitUntil(Promise.resolve());
  },

  // Daily cron (wrangler.toml [triggers]): warns the support inbox two days
  // before the listed Petra items' stock check runs out, and daily after.
  async scheduled(_controller: unknown, env: Env, ctx: ExecutionContext): Promise<void> {
    (globalThis as typeof globalThis & { __GEARSWIPE_ENV__?: Env }).__GEARSWIPE_ENV__ = env;
    const db = env.DB as unknown as Parameters<typeof importPetraUrl>[0];
    // When a Petra feed link is configured, pull it first so the stock alert
    // below reports the state after today's file.
    const pull = env.PETRA_FEED_URL
      ? importPetraUrl(db, env.PETRA_FEED_URL, {})
          .then(async (result) => {
            console.log(
              `petra feed import: ok=${result.ok} applied=${result.applied.length} held=${result.held.length}` +
                (result.reason ? ` reason=${result.reason}` : ""),
            );
            await sendImportSummary(result, createResendMailSender(), "https://gearswipe.com");
          })
          .catch((error) => console.error("petra feed import failed:", error))
      : Promise.resolve();
    ctx.waitUntil(
      pull.then(() => runStockAlert(env.DB as unknown as Parameters<typeof runStockAlert>[0], createResendMailSender(), {
        siteOrigin: "https://gearswipe.com",
      })
        .then((result) => console.log(`stock alert: ${result.level}, sent=${result.sent}`))
        .catch((error) => console.error("stock alert failed:", error))),
    );
  },
};

export default worker;
