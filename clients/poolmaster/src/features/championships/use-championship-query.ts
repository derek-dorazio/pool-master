import { queryOptions, useQuery } from '@tanstack/react-query';
import {
  getChampionshipCalendarOptions,
  getChampionshipCalendarQueryKey,
  getChampionshipOptions,
  getChampionshipQueryKey,
  getCurrentChampionshipYearOptions,
  getCurrentChampionshipYearQueryKey,
  getHistorySummaryOptions,
  getHistorySummaryQueryKey,
  getSquadAllTimeHistoryOptions,
  getSquadAllTimeHistoryQueryKey,
  getSquadLatestContestsOptions,
  getSquadLatestContestsQueryKey,
  getSquadYearHistoryOptions,
  getSquadYearHistoryQueryKey,
  listChampionshipProfilesOptions,
  listChampionshipProfilesQueryKey,
  listPerpetualTrophiesOptions,
  listPerpetualTrophiesQueryKey,
  listRecentlyFinalContestsOptions,
  listRecentlyFinalContestsQueryKey,
  listRecordsOptions,
  listRecordsQueryKey,
  listSquadCountedContestsOptions,
  listSquadCountedContestsQueryKey,
  listSquadEnteredContestsOptions,
  listSquadEnteredContestsQueryKey,
  listYearContestsOptions,
  listYearContestsQueryKey,
  listYearFinishedContestsQueryKey,
  type LeagueDto,
} from '@/lib/api';
import { readWhenKnown, readsOf } from '@/lib/api-reads';
import { championshipProfileWords, currentPointsName, profileById } from './cup-settings-view';

/**
 * Every championship read of one league: its calendar, years, profiles, past contests, records,
 * trophies and its squads' history. What a write that changes how the championship counts, or
 * what it is called, lists as stale.
 */
export function championshipReads(leagueId: string) {
  const ofLeague = { path: { id: leagueId } };
  return [
    readsOf(getChampionshipCalendarQueryKey, ofLeague),
    readsOf(getCurrentChampionshipYearQueryKey, ofLeague),
    readsOf(getChampionshipQueryKey, ofLeague),
    readsOf(listChampionshipProfilesQueryKey, ofLeague),
    readsOf(listYearContestsQueryKey, ofLeague),
    readsOf(listYearFinishedContestsQueryKey, ofLeague),
    readsOf(listSquadCountedContestsQueryKey, ofLeague),
    readsOf(listSquadEnteredContestsQueryKey, ofLeague),
    readsOf(listRecentlyFinalContestsQueryKey, ofLeague),
    readsOf(getSquadLatestContestsQueryKey, ofLeague),
    readsOf(getHistorySummaryQueryKey, ofLeague),
    readsOf(listRecordsQueryKey, ofLeague),
    readsOf(getSquadYearHistoryQueryKey, ofLeague),
    readsOf(getSquadAllTimeHistoryQueryKey, ofLeague),
    readsOf(listPerpetualTrophiesQueryKey, ofLeague),
  ];
}

/** The calendar below as a read a `Page` waits on. */
export function championshipCalendarQueryOptions(leagueId: string) {
  return queryOptions({
    ...getChampionshipCalendarOptions({ path: { id: leagueId } }),
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/**
 * The league's championship calendar (#2021): its years open and closed, the year it is in now and
 * what holds each open year open. A screen that only names the current year reads
 * `useCurrentChampionshipYear`; either way a year comes from the API, never the clock.
 */
export function useChampionshipCalendarQuery(leagueId: string) {
  return useQuery(championshipCalendarQueryOptions(leagueId));
}

/** The championship year the league is in now (#3979), for a screen that shows no calendar; null until it answers, and for a league with none. */
export function useCurrentChampionshipYear(leagueId: string): number | null {
  return useQuery(currentChampionshipYearQueryOptions(leagueId)).data?.currentYear ?? null;
}

/** The same read as a page waits on it (`PageByRead` with `reads`). */
export function currentChampionshipYearQueryOptions(leagueId: string) {
  return queryOptions({
    ...readWhenKnown(getCurrentChampionshipYearOptions, leagueId ? { path: { id: leagueId } } : null),
    retry: false,
  });
}

/**
 * What the league's championship settings pick from (#2035): its points profiles with their
 * previews, and each championship profile with the contests it counts in `year`. Waits for the league's current year.
 */
function useChampionshipProfilesQuery(leagueId: string, year: number | null) {
  return useQuery(championshipProfilesQueryOptions(leagueId, year));
}

/** The same read as a page waits on it (`PageByRead` with `reads`). */
export function championshipProfilesQueryOptions(leagueId: string, year: number | null) {
  return queryOptions({
    ...readWhenKnown(listChampionshipProfilesOptions, leagueId && year !== null ? { path: { id: leagueId }, query: { year } } : null),
    retry: false,
  });
}

/** One year of the league championship (#863): standings, medal tiles and progress. */
export function useChampionshipQuery(leagueId: string, year: number) {
  return useQuery({
    ...getChampionshipOptions({ path: { id: leagueId, year } }),
    select: (answer) => answer.championship,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** Every contest that went final in a championship year (#837), newest first. */
export function yearContestsQueryOptions(leagueId: string, year: number) {
  return queryOptions({
    ...listYearContestsOptions({ path: { id: leagueId }, query: { year } }),
    select: (answer) => answer.contests,
    retry: false,
  });
}

/**
 * One squad's counted contests of a championship year, newest first, each with its finish: a row of
 * the finish matrix, or with a place one cell of it.
 */
export function squadCountedContestsQueryOptions(leagueId: string, year: number, { place, squadId }: { place: number | null; squadId: string }) {
  return queryOptions({
    ...listSquadCountedContestsOptions({
      path: { id: leagueId, squadId },
      query: { year, ...(place === null ? {} : { place }) },
    }),
    select: (answer) => answer.contests,
    retry: false,
  });
}

/**
 * The contests a team entered in a championship year, newest first, each with its finish: My team's
 * Past contests, All. Asks for nothing until a year is chosen.
 */
export function useSquadEnteredContestsQuery(leagueId: string, squadId: string, year: number | null) {
  return useQuery({
    ...readWhenKnown(listSquadEnteredContestsOptions, leagueId && year !== null ? { path: { id: leagueId, squadId }, query: { year } } : null),
    select: (answer) => answer.contests,
    retry: false,
  });
}

/**
 * The league's contests that went final in the last few days (#1763, #3135), newest first, each
 * with `finishOf`'s finish: League Home's More contests. The window, the years and the order are
 * the API's; the page shows the list as it comes.
 */
export function useRecentlyFinalContestsQuery(leagueId: string, finishOf: string | null) {
  return useQuery({
    ...listRecentlyFinalContestsOptions({ path: { id: leagueId }, query: finishOf === null ? {} : { finishOf } }),
    select: (answer) => answer.contests,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/**
 * A team's newest past contests (#3135), the ones it entered, each with its finish, and whether
 * All would show more: My team's Past contests. The API picks them, running back into the year
 * before early in a year.
 */
export function squadLatestContestsQueryOptions(leagueId: string, squadId: string) {
  return queryOptions({
    ...getSquadLatestContestsOptions({ path: { id: leagueId, squadId } }),
    enabled: Boolean(leagueId) && Boolean(squadId),
    retry: false,
  });
}

/** All years (#837): each year's champions and cups, and the most championships and cups won. */
export function useHistorySummaryQuery(leagueId: string) {
  return useQuery({
    ...getHistorySummaryOptions({ path: { id: leagueId } }),
    select: (answer) => answer.summary,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** The league's record book (#873): every record somebody holds, with the next best. */
export function useRecordsQuery(leagueId: string) {
  return useQuery({
    ...listRecordsOptions({ path: { id: leagueId } }),
    select: (answer) => answer.records,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** One team's year (#4122): its championship and cup places and its contests, each section on or locked. */
export function useSquadYearHistoryQuery(leagueId: string, squadId: string, year: number) {
  return useQuery({
    ...getSquadYearHistoryOptions({ path: { id: leagueId, squadId }, query: { year } }),
    select: (answer) => answer.squadYearHistory,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** One team's history over every year (#4122): trophy case, recurring contests, records and years, each on or locked. */
export function useSquadAllTimeHistoryQuery(leagueId: string, squadId: string) {
  return useQuery({
    ...getSquadAllTimeHistoryOptions({ path: { id: leagueId, squadId } }),
    select: (answer) => answer.squadAllTimeHistory,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** The league's perpetual trophies (#874): each contest it runs every year, with a plate per year. */
export function usePerpetualTrophiesQuery(leagueId: string) {
  return useQuery({
    ...listPerpetualTrophiesOptions({ path: { id: leagueId } }),
    select: (answer) => answer.trophies,
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/**
 * The names of the points and the championship profile the league is on (#2035), from the profiles
 * the API lists for `year`; null while they load or when one is not listed.
 */
export function useLeagueProfileNames(league: Pick<LeagueDto, 'id' | 'platformChampionshipProfileId'> | null, year: number | null) {
  const profiles = useChampionshipProfilesQuery(league?.id ?? '', year).data;
  const championship = league === null ? null : profileById(profiles?.championshipProfiles, league.platformChampionshipProfileId);
  return {
    points: profiles === undefined ? null : currentPointsName(profiles),
    championship: championship === null ? null : championshipProfileWords(championship).name,
  };
}
