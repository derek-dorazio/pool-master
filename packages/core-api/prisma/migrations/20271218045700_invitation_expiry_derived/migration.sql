-- #2411: whether an invitation has expired is worked out from its expires_at, never stored. The
-- EXPIRED status was written only when someone tried a late code, so a late invitation nobody tried
-- still read PENDING. Every stored EXPIRED row goes back to PENDING: EXPIRED was only ever written
-- past its expires_at, so each still reads as expired.
UPDATE "league_invitations" SET "status" = 'PENDING' WHERE "status" = 'EXPIRED';
UPDATE "squad_owner_invitations" SET "status" = 'PENDING' WHERE "status" = 'EXPIRED';

-- A shared join link has no one acceptor: who used it last is not kept (each member's own join date
-- says when they joined). Only a one-person emailed invite records who accepted it and when.
UPDATE "league_invitations" SET "accepted_by" = NULL, "accepted_at" = NULL WHERE "invite_type" = 'LINK';

-- Postgres cannot drop an enum value, so each status type is swapped for one without EXPIRED.
ALTER TABLE "league_invitations" ALTER COLUMN "status" DROP DEFAULT;
CREATE TYPE "PrismaLeagueInvitationStatus_new" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED');
ALTER TABLE "league_invitations" ALTER COLUMN "status" TYPE "PrismaLeagueInvitationStatus_new" USING ("status"::text::"PrismaLeagueInvitationStatus_new");
ALTER TYPE "PrismaLeagueInvitationStatus" RENAME TO "PrismaLeagueInvitationStatus_old";
ALTER TYPE "PrismaLeagueInvitationStatus_new" RENAME TO "PrismaLeagueInvitationStatus";
DROP TYPE "PrismaLeagueInvitationStatus_old";
ALTER TABLE "league_invitations" ALTER COLUMN "status" SET DEFAULT 'PENDING';

ALTER TABLE "squad_owner_invitations" ALTER COLUMN "status" DROP DEFAULT;
CREATE TYPE "PrismaSquadOwnerInvitationStatus_new" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED');
ALTER TABLE "squad_owner_invitations" ALTER COLUMN "status" TYPE "PrismaSquadOwnerInvitationStatus_new" USING ("status"::text::"PrismaSquadOwnerInvitationStatus_new");
ALTER TYPE "PrismaSquadOwnerInvitationStatus" RENAME TO "PrismaSquadOwnerInvitationStatus_old";
ALTER TYPE "PrismaSquadOwnerInvitationStatus_new" RENAME TO "PrismaSquadOwnerInvitationStatus";
DROP TYPE "PrismaSquadOwnerInvitationStatus_old";
ALTER TABLE "squad_owner_invitations" ALTER COLUMN "status" SET DEFAULT 'PENDING';
