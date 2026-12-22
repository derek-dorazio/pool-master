-- #3002: no read leads with a sync run's status. This index served only the status filter of the
-- deleted GET /ingestion/sync-runs list (PR 2993), and every sync run paid to write it. The
-- (provider, created at) index stays: it is the provider foreign key's index.
DROP INDEX "provider_sync_runs_status_created_at_idx";
