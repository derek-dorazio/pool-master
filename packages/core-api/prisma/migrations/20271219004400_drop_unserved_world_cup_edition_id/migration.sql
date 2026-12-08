-- #2768: the vendor serves the World Cup's 2018, 2022 and 2026 editions only, so the 2030 Season holds
-- no provider season id until the vendor lists that edition: once the vendored openapi/fifa.yml lists
-- 2030, a root admin adds it back on the Season's provider mapping (Seasons page). Every
-- events sync read the upcoming 2030 Season and failed on it, its 2026 edition with it. The Season,
-- its slots and its group matchday windows stay.
DELETE FROM "sport_league_season_provider_mappings" WHERE "id" = '69c09052-fe22-4379-854c-28641a60b67e';
