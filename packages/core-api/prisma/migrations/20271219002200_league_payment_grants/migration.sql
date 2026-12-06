-- #1080: a root admin's contest expansion grant keeps its reason in its own row, hung from its
-- payment line's (id, kind), so only a grant line can have one. The line's description no longer
-- names the product; the web adds "given free by" the product's current name when it shows it.
-- Grants written before this (QA only) have no row here and keep the reason in their description.

-- CreateTable
CREATE TABLE "league_payment_grants" (
    "league_payment_id" UUID NOT NULL,
    "kind" "PrismaLeaguePaymentKind" NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "league_payment_grants_pkey" PRIMARY KEY ("league_payment_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "league_payment_grants_league_payment_id_kind_key" ON "league_payment_grants"("league_payment_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "league_payments_id_kind_key" ON "league_payments"("id", "kind");

-- AddForeignKey
ALTER TABLE "league_payment_grants" ADD CONSTRAINT "league_payment_grants_league_payment_fkey" FOREIGN KEY ("league_payment_id", "kind") REFERENCES "league_payments"("id", "kind") ON DELETE CASCADE ON UPDATE CASCADE;


-- The row only ever belongs to a grant.
ALTER TABLE "league_payment_grants" ADD CONSTRAINT league_payment_grants_kind_check CHECK ("kind"::text = 'CONTEST_EXPANSION_GRANT');
