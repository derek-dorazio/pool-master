-- League model 10h.2g.1 (#2353): a semifinal's loser goes to the third-place match, as the
-- competition's slot definitions say (semifinal n's loser fills side n). Written by the bracket
-- load; empty for every existing match, so no backfill.

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'THIRD_PLACE_SOURCE_MISMATCH';

-- AlterTable
ALTER TABLE "sport_event_round_matches" ADD COLUMN     "loser_advances_to_match_id" UUID,
ADD COLUMN     "loser_advances_to_side_number" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "sport_event_round_matches_loser_advances_to_match_id_loser__key" ON "sport_event_round_matches"("loser_advances_to_match_id", "loser_advances_to_side_number");

-- AddForeignKey: the composite key keeps the third-place match in the semifinal's own event.
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT "sport_event_round_matches_loser_advances_to_fkey" FOREIGN KEY ("sport_event_id", "loser_advances_to_match_id") REFERENCES "sport_event_round_matches"("sport_event_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Both or neither, side 1 or 2, and never the match itself, as the winner's link.
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT "sport_event_round_matches_loser_advances_to_side_number_check" CHECK (("loser_advances_to_match_id" IS NULL) = ("loser_advances_to_side_number" IS NULL) AND ("loser_advances_to_side_number" IS NULL OR "loser_advances_to_side_number" IN (1, 2)));
ALTER TABLE "sport_event_round_matches" ADD CONSTRAINT "sport_event_round_matches_loser_advances_elsewhere" CHECK ((("loser_advances_to_match_id" IS NULL) OR ("loser_advances_to_match_id" <> "id")));
