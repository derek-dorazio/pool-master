-- #2415: an account's standing is ACTIVE, INACTIVE (the member left) or SUSPENDED (locked out by a
-- root admin), replacing the is_active flag. A flag of false was an account the member or a root
-- admin had switched off: it becomes INACTIVE; every other account is ACTIVE.
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'SUSPENDED');

ALTER TABLE "users" ADD COLUMN "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE';

UPDATE "users" SET "status" = 'INACTIVE' WHERE "is_active" = false;

DROP INDEX "users_is_root_admin_is_active_idx";

ALTER TABLE "users" DROP COLUMN "is_active";

CREATE INDEX "users_is_root_admin_status_idx" ON "users"("is_root_admin", "status");
