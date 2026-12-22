-- #3024: a league's active/inactive becomes a status with a transition table and one owner
-- (PrismaLeagueRepository). No fill: there is no production data and QA is rebuilt (Derek 12-15),
-- so every league starts ACTIVE.
CREATE TYPE "PrismaLeagueStatus" AS ENUM ('ACTIVE', 'INACTIVE');

ALTER TABLE "leagues" ADD COLUMN "status" "PrismaLeagueStatus" NOT NULL DEFAULT 'ACTIVE';

ALTER TABLE "leagues" DROP COLUMN "is_active";
