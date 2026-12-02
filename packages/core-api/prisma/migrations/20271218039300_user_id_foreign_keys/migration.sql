-- #2359: three columns that hold a user's id become real foreign keys to users, as the plan
-- change tables beside them already are: a deleted user nulls the column, and an unknown id is
-- refused on write. Ids with no matching user are nulled first, so the constraints can be added.

UPDATE "platform_runtime_configs" SET "updated_by_id" = NULL
WHERE "updated_by_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "users" WHERE "users"."id" = "platform_runtime_configs"."updated_by_id");
UPDATE "platform_runtime_config_history" SET "changed_by_id" = NULL
WHERE "changed_by_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "users" WHERE "users"."id" = "platform_runtime_config_history"."changed_by_id");
UPDATE "squad_owner_invitations" SET "replacement_for_user_id" = NULL
WHERE "replacement_for_user_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "users" WHERE "users"."id" = "squad_owner_invitations"."replacement_for_user_id");

CREATE INDEX "platform_runtime_configs_updated_by_id_idx" ON "platform_runtime_configs"("updated_by_id");
CREATE INDEX "platform_runtime_config_history_changed_by_id_idx" ON "platform_runtime_config_history"("changed_by_id");
CREATE INDEX "squad_owner_invitations_replacement_for_user_id_idx" ON "squad_owner_invitations"("replacement_for_user_id");

ALTER TABLE "platform_runtime_configs" ADD CONSTRAINT "platform_runtime_configs_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "platform_runtime_config_history" ADD CONSTRAINT "platform_runtime_config_history_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "squad_owner_invitations" ADD CONSTRAINT "squad_owner_invitations_replacement_for_user_id_fkey" FOREIGN KEY ("replacement_for_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
