-- The list of every standing root admin override (#3283), oldest entry first: closed overrides
-- stay as their history, so the standing ones are found by status, in entry order.
CREATE INDEX "admin_overrides_status_entered_at_id_idx" ON "admin_overrides"("status", "entered_at", "id");
