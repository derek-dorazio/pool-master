-- The Clutch Cup (26.3, #2030). Every single-round Clutch Card template counts in cups, as 20f's
-- rule has every ONE_SLOT ranked setup count; a card over the whole playoff does not.
-- A sport league gets a Clutch Cup where its counted cards can give two or more counted contests a
-- year: a semifinals (or conference finals) card and a final card. Both are rules on the data, never
-- a league list: a league that gains or loses cards changes its cup by the same rule.

-- The owner's choice for single-game knockouts (2026-12-04): a semifinals card next to the final
-- card, as the series leagues have a conference finals card next to the finals, and no final-four
-- card over both rounds. So the NFL's final-four card (26.2c) gives way to a card on the conference
-- championships alone. It was never deployed, so no contest or event page names it.
CREATE TEMPORARY TABLE "nfl_final_four_card" ON COMMIT DROP AS
SELECT t."id", t."scoring_configuration_id"
FROM "contest_config_templates" t
JOIN "sport_leagues" sl ON sl."id" = t."sport_league_id" AND sl."url_segment" = 'nfl'
JOIN "sports" s ON s."id" = sl."sport_id" AND s."url_segment" = 'football'
WHERE t."template_key" = 'nfl-clutch-card-final-four';

DELETE FROM "contest_config_templates" WHERE "id" IN (SELECT "id" FROM "nfl_final_four_card");
DELETE FROM "contest_scoring_configurations" WHERE "id" IN (SELECT "scoring_configuration_id" FROM "nfl_final_four_card");

CREATE TEMPORARY TABLE "nfl_conference_championships_card" ON COMMIT DROP AS
SELECT gen_random_uuid() AS "template_id", gen_random_uuid() AS "configuration_id", sl."id" AS "sport_league_id"
FROM "sport_leagues" sl
JOIN "sports" s ON s."id" = sl."sport_id" AND s."url_segment" = 'football'
WHERE sl."url_segment" = 'nfl';

INSERT INTO "contest_scoring_configurations" ("id", "updated_at", "scoring_definition")
SELECT "configuration_id", now(), 'COMPOSITE_TOTAL' FROM "nfl_conference_championships_card";

INSERT INTO "contest_config_templates" ("id", "sport_league_id", "contest_type", "template_key", "name", "description", "sort_order", "is_default", "active", "config_json", "coverage_mode", "scoring_configuration_id", "updated_at")
SELECT "template_id", "sport_league_id", 'CLUTCH_CARD', 'nfl-clutch-card-conference-championships',
  'Clutch Card: conference championships, 1 player per tier, best 4 count',
  'Pick 1 player from each tier of the 4 conference finalists'' stars. Each scores their stats in their conference championship, and your best 4 count.',
  16, false, true,
  '{"contestType": "CLUTCH_CARD", "picksPerTier": 1, "countedScores": 4, "maxEntriesPerSquad": 1}'::jsonb,
  'ONE_SLOT', "configuration_id", now()
FROM "nfl_conference_championships_card";

INSERT INTO "contest_config_template_slots" ("sport_league_id", "template_id", "sport_league_competition_slot_id")
SELECT n."sport_league_id", n."template_id", slot."id"
FROM "nfl_conference_championships_card" n
JOIN "sport_league_competitions" c ON c."sport_league_id" = n."sport_league_id" AND c."code" = 'POSTSEASON'
JOIN "sport_league_competition_slots" slot ON slot."sport_league_competition_id" = c."id" AND slot."key" = 'SEMIFINAL';

-- Championship Weekend's page (it shows the SEMIFINAL slot) offers the new card.
INSERT INTO "event_page_offers" ("event_page_id", "template_id", "sort_order", "is_primary", "updated_at")
SELECT p."id", n."template_id", 4, false, now()
FROM "nfl_conference_championships_card" n
JOIN "event_pages" p ON p."url_segment" = 'championship-weekend' AND p."sport_league_id" = n."sport_league_id";

UPDATE "contest_config_templates" SET "counts_in_cups" = true, "updated_at" = now()
WHERE "contest_type" = 'CLUTCH_CARD' AND "coverage_mode" = 'ONE_SLOT';

INSERT INTO "sport_league_cup_definitions" ("sport_league_id", "key", "coverage", "name_kind", "description")
SELECT l."id", 'CLUTCH', 'ALL_SLOTS', 'CLUTCH',
    'The year''s race of single-round Clutch Cards in this sport league: every Clutch Card on one round of the playoffs (the semifinals or conference finals, the final) adds its squads'' points. A card over the whole playoff does not count.'
FROM "sport_leagues" l
WHERE (
    SELECT count(*) FROM "contest_config_templates" t
    WHERE t."sport_league_id" = l."id" AND t."contest_type" = 'CLUTCH_CARD' AND t."counts_in_cups"
) >= 2;

INSERT INTO "sport_league_cup_definition_contest_types" ("cup_definition_id", "contest_type")
SELECT d."id", 'CLUTCH_CARD'
FROM "sport_league_cup_definitions" d
WHERE d."key" = 'CLUTCH';
