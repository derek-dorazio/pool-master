-- Clutch Card positions (#2030, slice 26.4), the calendar-week anchor and the NCAA basketball
-- regular seasons (#2142).
--
-- 1. Positions: every league with a Clutch Card template gets its
-- playing positions, Derek's approved baselines (2026-12-03) and BALLDONTLIE's position codes.
--
-- Leagues by id: NCAAF 37b259d2-…, NBA 09f45f12-…, WNBA 15d608a9-…, NCAA men's basketball
-- 4d18eb42-…, NCAA women's basketball ec248e1f-…, NHL c024b44e-…, MLB e4d6bcae-…, MLS 1d4245e7-…,
-- Champions League 5e1930aa-… and World Cup 1015d5a8-…. The NFL's positions came in 011200/036200.
--
-- Positions the league's composite does not score are listed but not field-eligible, so the roster
-- sync reads them and drops them on purpose: kickers, punters and fullbacks, NHL goalies, MLB
-- pitchers and soccer goalkeepers. Soccer defenders stay pickable (Derek, 2026-12-03).
--
-- Vendor codes come from the vendor documents the fixtures follow (the field each league's player
-- object sends: `position_abbreviation` for college football and the WNBA, `position_code` for the
-- NHL, `position` elsewhere). A combined code such as `G-F` maps to its first position. The codes
-- are re-confirmed on the paid key in January (#2029); a code the vendor sends that is not listed
-- here leaves that player out of the roster, which the recheck shows. MLS and the Champions League
-- have no provider mapping yet, so they get positions only.

-- A position code may start with a digit, as baseball's 1B, 2B and 3B do. It stays capital letters,
-- digits and underscores.
ALTER TABLE "sport_league_positions" DROP CONSTRAINT "sport_league_positions_code_check";
ALTER TABLE "sport_league_positions" ADD CONSTRAINT "sport_league_positions_code_check" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_]*$');

INSERT INTO "sport_league_positions" ("sport_league_id", "code", "display_order", "is_field_eligible", "baseline_rating", "updated_at")
SELECT p.sport_league_id::uuid, p.code, p.display_order, p.is_field_eligible, p.baseline_rating, now()
FROM (VALUES
  -- NCAAF: the NFL's positions and values.
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'QB', 1, true, 22), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'RB', 2, true, 12),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'WR', 3, true, 11), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'TE', 4, true, 8),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'FB', 5, false, 0), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'K', 6, false, 0),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'P', 7, false, 0),
  -- NBA.
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'G', 1, true, 23), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'F', 2, true, 22),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'C', 3, true, 25),
  -- WNBA.
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'G', 1, true, 16), ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'F', 2, true, 16),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'C', 3, true, 18),
  -- NCAA men's basketball.
  ('4d18eb42-0049-425e-a8f2-2122324123fc', 'G', 1, true, 21), ('4d18eb42-0049-425e-a8f2-2122324123fc', 'F', 2, true, 22),
  ('4d18eb42-0049-425e-a8f2-2122324123fc', 'C', 3, true, 22),
  -- NCAA women's basketball.
  ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'G', 1, true, 20), ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'F', 2, true, 21),
  ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'C', 3, true, 22),
  -- NHL.
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'C', 1, true, 4), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'LW', 2, true, 4),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'RW', 3, true, 4), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'D', 4, true, 2),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'G', 5, false, 0),
  -- MLB.
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'C', 1, true, 2), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', '1B', 2, true, 3),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', '2B', 3, true, 3), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', '3B', 4, true, 3),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'SS', 5, true, 3), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'OF', 6, true, 3),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'DH', 7, true, 3), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'SP', 8, false, 0),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'RP', 9, false, 0),
  -- Soccer: MLS, Champions League, World Cup.
  ('1d4245e7-27e5-4386-bb2f-fad87ef7b8e5', 'F', 1, true, 2), ('1d4245e7-27e5-4386-bb2f-fad87ef7b8e5', 'M', 2, true, 1),
  ('1d4245e7-27e5-4386-bb2f-fad87ef7b8e5', 'D', 3, true, 1), ('1d4245e7-27e5-4386-bb2f-fad87ef7b8e5', 'GK', 4, false, 0),
  ('5e1930aa-989b-4b92-85f0-a3d604f4a546', 'F', 1, true, 2), ('5e1930aa-989b-4b92-85f0-a3d604f4a546', 'M', 2, true, 1),
  ('5e1930aa-989b-4b92-85f0-a3d604f4a546', 'D', 3, true, 1), ('5e1930aa-989b-4b92-85f0-a3d604f4a546', 'GK', 4, false, 0),
  ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'F', 1, true, 2), ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'M', 2, true, 1),
  ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'D', 3, true, 1), ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'GK', 4, false, 0)
) AS p(sport_league_id, code, display_order, is_field_eligible, baseline_rating)
WHERE EXISTS (SELECT 1 FROM "sport_leagues" sl WHERE sl."id" = p.sport_league_id::uuid);

-- Each league's BALLDONTLIE codes (provider 6f1e9a52-…), on its BALLDONTLIE mapping.
INSERT INTO "sport_league_position_provider_mappings" ("sport_league_id", "sport_league_position_id", "sport_league_provider_mapping_id", "provider_code", "updated_at")
SELECT pos."sport_league_id", pos."id", m."id", c.provider_code, now()
FROM (VALUES
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'QB', 'QB'), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'RB', 'RB'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'WR', 'WR'), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'TE', 'TE'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'FB', 'FB'), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'K', 'K'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'P', 'P'),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'G', 'G'), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'G', 'G-F'),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'F', 'F'), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'F', 'F-G'),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'F', 'F-C'), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'C', 'C'),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'C', 'C-F'),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'G', 'G'), ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'G', 'G-F'),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'F', 'F'), ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'F', 'F-G'),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'F', 'F-C'), ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'C', 'C'),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'C', 'C-F'),
  ('4d18eb42-0049-425e-a8f2-2122324123fc', 'G', 'G'), ('4d18eb42-0049-425e-a8f2-2122324123fc', 'F', 'F'),
  ('4d18eb42-0049-425e-a8f2-2122324123fc', 'C', 'C'),
  ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'G', 'G'), ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'F', 'F'),
  ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'C', 'C'),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'C', 'C'), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'LW', 'L'),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'RW', 'R'), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'D', 'D'),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'G', 'G'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'C', 'C'), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', '1B', '1B'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', '2B', '2B'), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', '3B', '3B'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'SS', 'SS'), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'OF', 'OF'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'OF', 'LF'), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'OF', 'CF'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'OF', 'RF'), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'DH', 'DH'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'SP', 'SP'), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'RP', 'RP'),
  ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'F', 'F'), ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'M', 'M'),
  ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'D', 'D'), ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'GK', 'G')
) AS c(sport_league_id, code, provider_code)
JOIN "sport_league_positions" pos ON pos."sport_league_id" = c.sport_league_id::uuid AND pos."code" = c.code
JOIN "sport_league_provider_mappings" m ON m."sport_league_id" = pos."sport_league_id"
JOIN "provider_leagues" pl ON pl."id" = m."provider_league_id"
  AND pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11';

-- A league that now takes players (it has playing positions) scores the composite of its stats, the
-- rule 035200 set for the NFL; a league a root admin already gave one keeps it.
UPDATE "sport_leagues" l
SET "platform_scoring_profile_id" = p."id"
FROM "sports" s, "platform_scoring_profiles" p
WHERE s."id" = l."sport_id"
  AND l."platform_scoring_profile_id" IS NULL
  AND EXISTS (SELECT 1 FROM "sport_league_positions" pos WHERE pos."sport_league_id" = l."id")
  AND p."code" = CASE s."sport"::text
    WHEN 'FOOTBALL' THEN 'REDZONE'
    WHEN 'BASKETBALL' THEN 'TRIPLE_THREAT'
    WHEN 'HOCKEY' THEN 'POWER_PLAY'
    WHEN 'BASEBALL' THEN 'BOX_SCORE'
    WHEN 'SOCCER' THEN 'HAT_TRICK'
  END;

-- The calendar-week anchor (#2142): a Season competition's first game, as the provider lists it,
-- read once after that game is completed. The one global week rule dates its CALENDAR_WEEK slots
-- from it; nothing stores the week dates.
ALTER TABLE "sport_league_season_competitions" ADD COLUMN "first_game_at" TIMESTAMPTZ;

-- NCAA men's (4d18eb42-…) and women's (ec248e1f-…) basketball regular seasons, as the NBA's, NHL's,
-- MLB's and WNBA's are: one WEEK slot definition per calendar week of the REGULAR competition, its
-- Season slot in every Season, and a CALENDAR_WEEK mapping on the league's BALLDONTLIE mapping. No
-- template lists them (no regular-season contests outside football, Derek 2026-11-26): their events
-- exist only for player ratings' windows (#2030, 26.4).
--
-- 18 weeks: Week 1 is the week of the competition's fed first game; with an early-November
-- opener, Week 18 ends in early March, before the conference tournaments' windows and the NCAA
-- Tournament. The matcher never dates a game a window's days hold into a week, so a later opener
-- cannot put a tournament game in one. The last regular week must end before the league's first postseason or conference
-- tournament window (a reference-data test). The women's `/games` marks no postseason, so for its
-- games that bound is the only thing that keeps a tournament game out of a week.
-- The sync now reads both leagues' regular seasons.
UPDATE "sport_league_phases" SET "is_synced" = true, "updated_at" = now()
WHERE "sport_league_id" IN ('4d18eb42-0049-425e-a8f2-2122324123fc', 'ec248e1f-4468-4ecf-a9cf-51e02eebbf46') AND "phase" = 'REGULAR';

INSERT INTO "sport_league_competition_slots" (
  "sport_league_id", "sport_league_competition_id", "key", "slot_kind", "week_number", "name", "awards_trophy",
  "squares_eligible", "series_format", "series_games", "pairing", "match_format", "can_end_tied", "period_unit",
  "period_count", "is_neutral_site", "updated_at")
SELECT c."sport_league_id", c."id", 'WEEK_' || w.n, 'WEEK', w.n, NULL, false, false, 'SINGLE_GAME', 1, 'FIXED', 'HEAD_TO_HEAD',
  false, l.period_unit::"PrismaPeriodUnit", l.period_count, false, now()
FROM (VALUES
  ('4d18eb42-0049-425e-a8f2-2122324123fc', 'HALF', 2),
  ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'QUARTER', 4)
) AS l(sport_league_id, period_unit, period_count)
JOIN "sport_league_competitions" c ON c."sport_league_id" = l.sport_league_id::uuid AND c."code" = 'REGULAR'
CROSS JOIN generate_series(1, 18) AS w(n);

INSERT INTO "sport_league_season_competition_slots" (
  "sport_league_id", "sport_league_season_id", "sport_league_season_competition_id", "sport_league_competition_slot_id",
  "status", "series_format", "series_games", "pairing", "is_test_data", "updated_at")
SELECT s."sport_league_id", sc."sport_league_season_id", sc."id", s."id", 'SCHEDULED', s."series_format", s."series_games", s."pairing", false, now()
FROM "sport_league_competition_slots" s
JOIN "sport_league_season_competitions" sc ON sc."sport_league_competition_id" = s."sport_league_competition_id"
WHERE s."sport_league_id" IN ('4d18eb42-0049-425e-a8f2-2122324123fc', 'ec248e1f-4468-4ecf-a9cf-51e02eebbf46')
  AND s."slot_kind" = 'WEEK';

INSERT INTO "sport_league_competition_slot_provider_mappings" (
  "sport_league_id", "sport_league_competition_slot_id", "sport_league_provider_mapping_id", "match_type", "updated_at")
SELECT s."sport_league_id", s."id", m."id", 'CALENDAR_WEEK', now()
FROM "sport_league_competition_slots" s
JOIN "sport_league_provider_mappings" m ON m."sport_league_id" = s."sport_league_id"
JOIN "provider_leagues" pl ON pl."id" = m."provider_league_id" AND pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11'
WHERE s."sport_league_id" IN ('4d18eb42-0049-425e-a8f2-2122324123fc', 'ec248e1f-4468-4ecf-a9cf-51e02eebbf46')
  AND s."slot_kind" = 'WEEK';
