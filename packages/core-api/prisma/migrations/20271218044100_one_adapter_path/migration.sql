-- League model 10h.3b (#2182): the one adapter path. No provider id is built for a game league's
-- event any more, and none is parsed.
--
-- 1. A best-of-series postseason (NBA, NHL, MLB, WNBA) and an NCAA basketball tournament were each
--    held under an id the adapter built (`nba-2025-postseason`, `ncaab-2025-tournament`). They are
--    now their Season's slate, read by the Season's provider id and found by their Season slots, as
--    10h.1e (036500) made every week and postseason event. So those leagues' BALLDONTLIE event
--    mappings go. Guards: every such mapping must hold a built id
--    (`<code>-<year>-postseason|tournament`), and its event must have a Season slot to be found by;
--    if either fails for any, nothing changes and the migration fails, naming how many.
--
-- 2. A Formula 1 weekend was held under `f1-<vendor id>`, so a bare number named a golf tournament.
--    Each read now names its league, so a weekend holds the vendor's own id, as a tournament does.
--    The weekends' event mappings and the slot codes name placement linked to them drop the prefix
--    this adapter added; nothing else of the id changes. Only BALLDONTLIE's Formula 1 rows are read.

DO $$
DECLARE
  unbuilt integer;
  unslotted integer;
  deleted integer;
BEGIN
  SELECT count(*) INTO unbuilt
  FROM sport_event_provider_mappings m
  JOIN sport_league_provider_mappings lm ON lm.id = m.sport_league_provider_mapping_id
  JOIN provider_leagues pl ON pl.id = lm.provider_league_id
  WHERE pl.provider_id = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11'
    AND pl.code IN ('nba', 'wnba', 'nhl', 'mlb', 'ncaab', 'ncaaw')
    AND m.external_id !~ '^(nba|wnba|nhl|mlb|ncaab|ncaaw)-[0-9]{4}-(postseason|tournament)$';

  IF unbuilt > 0 THEN
    RAISE EXCEPTION '% event mapping(s) of a series or NCAA tournament league hold an id this adapter never built; nothing changed', unbuilt;
  END IF;

  SELECT count(*) INTO unslotted
  FROM sport_event_provider_mappings m
  JOIN sport_league_provider_mappings lm ON lm.id = m.sport_league_provider_mapping_id
  JOIN provider_leagues pl ON pl.id = lm.provider_league_id
  WHERE pl.provider_id = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11'
    AND pl.code IN ('nba', 'wnba', 'nhl', 'mlb', 'ncaab', 'ncaaw')
    AND NOT EXISTS (SELECT 1 FROM sport_event_slots es WHERE es.sport_event_id = m.sport_event_id);

  IF unslotted > 0 THEN
    RAISE EXCEPTION '% event(s) hold a built postseason or tournament id and have no Season slot to be found by; nothing changed', unslotted;
  END IF;

  DELETE FROM sport_event_provider_mappings m
  USING sport_league_provider_mappings lm, provider_leagues pl
  WHERE lm.id = m.sport_league_provider_mapping_id
    AND pl.id = lm.provider_league_id
    AND pl.provider_id = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11'
    AND pl.code IN ('nba', 'wnba', 'nhl', 'mlb', 'ncaab', 'ncaaw');
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RAISE NOTICE 'Deleted % built postseason or tournament event mapping(s)', deleted;
END $$;

UPDATE sport_event_provider_mappings m
SET external_id = substring(m.external_id FROM 4), updated_at = now()
FROM sport_league_provider_mappings lm, provider_leagues pl
WHERE lm.id = m.sport_league_provider_mapping_id
  AND pl.id = lm.provider_league_id
  AND pl.code = 'f1'
  AND pl.provider_id = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11'
  AND m.external_id ~ '^f1-[1-9][0-9]*$';

UPDATE sport_league_competition_slot_provider_mappings sm
SET provider_value = substring(sm.provider_value FROM 4), updated_at = now()
FROM sport_league_provider_mappings lm, provider_leagues pl
WHERE lm.id = sm.sport_league_provider_mapping_id
  AND pl.id = lm.provider_league_id
  AND pl.code = 'f1'
  AND pl.provider_id = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11'
  AND sm.match_type = 'PROVIDER_CODE'
  AND sm.provider_value ~ '^f1-[1-9][0-9]*$';
