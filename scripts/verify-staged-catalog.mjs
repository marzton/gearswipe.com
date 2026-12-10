import { pathToFileURL } from "node:url";

const productionHosts = new Set(["gearswipe.com", "www.gearswipe.com"]);
const handlePattern = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const escapeHtml = (text) => text.replace(/[&<>"']/g, (ch) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" })[ch]);

function preview(url) {
  const origin = new URL(url);
  if (origin.protocol !== "https:" || origin.username || origin.password ||
      origin.pathname !== "/" || origin.search || origin.hash ||
      productionHosts.has(origin.hostname.toLowerCase().replace(/\.+$/, ""))) {
    throw new Error("A dedicated HTTPS preview origin is required; production is not allowed.");
  }
  return origin;
}

const normalizeOrigin = (value) => {
  const parsed = new URL(value);
  parsed.hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  return parsed.origin;
};

/**
 * Cloudflare Access service-token credentials are only ever sent to an
 * explicitly approved staging origin. The approved list comes from the
 * operator (STAGED_CATALOG_ALLOWED_ORIGINS in the CLI); if credentials are
 * present and the target is not on it, refuse before any request is made.
 * An unparseable allowlist entry approves nothing.
 */
function assertAccessCredentialsApproved(origin, headers, approvedOrigins) {
  const sendsAccessCredentials = Object.keys(headers).some((key) =>
    key.toLowerCase().startsWith("cf-access-"));
  if (!sendsAccessCredentials) return;
  const approved = new Set();
  for (const entry of approvedOrigins) {
    try {
      approved.add(normalizeOrigin(entry));
    } catch {
      // An unparseable entry approves nothing.
    }
  }
  if (!approved.has(normalizeOrigin(origin.href))) {
    throw new Error(
      "Refusing to send Cloudflare Access credentials: the target origin is not in the approved staging origins list (STAGED_CATALOG_ALLOWED_ORIGINS).",
    );
  }
}

/** Read only. Run twice around a known Medusa title edit with the same Worker version. */
export async function verifyStagedCatalog({ url, published, draft, title, oldTitle, headers = {}, approvedOrigins = [] }, fetcher = fetch) {
  const origin = preview(url);
  assertAccessCredentialsApproved(origin, headers, approvedOrigins);
  if (![published, draft].every((value) => typeof value === "string" &&
      value.length <= 160 && handlePattern.test(value)) || published === draft ||
      typeof title !== "string" || !title.trim() || title.length > 250 ||
      (oldTitle && (typeof oldTitle !== "string" || oldTitle.trim() === title.trim()))) {
    throw new Error("Use two distinct fixture handles and an expected title.");
  }
  const h = { ...headers, accept: "text/html", "cache-control": "no-cache" };
  const get = (path) => fetcher(new URL(path, origin), {
    method: "GET", headers: h, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12000),
  });
  const [shop, product, unpublished] = await Promise.all([
    get("/shop"), get("/products/" + published), get("/products/" + draft),
  ]);
  const present = (html, label) => html.includes(escapeHtml(label)) || html.includes(label);
  const htmlResponse = (response) => response.status === 200 &&
    (response.headers.get("content-type") ?? "").includes("text/html");
  if (!htmlResponse(shop) || !htmlResponse(product)) throw new Error("Preview shop or published page is not reachable as HTML.");
  if (unpublished.status !== 404) throw new Error("Draft route must return HTTP 404.");
  const [shopHtml, productHtml] = await Promise.all([shop.text(), product.text()]);
  if (!shopHtml.includes("/products/" + published) || !present(shopHtml, title) ||
      !present(productHtml, title) || shopHtml.includes("/products/" + draft)) {
    throw new Error("Published fixture is missing or stale, or the draft link is public.");
  }
  if (oldTitle && present(productHtml, oldTitle)) throw new Error("The old title is still present.");
  return { shop: shop.status, published: product.status, draft: unpublished.status, expectedTitle: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [url, published, draft, title, oldTitle] = process.argv.slice(2);
  const id = process.env.CF_ACCESS_CLIENT_ID;
  const secret = process.env.CF_ACCESS_CLIENT_SECRET;
  if (Boolean(id) !== Boolean(secret)) throw new Error("Configure both preview Access values or neither.");
  const headers = id ? { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret } : {};
  const approvedOrigins = (process.env.STAGED_CATALOG_ALLOWED_ORIGINS ?? "")
    .split(",").map((entry) => entry.trim()).filter(Boolean);
  try {
    console.log(JSON.stringify(await verifyStagedCatalog({ url, published, draft, title, oldTitle, headers, approvedOrigins })));
  } catch (error) {
    console.error("Staging verification failed:", error instanceof Error ? error.message : "Unknown error");
    process.exitCode = 1;
  }
}
