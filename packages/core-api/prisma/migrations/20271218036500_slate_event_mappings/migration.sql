-- League model 10h.1e (#2338): a Season's slate of a game league's games names none of our events.
-- 10h.1d (#2313) gave every week and postseason event the slate's id, which is the Season's own
-- provider id (sport_league_season_provider_mappings.provider_season_id), a copy of a Season fact on
-- every event. Those events are found by their Season slots instead, so the copies go. An event whose
-- slots a tournament name places (NAME_PATTERN: golf, Formula 1) keeps its own id.
--
-- Guard: an event holding its Season's id must have a Season slot to be found by. If any has none,
-- nothing is deleted and the migration fails, naming how many.

DO $$
DECLARE
  unslotted integer;
BEGIN
  SELECT count(*) INTO unslotted
  FROM sport_event_provider_mappings m
  JOIN sport_events e ON e.id = m.sport_event_id
  JOIN sport_league_season_provider_mappings s
    ON s.sport_league_season_id = e.sport_league_season_id
   AND s.sport_league_provider_mapping_id = m.sport_league_provider_mapping_id
   AND s.provider_season_id = m.external_id
  WHERE NOT EXISTS (SELECT 1 FROM sport_event_slots es WHERE es.sport_event_id = e.id);

  IF unslotted > 0 THEN
    RAISE EXCEPTION '% event(s) hold their Season''s provider id and have no Season slot to be found by; nothing deleted', unslotted;
  END IF;

  DELETE FROM sport_event_provider_mappings m
  USING sport_events e, sport_league_season_provider_mappings s
  WHERE e.id = m.sport_event_id
    AND s.sport_league_season_id = e.sport_league_season_id
    AND s.sport_league_provider_mapping_id = m.sport_league_provider_mapping_id
    AND s.provider_season_id = m.external_id
    AND NOT EXISTS (
      SELECT 1
      FROM sport_event_slots es
      JOIN sport_league_season_competition_slots ss ON ss.id = es.sport_league_season_competition_slot_id
      JOIN sport_league_competition_slot_provider_mappings sm
        ON sm.sport_league_competition_slot_id = ss.sport_league_competition_slot_id
       AND sm.sport_league_provider_mapping_id = m.sport_league_provider_mapping_id
      WHERE es.sport_event_id = e.id
        AND sm.match_type = 'NAME_PATTERN'
    );
END $$;
