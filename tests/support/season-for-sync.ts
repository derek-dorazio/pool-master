import type { SyncableSportLeagueSeason } from '@poolmaster/shared/db';

/** A Season as the syncs read it, with its id at the provider; its other facts are not the subject. */
export function seasonForSync(sportLeagueId: string, id: string, providerSeasonId: string | null): SyncableSportLeagueSeason {
  return { id, providerSeasonId, sportLeagueId, name: id, championshipYear: 2026, startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-12-31T00:00:00.000Z') };
}
