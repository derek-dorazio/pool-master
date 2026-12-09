-- #2828: every sport league offering a contest that picks players rates its players (the schema's
-- rule on sport_leagues.platform_rating_profile_id: null only where the league offers no such
-- contest). Only the NFL had a rating profile, so the others' players were never rated, and the
-- player tier set of any slot after an event's first, built only after a rating run, never was:
-- their later Clutch Cards could not open. Each such league takes the one seeded profile, STANDARD.
UPDATE "sport_leagues" AS l
SET "platform_rating_profile_id" = p."id", "updated_at" = now()
FROM "platform_rating_profiles" AS p
WHERE p."code" = 'STANDARD'
  AND l."platform_rating_profile_id" IS NULL
  AND EXISTS (
    SELECT 1 FROM "contest_config_templates" AS t
    WHERE t."sport_league_id" = l."id" AND t."active" AND t."contest_type" = 'CLUTCH_CARD'
  );
