-- 13b.2 (#2349): a game whose feed names no place for it is placed only explicitly, never by its date.

-- A confirmed game a seated playoff slot would also take stays where it was confirmed, and is reported.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'GAME_PLACEMENT_CONFLICT';

-- Every placed game recorded so far was placed by the events sync from its date (a bowl or title
-- game window), not confirmed by a root admin. From now on a row here is a root admin's confirmation,
-- which the sync never moves, so the date placements go and each game waits, unplaced and reported
-- (GAMES_UNPLACED), until its slot's games are confirmed.
DELETE FROM "sport_league_season_competition_slot_game_provider_mappings";
