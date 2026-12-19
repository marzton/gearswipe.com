import type { D1Like } from "./license-pool.ts";

/** Private staging only; do not import into storefront or checkout code. */
export type DigitalOfferDraft = {
  gs_id: string;
  checkout_product_id: string;
  title: string;
  category: string;
  description: string;
  proposed_price_cents: number | null;
  staged_by: string;
};

export type StageDigitalOfferInput = {
  gsId: string;
  checkoutProductId: string;
  title: string;
  category: string;
  description: string;
  proposedPriceCents?: number | null;
  /** Derived from trusted, authorized operator identity by the future caller. */
  operatorId: string;
};

type StageDigitalOfferResult =
  | { ok: true; offer: DigitalOfferDraft }
  | { ok: false; code: "invalid_input" | "duplicate" };

const IDENTIFIER = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const MAX_PRICE_CENTS = 99_999_999;

function boundedText(value: unknown, maximum: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maximum ? trimmed : null;
}

const DRAFT_COLUMNS = "gs_id, checkout_product_id, title, category, description, proposed_price_cents, staged_by";

/** Read through trusted operator code only. No HTTP/UI caller is registered yet. */
export async function getDigitalOfferDraft(db: D1Like, gsId: string): Promise<DigitalOfferDraft | null> {
  if (typeof gsId !== "string" || !IDENTIFIER.test(gsId)) return null;
  return db.prepare(
    `SELECT ${DRAFT_COLUMNS} FROM gearswipe_digital_offer_drafts WHERE gs_id = ?`,
  ).bind(gsId).first<DigitalOfferDraft>();
}

/** Stage immutable draft evidence; no approvals, updates, listing or fulfillment. */
export async function stageDigitalOffer(db: D1Like, input: StageDigitalOfferInput): Promise<StageDigitalOfferResult> {
  const { gsId, checkoutProductId } = input;
  const title = boundedText(input.title, 200);
  const category = boundedText(input.category, 100);
  const description = boundedText(input.description, 2000);
  const operatorId = boundedText(input.operatorId, 200);
  const price = input.proposedPriceCents ?? null;
  if (
    typeof gsId !== "string" || !IDENTIFIER.test(gsId) ||
    typeof checkoutProductId !== "string" || !IDENTIFIER.test(checkoutProductId) ||
    !title || !category || !description || !operatorId ||
    (price !== null && (!Number.isSafeInteger(price) || price < 1 || price > MAX_PRICE_CENTS))
  ) {
    return { ok: false, code: "invalid_input" };
  }

  const offer = await db.prepare(
    `INSERT INTO gearswipe_digital_offer_drafts
       (gs_id, checkout_product_id, title, category, description, proposed_price_cents, staged_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING
     RETURNING ${DRAFT_COLUMNS}`,
  ).bind(gsId, checkoutProductId, title, category, description, price, operatorId).first<DigitalOfferDraft>();
  return offer ? { ok: true, offer } : { ok: false, code: "duplicate" };
}
