-- Sales tax collected by Stripe Tax on a dropship order, and the total the
-- buyer actually paid (price + tax). amount_cents stays the item price.
-- Both stay NULL for orders paid before tax was switched on. Additive only.
ALTER TABLE gearswipe_dropship_orders ADD COLUMN tax_cents INTEGER;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN total_cents INTEGER;
