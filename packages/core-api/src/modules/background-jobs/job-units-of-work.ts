import type { BackgroundJobType } from '@poolmaster/shared/domain';

/**
 * The jobs not yet split into "fetch from the provider, then write in one unit of work" (#3005):
 * each calls a provider, or runs for many leases, between its writes, so its writes still commit
 * one by one and a failure part way keeps what it wrote. The reason names the ticket that splits
 * it. Every other job's handler and its outcome commit together in one unit of work.
 */
export const JOBS_COMMITTING_EACH_WRITE: Partial<Record<BackgroundJobType, string>> = {
  SYNC_EVENT_FIELD: 'fetches the field from the provider between writes; split by #3005 part 2',
  SYNC_EVENT_SCORES: 'fetches scores from the provider between writes; split by #3005 part 2',
  SYNC_EVENT_BOX_SCORES: 'fetches box scores from the provider between writes; split by #3005 part 2',
  SYNC_LEAGUE_EVENTS: 'fetches the league schedule from the provider between writes; split by #3005 part 2',
  SYNC_LEAGUE_ROSTER: 'fetches the roster from the provider between writes; split by #3005 part 2',
  CHECK_PROVIDER_FINDINGS: 'asks the provider for its webhook and plan state between writes; split by #3005 part 2',
  REMAP_PROVIDER: 'reads the new provider\'s season schedule between writes; split by #3005 part 2',
  BACKFILL_RATING_BOX_SCORES: 'fetches past box scores from the provider over many leases; split by #3005 part 2',
};
