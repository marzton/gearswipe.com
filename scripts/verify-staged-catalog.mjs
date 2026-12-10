import { pathToFileURL } from "node:url";

const productionHosts = new Set(["gearswipe.com", "www.gearswipe.com"]);
const handlePattern = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;

/**
 * Presence checks run on rendered content only, never on raw HTML
 * substrings: script/style blocks and site chrome (nav, footer) are
 * stripped first, then the title must appear as text inside an anchor or
 * heading element, and product links must be real anchor hrefs. A title
 * that appears only in JSON-LD, a script block, or page chrome does not
 * count as the fixture being rendered.
 */
const stripNonRendered = (html) => html
  .replace(/<!--[\s\S]*?-->/g, " ")
  .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
  .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ")
  .replace(/<nav\b[^>]*>[\s\S]*?<\/nav\s*>/gi, " ")
  .replace(/<footer\b[^>]*>[\s\S]*?<\/footer\s*>/gi, " ");

const decodeEntities = (text) => text
  .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
  .replace(/&quot;/g, '"')
  .replace(/&apos;|&#39;/g, "'")
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">")
  .replace(/&amp;/g, "&");

const renderedTextOf = (innerHtml) => decodeEntities(innerHtml.replace(/<[^>]*>/g, " "))
  .replace(/\s+/g, " ").trim();

const normalizeLabel = (label) => label.replace(/\s+/g, " ").trim();

/** Text content of every anchor and heading element, in document order. */
const renderedTexts = (html) => {
  const texts = [];
  const elementPattern = /<(a|h[1-6])\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
  let match;
  while ((match = elementPattern.exec(html)) !== null) {
    texts.push(renderedTextOf(match[2]));
  }
  return texts;
};

/** Pathnames of every anchor href, resolved against the page origin. */
const anchorPaths = (html, origin) => {
  const paths = [];
  const hrefPattern = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let match;
  while ((match = hrefPattern.exec(html)) !== null) {
    const href = decodeEntities(match[1] ?? match[2] ?? match[3] ?? "");
    try {
      paths.push(new URL(href, origin).pathname);
    } catch {
      // An unresolvable href is not a rendered product link.
    }
  }
  return paths;
};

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
 * Credential headers are only ever sent to an explicitly approved staging
 * origin. A header counts as credential-bearing when its name (lowercased)
 * starts with "cf-access-" or contains "authorization", "cookie",
 * "api-key"/"apikey", "token", "secret", "password", or "credential". The
 * approved list comes from the operator (STAGED_CATALOG_ALLOWED_ORIGINS in
 * the CLI); if any credential header is present and the target is not on
 * the list, refuse before any request is made. An unparseable allowlist
 * entry approves nothing. Only the caller-supplied headers are inspected —
 * the headers the verifier adds itself (accept, cache-control) are not
 * credentials and never trip this guard.
 */
const credentialHeaderPattern =
  /authorization|cookie|api-key|apikey|token|secret|password|credential/;

const isCredentialHeader = (name) => {
  const lower = name.toLowerCase();
  return lower.startsWith("cf-access-") || credentialHeaderPattern.test(lower);
};

function assertCredentialsApproved(origin, headers, approvedOrigins) {
  const sendsCredentials = Object.keys(headers).some(isCredentialHeader);
  if (!sendsCredentials) return;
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
      "Refusing to send credential headers: the target origin is not in the approved staging origins list (STAGED_CATALOG_ALLOWED_ORIGINS).",
    );
  }
}

/** Read only. Run twice around a known Medusa title edit with the same Worker version. */
export async function verifyStagedCatalog({ url, published, draft, title, oldTitle, headers = {}, approvedOrigins = [] }, fetcher = fetch) {
  const origin = preview(url);
  assertCredentialsApproved(origin, headers, approvedOrigins);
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
  const htmlResponse = (response) => response.status === 200 &&
    (response.headers.get("content-type") ?? "").includes("text/html");
  if (!htmlResponse(shop) || !htmlResponse(product)) throw new Error("Preview shop or published page is not reachable as HTML.");
  if (unpublished.status !== 404) throw new Error("Draft route must return HTTP 404.");
  const [rawShopHtml, rawProductHtml] = await Promise.all([shop.text(), product.text()]);
  const shopHtml = stripNonRendered(rawShopHtml);
  const productHtml = stripNonRendered(rawProductHtml);
  const shopLinks = anchorPaths(shopHtml, origin);
  const shopTexts = renderedTexts(shopHtml);
  const productTexts = renderedTexts(productHtml);
  const titleRenderedIn = (texts) => texts.some((text) => text.includes(normalizeLabel(title)));
  if (!shopLinks.includes("/products/" + published) || !titleRenderedIn(shopTexts) ||
      !titleRenderedIn(productTexts) || shopLinks.includes("/products/" + draft)) {
    throw new Error("Published fixture is missing or stale, or the draft link is public.");
  }
  if (oldTitle && productTexts.some((text) => text.includes(normalizeLabel(oldTitle)))) {
    throw new Error("The old title is still present.");
  }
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
