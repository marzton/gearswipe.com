export type CatalogProduct = {
  handle: string;
  title: string;
  description: string | null;
  variants: string[];
  /** Product thumbnail URL (http/https only), when the backend provides one. */
  thumbnail: string | null;
};

type Env = Record<string, unknown>;
type Config = { origin: string; key: string };
type ProductResult = { products: CatalogProduct[]; more: boolean };
const handlePattern = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const isHandle = (value: string) => value.length <= 160 && handlePattern.test(value);
const plain = (value: unknown, limit: number) =>
  typeof value === "string" ? value.trim().slice(0, limit) : "";
const object = (value: unknown): Env =>
  typeof value === "object" && value !== null ? value as Env : {};

export function medusaPilotConfig(requestHost: string): Config | null {
  const worker = (globalThis as typeof globalThis & { __GEARSWIPE_ENV__?: Env }).__GEARSWIPE_ENV__;
  const get = (name: string) => plain(worker?.[name] ?? process.env[name], 2048);
  if (get("GEARSWIPE_CATALOG_PROVIDER") !== "medusa-preview") return null;
  const previewHost = get("GEARSWIPE_CATALOG_PREVIEW_HOST").toLowerCase();
  const host = requestHost.trim().toLowerCase();
  if (!previewHost || previewHost !== host || ["gearswipe.com", "www.gearswipe.com"].includes(host.replace(/:\d+$/, ""))) {
    return null;
  }
  const backend = new URL(get("MEDUSA_STORE_ORIGIN"));
  if (backend.username || backend.password || backend.pathname !== "/" || backend.search || backend.hash ||
      (backend.protocol !== "https:" && !(backend.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(backend.hostname)))) {
    throw new Error("Invalid Medusa Store API origin");
  }
  const key = get("MEDUSA_STORE_PUBLISHABLE_KEY");
  if (!key.startsWith("pk_")) throw new Error("Medusa Store API publishable key required");
  return { origin: backend.origin, key };
}

export async function fetchMedusaProducts(
  config: Config,
  options: { handle?: string; page?: number } = {},
  request: typeof fetch = fetch,
): Promise<ProductResult> {
  if (options.handle !== undefined && !isHandle(options.handle)) return { products: [], more: false };
  const limit = options.handle ? 1 : 24;
  const requestedPage = options.page ?? 1;
  const page = Number.isInteger(requestedPage) ? Math.min(10000, Math.max(1, requestedPage)) : 1;
  const offset = options.handle ? 0 : (page - 1) * limit;
  const url = new URL("/store/products", config.origin);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("offset", String(offset));
  url.searchParams.set("fields", "title,handle,description,thumbnail,variants.title");
  if (options.handle) url.searchParams.set("handle", options.handle);
  const response = await request(url, {
    method: "GET",
    headers: { accept: "application/json", "x-publishable-api-key": config.key },
    signal: AbortSignal.timeout(5000),
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Medusa catalog unavailable");
  const payload = object(await response.json());
  if (!Array.isArray(payload.products) || !Number.isSafeInteger(payload.count) || Number(payload.count) < 0) {
    throw new Error("Unexpected Medusa catalog response");
  }
  const products: CatalogProduct[] = [];
  const seen = new Set<string>();
  for (const raw of payload.products.slice(0, limit)) {
    const item = object(raw);
    const handle = plain(item.handle, 161);
    const title = plain(item.title, 250);
    if (!isHandle(handle) || !title || seen.has(handle) ||
        (options.handle && options.handle !== handle)) continue;
    seen.add(handle);
    const thumbnail = plain(item.thumbnail, 2048);
    products.push({
      handle, title, description: plain(item.description, 4000) || null,
      thumbnail: /^https?:\/\//i.test(thumbnail) ? thumbnail : null,
      variants: Array.isArray(item.variants)
        ? item.variants.slice(0, 100).map((variant) => plain(object(variant).title, 100)).filter(Boolean)
        : [],
    });
  }
  return { products, more: !options.handle && offset + limit < Number(payload.count) && page < 10000 };
}
