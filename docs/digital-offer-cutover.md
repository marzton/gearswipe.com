# Digital offer staging and cutover

This first change declares empty, private storage for proposed first-party
digital offers. It has no public lookup, operator endpoint, approval, published
price, seed or key transfer. Any future operator caller must authenticate and
authorize the operator explicitly and derive the actor from that session,
not from request JSON. The existing supplier import/publishing workflow remains
separate and unchanged.

## Gates for a separate cutover

1. Stage only operator-selected offers. Explicitly approve each price, listing
   and availability rule before using it. Existing hardcoded amounts are not
   approval evidence; do not copy hardcoded, unlisted or private launch
   preview entries into an active table.
2. Preserve the established checkout product IDs through the canonical
   GearSwipe ID mapping. Existing key pools and stored orders use those IDs.
   New order rows should snapshot product name, amount and currency so a
   rename, delisting or price change never rewrites receipt history.
3. Switch catalog, product detail, search, sitemap, cart hydration, availability,
   key admin and Stripe pricing together to one approved record, with no
   bundled-static fallback in the switched mode. Checkout must use server-side
   approved cents and reject missing, unapproved or incompatible offers.
4. On isolated preview, confirm a draft is absent from public/search/cart and
   direct checkout, an approved price edit changes the label and Stripe
   payload together, retiring an offer blocks new checkout without breaking
   already paid fulfillment, and the original receipt total survives edits.
   Use only synthetic fixtures or a non-redeemable test key.
5. Stage approval and production cutover as separate operator decisions.
