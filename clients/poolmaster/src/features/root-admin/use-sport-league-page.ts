import { useQuery, type QueryKey } from '@tanstack/react-query';
import {
  getSportLeagueStructureOptions,
  getSportLeagueStructureQueryKey,
  listContestConfigTemplatesOptions,
  listSportLeagueConferencesOptions,
  listSportLeagueConferencesQueryKey,
  listSportLeagueEventOverviewsOptions,
  listSportLeagueEventOverviewsQueryKey,
  listSportLeagueParticipantOverviewsOptions,
  listSportLeagueParticipantOverviewsQueryKey,
  listSportLeaguePositionsOptions,
  listSportLeaguePositionsQueryKey,
  listSportLeagueSyncsOptions,
  listSportLeagueSyncsQueryKey,
  type ContestConfigTemplateListResponse,
  type GetSportLeagueStructureResponse,
  type ListSportLeagueConferencesResponse,
  type ListSportLeagueEventOverviewsResponse,
  type ListSportLeagueParticipantOverviewsResponse,
  type ListSportLeaguePositionsResponse,
  type ListSportLeagueSyncsResponse,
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
 * the Sports page's overview rows, and the league's Syncs card and Structure tab (its phases,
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
    select: (answer: ListSportLeagueSyncsResponse) => answer.syncs,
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

/** The League page's Participants grid (#1866): every participant of the league, by name. */
export function useSportLeagueParticipantOverviewsQuery(sportLeagueId: string) {
  return useQuery({
    ...listSportLeagueParticipantOverviewsOptions({ path: { sportLeagueId } }),
    select: (answer: ListSportLeagueParticipantOverviewsResponse) => answer.participants,
    retry: false,
  });
}

/**
 * The League page's Contest templates grid (#1866): the league's own templates, on or off, in the
 * API's order (defaults first).
 */
export function useSportLeagueContestTemplatesQuery(sportLeagueId: string) {
  return useQuery({
    ...listContestConfigTemplatesOptions({ query: { sportLeagueId } }),
    select: (answer: ContestConfigTemplateListResponse) => answer.templates,
    retry: false,
  });
}

/** The League page's Structure tab (#2002): the league's phases in Season order, each with its slots in play order. */
export function useSportLeagueStructureQuery(sportLeagueId: string) {
  return useQuery({
    ...getSportLeagueStructureOptions({ path: { sportLeagueId } }),
    select: (answer: GetSportLeagueStructureResponse) => answer.phases,
    retry: false,
  });
}

/** The League page's Structure tab (#2001): the league's playing positions by display order, each with its provider codes. */
export function useSportLeaguePositionsQuery(sportLeagueId: string) {
  return useQuery({
    ...listSportLeaguePositionsOptions({ path: { sportLeagueId } }),
    select: (answer: ListSportLeaguePositionsResponse) => answer.positions,
    retry: false,
  });
}

/** The League page's Structure tab (#2052): the league's conferences by display order, each with its divisions and provider codes. */
export function useSportLeagueConferencesQuery(sportLeagueId: string) {
  return useQuery({
    ...listSportLeagueConferencesOptions({ path: { sportLeagueId } }),
    select: (answer: ListSportLeagueConferencesResponse) => answer.conferences,
    retry: false,
  });
}
