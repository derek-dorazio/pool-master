import { useQuery, type QueryKey } from '@tanstack/react-query';
import {
  getSportLeagueStructureQueryKey,
  listSportLeagueConferencesQueryKey,
  listSportLeagueEventOverviewsOptions,
  listSportLeagueEventOverviewsQueryKey,
  listSportLeagueParticipantOverviewsQueryKey,
  listSportLeaguePositionsQueryKey,
  listSportLeagueSyncsOptions,
  listSportLeagueSyncsQueryKey,
  type ListSportLeagueEventOverviewsResponse,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { sportLeagueListReads } from '@/features/contest-types/use-sport-leagues-query';
import { sportLeagueOverviewReads } from './use-sport-league-overviews';

function leagueAsked(sportLeagueId: string | undefined) {
  return sportLeagueId === undefined ? {} : { path: { sportLeagueId } };
}

/** One sport league's Syncs card read, or with no `sportLeagueId` every league's. */
export function leagueSyncReads(sportLeagueId?: string): QueryKey[] {
  return [readsOf(listSportLeagueSyncsQueryKey, leagueAsked(sportLeagueId))];
}

/** One sport league's Events grid read, or with no `sportLeagueId` every league's: what a change to an event's list row makes stale. */
export function leagueEventOverviewReads(sportLeagueId?: string): QueryKey[] {
  return [readsOf(listSportLeagueEventOverviewsQueryKey, leagueAsked(sportLeagueId))];
}

/** One sport league's Participants grid read, or with no `sportLeagueId` every league's. */
export function leagueParticipantOverviewReads(sportLeagueId?: string): QueryKey[] {
  return [readsOf(listSportLeagueParticipantOverviewsQueryKey, leagueAsked(sportLeagueId))];
}

/**
 * What a change to a sport league makes stale on the Manage sport screens: the sport league lists,
 * the Sports page's overview rows, and the league's Syncs card and Definitions tab (its phases,
 * positions and conferences), or with no `sportLeagueId` every league's.
 */
export function sportLeagueAdminReads(sportLeagueId?: string): QueryKey[] {
  const asked = leagueAsked(sportLeagueId);
  return [
    ...sportLeagueListReads(),
    ...sportLeagueOverviewReads(),
    ...leagueSyncReads(sportLeagueId),
    readsOf(getSportLeagueStructureQueryKey, asked),
    readsOf(listSportLeaguePositionsQueryKey, asked),
    readsOf(listSportLeagueConferencesQueryKey, asked),
  ];
}

/** The League page's Syncs card (#1866): one row per sync kind, in kind order. */
export function useSportLeagueSyncsQuery(sportLeagueId: string) {
  return useQuery({
    ...listSportLeagueSyncsOptions({ path: { sportLeagueId } }),
    retry: false,
  });
}

/** The League page's Events grid (#1866): every event of the league, every year, by start. */
export function useSportLeagueEventOverviewsQuery(sportLeagueId: string) {
  return useQuery({
    ...listSportLeagueEventOverviewsOptions({ path: { sportLeagueId } }),
    select: (answer: ListSportLeagueEventOverviewsResponse) => answer.events,
    retry: false,
  });
}
