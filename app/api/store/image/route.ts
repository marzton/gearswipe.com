import { getRuntimeEnv } from "@/db";
import { loadInventoryImage, type R2BucketLike } from "@/lib/inventory-images";
import type { D1Like } from "@/lib/license-pool";

export const runtime = "edge";

/**
 * GET /api/store/image?id=<gs_id> — the product image for a listed inventory
 * record, copied from the supplier into GearSwipe's R2 bucket on first use
 * (see lib/inventory-images.ts).
 */
export async function GET(request: Request) {
  const gsId = new URL(request.url).searchParams.get("id") ?? "";
  const env = getRuntimeEnv();
  const result = await loadInventoryImage({
    db: env?.DB as unknown as D1Like | undefined,
    bucket: env?.ASSETS_R2 as unknown as R2BucketLike | undefined,
    gsId,
  });
  if (!result.ok) {
    return Response.json({ ok: false, message: result.message }, { status: result.status });
  }
  return new Response(result.body as BodyInit, {
    headers: {
      "content-type": result.contentType,
      "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
    },
  });
}
