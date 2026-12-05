-- #2121: retire participants.injury_status. No sync wrote it and nothing read it; injuries, if ever
-- wanted, come as a fed roster-row status (#1934).
ALTER TABLE "participants" DROP COLUMN "injury_status";
