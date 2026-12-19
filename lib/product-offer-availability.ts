import {
  countDropshipUnitsLeft,
  hasFreshDropshipStockCheck,
  findDropshipProduct,
} from "./dropship-checkout.ts";
import { countAvailableKeysForCheckout, reservationCutoff, type D1Like } from "./license-pool.ts";
import { isStripeCheckoutProductId, type StoreProduct } from "./store-catalog.ts";
import {
  CHECKOUT_RESERVATION_TTL_MINUTES,
  getStripeEnv,
  isLiveSecretKey,
  isStripeCheckoutConfigured,
  isStripeLiveModeEnabled,
  type StripeEnv,
} from "./stripe-checkout.ts";

export type OfferAvailability = "InStock" | "OutOfStock";

/**
 * Whether a product page may tell Google the item can be bought right now,
 * using the same rules checkout enforces, so the page's Product markup never
 * says InStock for a purchase checkout would refuse:
 *
 * - license-key products (Stripe checkout): InStock only while an unreserved
 *   key remains, the same count as /api/store/availability and
 *   createCheckoutSessionForProduct;
 * - dropship products: InStock only while the record still passes the
 *   dropship gates, its supplier stock check is within
 *   DROPSHIP_STOCK_MAX_AGE_DAYS (else checkout fails with
 *   stock_check_stale), and units remain after the orders holding stock in
 *   checkout's Stripe mode (else reserveDropshipOrder returns nothing).
 *
 * Returns null when availability can't be verified (no database, a failed
 * lookup, Stripe checkout not configured the way createStripeClient
 * requires, or a product whose purchase is not a checkout here, such as the
 * email-form "buy" items); the page then emits no Offer at all.
 */
export type OfferAvailabilityOptions = {
  now?: number;
  /** Defaults to the runtime Stripe configuration (getStripeEnv). */
  stripeEnv?: StripeEnv;
  /** Defaults to STRIPE_LIVE_MODE (isStripeLiveModeEnabled). */
  liveModeEnabled?: boolean;
};

export async function resolveOfferAvailability(
  db: D1Like | undefined,
  product: Pick<StoreProduct, "id" | "actionType">,
  options: OfferAvailabilityOptions = {},
): Promise<OfferAvailability | null> {
  if (!db) return null;
  const now = options.now ?? Date.now();
  const stripeEnv = options.stripeEnv ?? getStripeEnv();
  const liveModeEnabled = options.liveModeEnabled ?? isStripeLiveModeEnabled();
  if (!isStripeCheckoutConfigured(stripeEnv, liveModeEnabled)) return null;
  try {
    if (product.actionType === "dropship") {
      if (!stripeEnv.STRIPE_WEBHOOK_SECRET?.trim()) return null;
      const record = await findDropshipProduct(db, product.id);
      // No row passing the dropship gates (a separate read from the page's
      // catalog lookup): availability can't be verified, so no Offer.
      if (!record) return null;
      if (!hasFreshDropshipStockCheck(record.availability_checked_at, now)) {
        return "OutOfStock";
      }
      // Same mode rule as app/api/store/dropship-checkout: a live key sells
      // live stock, anything else counts test orders.
      const live = isLiveSecretKey(stripeEnv.STRIPE_SECRET_KEY);
      const left = await countDropshipUnitsLeft(db, record, { now, livemode: live });
      return left > 0 ? "InStock" : "OutOfStock";
    }
    if (product.actionType === "buy" && isStripeCheckoutProductId(product.id)) {
      const count = await countAvailableKeysForCheckout(
        db,
        product.id,
        reservationCutoff(CHECKOUT_RESERVATION_TTL_MINUTES, new Date(now)),
      );
      return count > 0 ? "InStock" : "OutOfStock";
    }
    return null;
  } catch (error) {
    console.error("Offer availability lookup failed; omitting the Offer.", error);
    return null;
  }
}
