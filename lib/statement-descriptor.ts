/**
 * Card statement suffix for every GearSwipe checkout.
 *
 * Gold Shore and GearSwipe share one Stripe account. The account's
 * shortened descriptor (prefix), set in the Stripe Dashboard, is the shared
 * "GOLDSHORE". Stripe adds "* " and this suffix to GearSwipe card charges,
 * so buyers see:
 *
 *   GOLDSHORE* GEARSWIPE   (20 of the 22 characters card networks receive)
 *
 * Stripe always inserts the "*" and space, so "GOLDSHORE X GEARSWIPE" can't
 * be produced exactly. "X GEARSWIPE" would give "GOLDSHORE* X GEARSWIPE",
 * exactly 22 characters, but Stripe only promises 10 characters of suffix
 * space, so the last letter could be cut. A suffix of 10 or fewer always fits.
 *
 * Rules (docs.stripe.com/get-started/account/statement-descriptors): Latin
 * characters, at least one letter, none of < > \ ' " *. Check a live
 * charge's calculated_statement_descriptor to see the final line.
 */
export const GEARSWIPE_STATEMENT_DESCRIPTOR_SUFFIX = "GEARSWIPE";
