-- #1080: a root admin's contest expansion grant keeps its reason in its own column, and its
-- description says only what it was for; the web adds "given free by" the product's name when it
-- shows the line, so a product rename never leaves old lines naming the old product.

-- AlterTable
ALTER TABLE "league_payments" ADD COLUMN     "grant_reason" TEXT;

-- A grant has a reason and nothing else does. NOT VALID: grants written before #1080 carry their
-- reason in their description and none here; every new row is checked.
ALTER TABLE "league_payments" ADD CONSTRAINT league_payments_grant_reason_check CHECK (
  ("kind"::text = 'CONTEST_EXPANSION_GRANT') = ("grant_reason" IS NOT NULL)
) NOT VALID;
