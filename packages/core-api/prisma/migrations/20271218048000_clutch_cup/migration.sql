-- The Clutch Cup (26.3, #2030). Every single-round Clutch Card template counts in cups, as 20f's
-- rule has every ONE_SLOT ranked setup count; a card over a whole playoff or its final four does not.
-- A sport league gets a Clutch Cup where its counted cards can give two or more counted contests a
-- year, so a league with only a final card (one a year) gets none. Both are rules on the data, never
-- a league list: a league that gains or loses cards changes its cup by the same rule.

UPDATE "contest_config_templates" SET "counts_in_cups" = true, "updated_at" = now()
WHERE "contest_type" = 'CLUTCH_CARD' AND "coverage_mode" = 'ONE_SLOT';

INSERT INTO "sport_league_cup_definitions" ("sport_league_id", "key", "coverage", "name_kind", "description")
SELECT l."id", 'CLUTCH', 'ALL_SLOTS', 'CLUTCH',
    'The year''s race of single-round Clutch Cards in this sport league: every Clutch Card on one round of the playoffs (a conference final, the finals) adds its squads'' points. A card over the whole playoff does not count.'
FROM "sport_leagues" l
WHERE (
    SELECT count(*) FROM "contest_config_templates" t
    WHERE t."sport_league_id" = l."id" AND t."contest_type" = 'CLUTCH_CARD' AND t."counts_in_cups"
) >= 2;

INSERT INTO "sport_league_cup_definition_contest_types" ("cup_definition_id", "contest_type")
SELECT d."id", 'CLUTCH_CARD'
FROM "sport_league_cup_definitions" d
WHERE d."key" = 'CLUTCH';
