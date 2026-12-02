-- League model 10h.2d (#2182): when a seat's team, and a match side's team, was set in the real
-- world. A game between a match's two teams is its game only if it kicks off after both sides were
-- set, so an earlier meeting of the same two teams never links. Nullable: null while no team is
-- set, and for every team set before this column, since no one knows when it was set.

ALTER TABLE "sport_league_season_competition_slot_bracket_seats" ADD COLUMN "team_set_at" TIMESTAMPTZ;

ALTER TABLE "sport_event_round_match_sides" ADD COLUMN "team_set_at" TIMESTAMPTZ;

-- Two provider games that could be one match's game on a seats-fed competition: neither is linked.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'GAME_MATCH_AMBIGUOUS';
