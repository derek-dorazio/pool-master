-- #2360: against-the-spread pick'em is off until a feed sends spreads. Scoring a game against the
-- spread needs a spread on every game, and no provider sends one: only the admin match edit
-- writes `sport_event_round_match_sides.spread`. A live league can't depend on an admin typing a
-- real-world number for every game, so every template whose setup is scored against the spread
-- stops being offered. Templates are selected by their configuration, never by key or name.
-- Contests already set up from one are left as they are. Data only.

UPDATE "contest_config_templates"
SET "active" = false, "updated_at" = NOW()
WHERE "config_json" @> '{"againstTheSpread": true}'::jsonb
  AND "active" = true;
