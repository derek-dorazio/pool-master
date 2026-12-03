-- An invitation outlives the account that sent it (#2406): deleting an account clears the sender
-- instead of deleting their invitations, so a shared join link and a still-pending email invite
-- keep working. Accepted-by was already cleared on delete.
ALTER TABLE "league_invitations" DROP CONSTRAINT "league_invitations_invited_by_fkey";
ALTER TABLE "league_invitations" ALTER COLUMN "invited_by" DROP NOT NULL;
ALTER TABLE "league_invitations" ADD CONSTRAINT "league_invitations_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "squad_owner_invitations" DROP CONSTRAINT "squad_owner_invitations_invited_by_fkey";
ALTER TABLE "squad_owner_invitations" ALTER COLUMN "invited_by" DROP NOT NULL;
ALTER TABLE "squad_owner_invitations" ADD CONSTRAINT "squad_owner_invitations_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
