-- #2870: one PENDING invitation per address in a league, held by Postgres. The same request sent twice
-- at once read "no pending invitation" in both and wrote two, each with its own email. With these
-- indexes the second write waits on the first, fails on its commit, and the request answers what it
-- answers when sent again afterwards. Prisma cannot declare a partial unique index, so it lives here
-- and on the models' /// comments.

-- Pending duplicates already written keep the newest; the older ones are revoked, as a commissioner revoking them would.
UPDATE "league_invitations" AS li SET "status" = 'REVOKED', "updated_at" = now()
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "league_id", "email" ORDER BY "created_at" DESC, "id" DESC) AS place
  FROM "league_invitations"
  WHERE "status" = 'PENDING' AND "email" IS NOT NULL
) AS ranked
WHERE li."id" = ranked."id" AND ranked.place > 1;

UPDATE "squad_owner_invitations" AS soi SET "status" = 'REVOKED', "updated_at" = now()
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "league_id", "email" ORDER BY "created_at" DESC, "id" DESC) AS place
  FROM "squad_owner_invitations"
  WHERE "status" = 'PENDING'
) AS ranked
WHERE soi."id" = ranked."id" AND ranked.place > 1;

-- A join link has no email, and NULLs never collide, so links are not limited.
CREATE UNIQUE INDEX "league_invitations_one_pending_per_email"
  ON "league_invitations" ("league_id", "email") WHERE "status" = 'PENDING';

CREATE UNIQUE INDEX "squad_owner_invitations_one_pending_per_email"
  ON "squad_owner_invitations" ("league_id", "email") WHERE "status" = 'PENDING';
