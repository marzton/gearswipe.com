-- Dynamic /shop listing (Dec 15, 2026): the operator-set purchase URL for a
-- listed inventory record (for the Christmas Eve launch, its verified Amazon
-- listing). Nullable: a listed record without one renders on /shop as
-- "Not yet available" and cannot be bought.
ALTER TABLE inventory_records ADD COLUMN external_purchase_url TEXT;
