-- #3024: a team's active/inactive becomes a status with a transition table and one owner
-- (PrismaSquadRepository). No fill: there is no production data and QA is rebuilt (Derek 12-15),
-- so every team starts ACTIVE.
CREATE TYPE "PrismaSquadStatus" AS ENUM ('ACTIVE', 'INACTIVE');

ALTER TABLE "squads" ADD COLUMN "status" "PrismaSquadStatus" NOT NULL DEFAULT 'ACTIVE';

DROP INDEX "squads_league_id_is_active_idx";
ALTER TABLE "squads" DROP COLUMN "is_active";

CREATE INDEX "squads_league_id_status_idx" ON "squads"("league_id", "status");
