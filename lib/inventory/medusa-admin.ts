/**
 * Medusa Admin API client for pushing an approved inventory record as a
 * draft product (docs/INVENTORY-MANAGER-PLAN.md §7, Phase 2's other half).
 *
 * This is the one piece of the push gate that isn't already enforced in
 * lib/inventory/lifecycle.ts: evaluatePushEligibility and markPushedDraft
 * exist and are unconditional about calling into Medusa itself. This module
 * is that call, kept separate so the gate and the data-layer bookkeeping
 * stay testable without a live Medusa instance.
 *
 * Auth: Medusa secret API keys (created for an admin user, Admin API ->
 * Settings -> API Key Management -> Secret keys) are sent as HTTP Basic,
 * NOT Bearer — `Authorization: Basic {secret_api_key}`, the raw key value,
 * no base64 user:pass encoding. Sending it as a Bearer token returns 401.
 *
 * Config comes from the Worker's own env (CLOUDFLARE_ACCESS_AUDIENCE-style
 * access, same pattern as lib/medusa-catalog.ts's medusaPilotConfig): never
 * hardcoded, never logged, never returned to the browser.
 */

type Env = Record<string, unknown>;

export interface MedusaAdminConfig {
  origin: string;
  secretKey: string;
}

const plain = (value: unknown, limit: number): string =>
  typeof value === "string" ? value.trim().slice(0, limit) : "";

const object = (value: unknown): Env =>
  typeof value === "object" && value !== null ? (value as Env) : {};

/**
 * Reads MEDUSA_STORE_ORIGIN (the same backend lib/medusa-catalog.ts talks
 * to) and MEDUSA_ADMIN_SECRET_KEY. Returns null when either is absent, so
 * callers fail closed into a clear "not configured" error rather than an
 * exception stack.
 *
 * Operator setup (not this module's job to perform): create a secret API
 * key in the Medusa admin dashboard, then
 *   wrangler secret put MEDUSA_ADMIN_SECRET_KEY --config wrangler.toml
 * The value is never typed in chat or held by an agent.
 */
export function getMedusaAdminConfig(): MedusaAdminConfig | null {
  const worker = (globalThis as typeof globalThis & { __GEARSWIPE_ENV__?: Env }).__GEARSWIPE_ENV__;
  const get = (name: string) => plain(worker?.[name] ?? process.env[name], 2048);

  const originRaw = get("MEDUSA_STORE_ORIGIN");
  const secretKey = get("MEDUSA_ADMIN_SECRET_KEY");
  if (!originRaw || !secretKey) return null;

  let origin: string;
  try {
    const url = new URL(originRaw);
    if (
      url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
    ) {
      return null;
    }
    origin = url.origin;
  } catch {
    return null;
  }
  return { origin, secretKey };
}

export interface MedusaDraftInput {
  /** docs/INVENTORY-MANAGER-PLAN.md gs_id — stored on the Medusa product's external_id for traceability back to the source record. */
  gsId: string;
  title: string;
  description: string | null;
  /** The record's approved_selling_price_cents — the only price this ever sends. */
  approvedSellingPriceCents: number;
  /** Existing medusa_product_id, if this is a re-push (update, never a duplicate create). */
  existingMedusaProductId: string | null;
}

export interface MedusaDraftResult {
  medusaProductId: string;
}

interface MedusaErrorBody {
  message?: string;
  type?: string;
}

function basicAuthHeader(secretKey: string): string {
  return `Basic ${secretKey}`;
}

function productHandleFor(gsId: string): string {
  // Medusa handles are slug-shaped; gs_id is already URL-safe (plan §3) but
  // lowercase it and strip anything a handle can't hold, defensively.
  return gsId.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120) || gsId;
}

async function parseMedusaError(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as MedusaErrorBody | null;
  return body?.message ? `${response.status}: ${body.message}` : `${response.status} ${response.statusText}`;
}

/**
 * Creates the draft on first push, updates the same product on every later
 * push — never a second product for one gs_id. The caller (the API route)
 * is responsible for calling this only after evaluatePushEligibility
 * passes and for feeding the returned id into markPushedDraft, which is
 * the only writer of medusa_product_id on the inventory record.
 */
export async function pushMedusaDraft(
  config: MedusaAdminConfig,
  input: MedusaDraftInput,
  request: typeof fetch = fetch,
): Promise<MedusaDraftResult> {
  const priceAmount = input.approvedSellingPriceCents / 100;
  const headers = {
    "content-type": "application/json",
    authorization: basicAuthHeader(config.secretKey),
  };

  if (input.existingMedusaProductId) {
    const response = await request(new URL(`/admin/products/${input.existingMedusaProductId}`, config.origin), {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
      body: JSON.stringify({
        title: input.title,
        description: input.description,
        external_id: input.gsId,
      }),
    });
    if (!response.ok) {
      throw new Error(`Medusa product update failed for ${input.gsId}: ${await parseMedusaError(response)}`);
    }
    return { medusaProductId: input.existingMedusaProductId };
  }

  const response = await request(new URL("/admin/products", config.origin), {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
    body: JSON.stringify({
      title: input.title,
      description: input.description,
      handle: productHandleFor(input.gsId),
      status: "draft",
      external_id: input.gsId,
      options: [{ title: "Default", values: ["Default Option"] }],
      variants: [
        {
          title: "Default",
          options: { Default: "Default Option" },
          prices: [{ amount: priceAmount, currency_code: "usd" }],
        },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(`Medusa draft creation failed for ${input.gsId}: ${await parseMedusaError(response)}`);
  }
  const payload = object(await response.json());
  const product = object(payload.product);
  const id = plain(product.id, 64);
  if (!id) {
    throw new Error(`Medusa draft creation for ${input.gsId} returned no product id.`);
  }
  return { medusaProductId: id };
}
