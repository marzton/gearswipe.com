import type { D1Like } from "./license-pool.ts";

/**
 * Product images for listed inventory records, served from GearSwipe's own
 * R2 bucket (ASSETS_R2).
 *
 * Petra's feed links each product to an image on Petra's S3 host, which is
 * only reachable over plain http, so browsers may block it on an https page.
 * The signed Petra Etailer agreement (Dec 2, 2026, §E) licenses GearSwipe to
 * publish Petra's "Media Content" (product images and descriptions) to
 * resell the products. The first request for a listed record's image copies
 * it from Petra into R2; every later request is served from R2.
 *
 * Guard rails:
 * - only records that pass the same gates as /shop (listed, dropship
 *   confirmed, approved price at or above MAP, stock on hand) are served,
 *   so this is never an open proxy for the whole feed;
 * - the source must be on an allowlisted supplier image host;
 * - the response must be an image no larger than MAX_IMAGE_BYTES.
 */

export const INVENTORY_IMAGE_HOSTS: ReadonlySet<string> = new Set([
  "petraimages.com.s3.amazonaws.com",
]);

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export const INVENTORY_IMAGE_PATH = "/api/store/image";

const LISTED_IMAGE_SOURCE_SQL = `SELECT source_url
  FROM inventory_records
 WHERE gs_id = ?
   AND state = 'listed'
   AND dropship_eligible = 'confirmed'
   AND approved_selling_price_cents IS NOT NULL
   AND approved_selling_price_cents > 0
   AND qty_on_hand > 0
   AND (map_cents IS NULL OR approved_selling_price_cents >= map_cents)`;

export function isAllowedImageSource(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      INVENTORY_IMAGE_HOSTS.has(url.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

/** Public image path for a listed record, or undefined when it has no usable source. */
export function inventoryImagePath(gsId: string, sourceUrl: string | null): string | undefined {
  return isAllowedImageSource(sourceUrl)
    ? `${INVENTORY_IMAGE_PATH}?id=${encodeURIComponent(gsId)}`
    : undefined;
}

export function inventoryImageKey(gsId: string): string {
  return `inventory-images/${gsId}`;
}

export interface R2ObjectLike {
  body: ReadableStream | ArrayBuffer | Uint8Array | string | null;
  httpMetadata?: { contentType?: string };
}

export interface R2BucketLike {
  get(key: string): Promise<R2ObjectLike | null>;
  put(
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
}

export type ImageResult =
  | { ok: true; body: ArrayBuffer | ReadableStream | Uint8Array | string; contentType: string; cached: boolean }
  | { ok: false; status: 400 | 404 | 502 | 503; message: string };

const GS_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export async function loadInventoryImage(input: {
  db: D1Like | undefined;
  bucket: R2BucketLike | undefined;
  gsId: string;
  fetchImpl?: typeof fetch;
}): Promise<ImageResult> {
  const { db, bucket, gsId } = input;
  const fetchImpl = input.fetchImpl ?? fetch;
  if (!GS_ID_PATTERN.test(gsId)) return { ok: false, status: 400, message: "Invalid product id." };
  if (!db) return { ok: false, status: 503, message: "Image storage is unavailable." };

  const row = await db
    .prepare(LISTED_IMAGE_SOURCE_SQL)
    .bind(gsId)
    .first<{ source_url: string | null }>();
  if (!row || !isAllowedImageSource(row.source_url)) {
    return { ok: false, status: 404, message: "No image for this product." };
  }

  // Without a bucket (the isolated preview Worker has none) the image is
  // passed through from the supplier on every request, never stored.
  const key = inventoryImageKey(gsId);
  const stored = bucket ? await bucket.get(key) : null;
  if (stored?.body) {
    return {
      ok: true,
      body: stored.body,
      contentType: stored.httpMetadata?.contentType ?? "image/jpeg",
      cached: true,
    };
  }

  let response: Response;
  try {
    response = await fetchImpl(row.source_url as string, { redirect: "manual" });
  } catch {
    return { ok: false, status: 502, message: "Supplier image could not be fetched." };
  }
  const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!response.ok || !contentType.startsWith("image/")) {
    return { ok: false, status: 502, message: "Supplier image could not be fetched." };
  }
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_IMAGE_BYTES) {
    return { ok: false, status: 502, message: "Supplier image is too large." };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
    return { ok: false, status: 502, message: "Supplier image is empty or too large." };
  }

  if (bucket) await bucket.put(key, bytes, { httpMetadata: { contentType } });
  return { ok: true, body: bytes, contentType, cached: false };
}
