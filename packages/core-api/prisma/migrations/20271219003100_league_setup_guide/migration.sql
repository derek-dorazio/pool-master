-- #2705 part B: the new commissioner's setup guide. Two league-wide timestamps, each written once:
-- when a commissioner confirmed the settings step, and when a commissioner dismissed the guide.
-- The guide's other steps are worked out from existing rows.
ALTER TABLE "leagues" ADD COLUMN "setup_guide_reviewed_at" TIMESTAMPTZ;
ALTER TABLE "leagues" ADD COLUMN "setup_guide_dismissed_at" TIMESTAMPTZ;

-- A league that already has a contest is past its first run: the guide is for new leagues, so it
-- would only nag such a league to confirm its settings. Leagues with no contest yet keep it.
UPDATE "leagues" SET "setup_guide_dismissed_at" = CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM "contests" WHERE "contests"."league_id" = "leagues"."id");
