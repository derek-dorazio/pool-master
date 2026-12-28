import { useQuery } from '@tanstack/react-query';
import {
  getChampionshipCalendarOptions,
  getChampionshipCalendarQueryKey,
  getChampionshipOptions,
  getChampionshipQueryKey,
  getCurrentChampionshipYearOptions,
  getCurrentChampionshipYearQueryKey,
  getHistorySummaryOptions,
  getHistorySummaryQueryKey,
  getSquadHistoryOptions,
  getSquadHistoryQueryKey,
  getSquadLatestContestsOptions,
  getSquadLatestContestsQueryKey,
  getSquadRecurringContestsOptions,
  getSquadRecurringContestsQueryKey,
  getSquadYearOptions,
  getSquadYearQueryKey,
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
import { championshipProfileWords, pointsProfileWords, profileById } from './cup-settings-view';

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
    readsOf(getSquadYearQueryKey, ofLeague),
    readsOf(getSquadHistoryQueryKey, ofLeague),
    readsOf(getSquadRecurringContestsQueryKey, ofLeague),
    readsOf(listPerpetualTrophiesQueryKey, ofLeague),
  ];
}

/**
 * The league's championship calendar (#2021): its years open and closed, the year it is in now and
 * what holds each open year open. A screen that only names the current year reads
 * `useCurrentChampionshipYear`; either way a year comes from the API, never the clock.
 */
export function useChampionshipCalendarQuery(leagueId: string) {
  return useQuery({
    ...getChampionshipCalendarOptions({ path: { id: leagueId } }),
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** The championship year the league is in now (#3979), for a screen that shows no calendar; null until it answers, and for a league with none. */
export function useCurrentChampionshipYear(leagueId: string): number | null {
  return useQuery({
    ...getCurrentChampionshipYearOptions({ path: { id: leagueId } }),
    enabled: Boolean(leagueId),
    retry: false,
  }).data?.currentYear ?? null;
}

/**
 * What the league's championship settings pick from (#2035): its points profiles with their
 * previews, each championship profile with the contests it counts in `year`, and the custom
 * points bounds. Waits for the league's current year.
 */
export function useChampionshipProfilesQuery(leagueId: string, year: number | null) {
  return useQuery({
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
export function useYearContestsQuery(leagueId: string, year: number, enabled = true) {
  return useQuery({
    ...listYearContestsOptions({ path: { id: leagueId }, query: { year } }),
    select: (answer) => answer.contests,
    enabled: enabled && Boolean(leagueId),
    retry: false,
  });
}

/**
 * One squad's counted contests of a championship year, newest first, each with its finish: a row of
 * the finish matrix, or with a place one cell of it. Asks for nothing until a squad is chosen.
 */
export function useSquadCountedContestsQuery(leagueId: string, year: number, squadId: string | null, place: number | null) {
  return useQuery({
    ...readWhenKnown(listSquadCountedContestsOptions, leagueId && squadId !== null ? {
      path: { id: leagueId, squadId },
      query: { year, ...(place === null ? {} : { place }) },
    } : null),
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
export function useSquadLatestContestsQuery(leagueId: string, squadId: string, enabled = true) {
  return useQuery({
    ...getSquadLatestContestsOptions({ path: { id: leagueId, squadId } }),
    enabled: enabled && Boolean(leagueId) && Boolean(squadId),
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

/** One squad's year for its squad page (#872): its championship row and its cup rows. Waits while `year` is null. */
export function useSquadYearQuery(leagueId: string, squadId: string, year: number | null) {
  return useQuery({
    ...readWhenKnown(getSquadYearOptions, year === null ? null : { path: { id: leagueId, squadId }, query: { year } }),
    select: (answer) => answer.squadYear,
    enabled: Boolean(leagueId) && Boolean(squadId),
    retry: false,
  });
}

/** One squad's whole history (#872): its contest medals, trophy shelf, and every year's rows. */
export function useSquadHistoryQuery(leagueId: string, squadId: string) {
  return useQuery({
    ...getSquadHistoryOptions({ path: { id: leagueId, squadId } }),
    select: (answer) => answer.squadHistory,
    enabled: Boolean(leagueId) && Boolean(squadId),
    retry: false,
  });
}

/**
 * One squad's place in each recurring contest, Season by Season (#1996), by sport league: what
 * its team page's recurring-contest picker offers and shows.
 */
export function useSquadRecurringContestsQuery(leagueId: string, squadId: string) {
  return useQuery({
    ...getSquadRecurringContestsOptions({ path: { id: leagueId, squadId } }),
    select: (answer) => answer.sportLeagues,
    enabled: Boolean(leagueId) && Boolean(squadId),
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
 * The names of the points and championship profiles the league is on (#2035), from the profiles
 * the API lists for `year`; null while they load or when one is not listed.
 */
export function useLeagueProfileNames(league: Pick<LeagueDto, 'id' | 'platformPointsProfileId' | 'platformChampionshipProfileId'> | null, year: number | null) {
  const profiles = useChampionshipProfilesQuery(league?.id ?? '', year).data;
  const points = league === null ? null : profileById(profiles?.pointsProfiles, league.platformPointsProfileId);
  const championship = league === null ? null : profileById(profiles?.championshipProfiles, league.platformChampionshipProfileId);
  return {
    points: points === null ? null : pointsProfileWords(points).name,
    championship: championship === null ? null : championshipProfileWords(championship).name,
  };
}
