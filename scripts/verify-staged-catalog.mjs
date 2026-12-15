import { pathToFileURL } from "node:url";

const productionHosts = new Set(["gearswipe.com", "www.gearswipe.com"]);
const handlePattern = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;

/**
 * Presence checks run on rendered content only, never on raw HTML
 * substrings, and comparisons are exact: script/style blocks and site
 * chrome (nav, footer) are stripped first, then the shop anchor linking to
 * the published product must resolve to the preview's own origin with the
 * exact product path (an off-origin href with the right path does not
 * count) and carry text exactly equal to the expected
 * title, and a heading on the product page must equal it exactly
 * (whitespace-normalized). A title that appears only in JSON-LD, a script
 * block, or page chrome does not count as the fixture being rendered, and
 * neither does a longer heading or link text that merely contains the
 * title — so a legitimate rename ("Sample" -> "Sample Pro") verifies
 * cleanly instead of the old title substring-matching inside the new one.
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

/** Rendered heading texts and anchors ({ attrs, text }), in document order. */
const renderedElements = (html) => {
  const headings = [];
  const anchors = [];
  const elementPattern = /<(a|h[1-6])\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
  let match;
  while ((match = elementPattern.exec(html)) !== null) {
    const text = renderedTextOf(match[3]);
    if (match[1].toLowerCase() === "a") anchors.push({ attrs: match[2], text });
    else headings.push(text);
  }
  return { headings, anchors };
};

/** An anchor's href resolved against the page URL, or null. */
const anchorUrl = (attrs, base) => {
  const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
  if (!hrefMatch) return null;
  const href = decodeEntities(hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? "");
  try {
    return new URL(href, base);
  } catch {
    // An unresolvable href is not a rendered product link.
    return null;
  }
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
 * Caller-supplied headers are default-deny: a name blocklist cannot
 * guarantee coverage for custom credential headers, so the verifier accepts
 * ONLY the explicitly supported names — the Cloudflare Access pair. Any
 * other caller-supplied header name refuses before any request, naming the
 * unsupported header, regardless of the target origin. The supported pair
 * is additionally only ever sent to an explicitly approved staging origin:
 * the approved list comes from the operator (STAGED_CATALOG_ALLOWED_ORIGINS
 * in the CLI); if the pair is present and the target is not on the list,
 * refuse before any request is made. An unparseable allowlist entry
 * approves nothing. Only the caller-supplied headers are inspected — the
 * headers the verifier adds itself (accept, cache-control) are unaffected.
 */
const supportedCallerHeaders = new Set(["cf-access-client-id", "cf-access-client-secret"]);

function assertHeadersApproved(origin, headers, approvedOrigins) {
  const names = Object.keys(headers);
  for (const name of names) {
    if (!supportedCallerHeaders.has(name.toLowerCase())) {
      throw new Error(
        `Refusing to send the unsupported caller header "${name}": only the Cloudflare Access pair (CF-Access-Client-Id, CF-Access-Client-Secret) may be supplied.`,
      );
    }
  }
  if (names.length === 0) return;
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
  assertHeadersApproved(origin, headers, approvedOrigins);
  if (![published, draft].every((value) => typeof value === "string" &&
      value.length <= 160 && handlePattern.test(value)) || published === draft ||
      typeof title !== "string" || !title.trim() || title.length > 250 ||
      (oldTitle && (typeof oldTitle !== "string" || normalizeLabel(oldTitle) === normalizeLabel(title)))) {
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
  const shopAnchors = renderedElements(shopHtml).anchors
    .map((anchor) => ({ url: anchorUrl(anchor.attrs, origin), text: anchor.text }));
  const productHeadings = renderedElements(productHtml).headings;
  const expectedTitle = normalizeLabel(title);
  // A product link must land on this preview: same origin, exact path.
  // An off-origin href — absolute or protocol-relative — with the right
  // path is a link to some other site, not to this preview's product.
  const isProductLink = (anchor, handle) => anchor.url !== null &&
    anchor.url.origin === origin.origin && anchor.url.pathname === "/products/" + handle;
  const publishedLink = shopAnchors.find((anchor) => isProductLink(anchor, published));
  const titleOnShopLink = publishedLink !== undefined && publishedLink.text === expectedTitle;
  const titleOnProduct = productHeadings.some((text) => text === expectedTitle);
  const draftIsPublic = shopAnchors.some((anchor) => isProductLink(anchor, draft));
  if (!titleOnShopLink || !titleOnProduct || draftIsPublic) {
    throw new Error("Published fixture is missing or stale, or the draft link is public.");
  }
  if (oldTitle) {
    const expectedOldTitle = normalizeLabel(oldTitle);
    const oldTitlePresent = productHeadings.some((text) => text === expectedOldTitle) ||
      (publishedLink !== undefined && publishedLink.text === expectedOldTitle);
    if (oldTitlePresent) throw new Error("The old title is still present.");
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
