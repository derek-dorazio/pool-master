-- #3372: the nightly prune pages through documents loaded before its window, oldest first.
CREATE INDEX "provider_documents_loaded_at_idx" ON "provider_documents"("loaded_at", "id");
