-- #4049: the count of a participant's changes had one reader, the key of the event field copy each API
-- task kept. The copy is gone, so nothing reads the count. It held no fact of the participant.
ALTER TABLE "sport_league_participants" DROP COLUMN "version";
