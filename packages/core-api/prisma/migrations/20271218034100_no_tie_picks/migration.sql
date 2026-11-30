-- No tie picks (#2016): a game pick always names a side and its team. Stored tie picks are QA test
-- data only, and are deleted.
DELETE FROM "contest_entry_match_predictions" WHERE "predicted_result" = 'TIE';

ALTER TABLE "contest_entry_match_predictions" DROP CONSTRAINT "contest_entry_match_predictions_team_with_team_result", DROP CONSTRAINT "contest_entry_match_predictions_side_with_team_result";

ALTER TABLE "contest_entry_match_predictions" ALTER COLUMN "sport_event_participant_id" SET NOT NULL, ALTER COLUMN "sport_event_round_match_side_id" SET NOT NULL, DROP COLUMN "predicted_result";

DROP TYPE "PrismaPredictedResult";
