-- #3122: an entry's place in the last live standings email moves off the entry onto its own row,
-- so recording it no longer touches the entry (whose update time its receipts read), and is
-- written with Prisma rather than a raw per-row UPDATE.

-- CreateTable
CREATE TABLE "contest_entry_standings_email_positions" (
    "contest_entry_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "contest_entry_standings_email_positions_pkey" PRIMARY KEY ("contest_entry_id")
);

-- AddForeignKey
ALTER TABLE "contest_entry_standings_email_positions" ADD CONSTRAINT "contest_entry_standings_email_positions_contest_entry_id_fkey" FOREIGN KEY ("contest_entry_id") REFERENCES "contest_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The places already recorded come across.
INSERT INTO "contest_entry_standings_email_positions" ("contest_entry_id", "position")
SELECT "id", "last_standings_email_position" FROM "contest_entries" WHERE "last_standings_email_position" IS NOT NULL;

-- AlterTable
ALTER TABLE "contest_entries" DROP COLUMN "last_standings_email_position";
