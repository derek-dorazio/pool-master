import { skipToken, useQuery } from '@tanstack/react-query';
import {
  getChampionship,
  getChampionshipCalendar,
  getHistorySummary,
  getSquadHistory,
  getSquadLatestContests,
  getSquadRecurringContests,
  getSquadYear,
  listChampionshipProfiles,
  listContestResults,
  listRecentlyFinalContests,
  listPerpetualTrophies,
  listRecords,
  type ChampionshipCalendarResponse,
  type ChampionshipDto,
  type ChampionshipProfilesResponse,
  type LeagueDto,
  type ContestResultSummaryDto,
  type HistorySummaryDto,
  type PerpetualTrophyDto,
  type RecordDto,
  type SquadHistoryDto,
  type SquadLatestContestsResponse,
  type RecurringSportLeagueDto,
  type SquadYearDto,
} from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';
import type { ContestResultFilter } from './championship-view';
import { championshipProfileWords, pointsProfileWords, profileById } from './cup-settings-view';

/**
 * The league's championship calendar (#2021): its years open and closed, the year it is in now and
 * what holds each open year open. Every screen that names a championship year reads it here,
 * never the clock.
 */
export function useChampionshipCalendarQuery(leagueId: string) {
  return useQuery({
    queryKey: QueryKeys.championship.calendar(leagueId),
    queryFn: async (): Promise<ChampionshipCalendarResponse> => {
      const response = await getChampionshipCalendar({ path: { id: leagueId } });

      if (!response.data?.years) {
        throwApiError(response.error, 'Championship calendar response is missing data.');
      }

      return response.data;
    },
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/**
 * What the league's championship settings pick from (#2035): its points profiles with their
 * previews, each championship profile with the contests it counts in `year`, and the custom
 * points bounds. Waits for the year, which the calendar names.
 */
export function useChampionshipProfilesQuery(leagueId: string, year: number | null) {
  return useQuery({
    queryKey: QueryKeys.championship.profiles(leagueId, year),
    queryFn: leagueId && year !== null
      ? async (): Promise<ChampionshipProfilesResponse> => {
          const response = await listChampionshipProfiles({ path: { id: leagueId }, query: { year } });

          if (!response.data?.pointsProfiles) {
            throwApiError(response.error, 'Championship profiles response is missing data.');
          }

          return response.data;
        }
      : skipToken,
    retry: false,
  });
}

/** One year of the league championship (#863): standings, medal tiles and progress. */
export function useChampionshipQuery(leagueId: string, year: number) {
  return useQuery({
    queryKey: QueryKeys.championship.byYear(leagueId, year),
    queryFn: async (): Promise<ChampionshipDto> => {
      const response = await getChampionship({ path: { id: leagueId, year } });

      if (!response.data?.championship) {
        throwApiError(response.error, 'Championship response is missing data.');
      }

      return response.data.championship;
    },
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/**
 * The contests that went final in a championship year (#837), newest first: every one, or one
 * squad's counted contests, or one cell of its matrix row. `enteredBy` lists only the contests one
 * team entered, each with its finish (My team's Past contests, All). Asks for nothing until a
 * year is chosen.
 */
export function useChampionshipContestsQuery(
  leagueId: string,
  year: number | null,
  filter: ContestResultFilter | null,
  enteredBy: string | null = null,
) {
  const squadId = filter?.squadId ?? null;
  const place = filter?.place ?? null;
  return useQuery({
    queryKey: QueryKeys.championship.contests(leagueId, year, squadId, place, enteredBy),
    queryFn: async (): Promise<ContestResultSummaryDto[]> => {
      if (year === null) {
        throw new Error('Championship contests asked for without a year.');
      }
      const response = await listContestResults({
        path: { id: leagueId },
        query: {
          year,
          ...(squadId === null ? {} : { squadId }),
          ...(place === null ? {} : { place }),
          ...(enteredBy === null ? {} : { finishOf: enteredBy, enteredOnly: true }),
        },
      });

      if (!response.data?.contests) {
        throwApiError(response.error, 'Championship contests response is missing data.');
      }

      return response.data.contests;
    },
    enabled: Boolean(leagueId) && year !== null,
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
    queryKey: QueryKeys.championship.recentlyFinal(leagueId, finishOf),
    queryFn: async (): Promise<ContestResultSummaryDto[]> => {
      const response = await listRecentlyFinalContests({
        path: { id: leagueId },
        query: finishOf === null ? {} : { finishOf },
      });

      if (!response.data?.contests) {
        throwApiError(response.error, 'Recently final contests response is missing data.');
      }

      return response.data.contests;
    },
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
    queryKey: QueryKeys.championship.squadLatestContests(leagueId, squadId),
    queryFn: async (): Promise<SquadLatestContestsResponse> => {
      const response = await getSquadLatestContests({ path: { id: leagueId, squadId } });

      if (!response.data) {
        throwApiError(response.error, 'Latest past contests response is missing data.');
      }

      return response.data;
    },
    enabled: enabled && Boolean(leagueId) && Boolean(squadId),
    retry: false,
  });
}

/** All years (#837): each year's champions and cups, and the most championships and cups won. */
export function useHistorySummaryQuery(leagueId: string) {
  return useQuery({
    queryKey: QueryKeys.championship.summary(leagueId),
    queryFn: async (): Promise<HistorySummaryDto> => {
      const response = await getHistorySummary({ path: { id: leagueId } });

      if (!response.data?.summary) {
        throwApiError(response.error, 'History summary response is missing data.');
      }

      return response.data.summary;
    },
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** The league's record book (#873): every record somebody holds, with the next best. */
export function useRecordsQuery(leagueId: string) {
  return useQuery({
    queryKey: QueryKeys.championship.records(leagueId),
    queryFn: async (): Promise<RecordDto[]> => {
      const response = await listRecords({ path: { id: leagueId } });

      if (!response.data?.records) {
        throwApiError(response.error, 'Records response is missing data.');
      }

      return response.data.records;
    },
    enabled: Boolean(leagueId),
    retry: false,
  });
}

/** One squad's year for its squad page (#872): its championship row and its cup rows. Waits while `year` is null. */
export function useSquadYearQuery(leagueId: string, squadId: string, year: number | null) {
  return useQuery({
    queryKey: QueryKeys.championship.squadYear(leagueId, squadId, year),
    queryFn: year === null ? skipToken : async (): Promise<SquadYearDto> => {
      const response = await getSquadYear({ path: { id: leagueId, squadId }, query: { year } });

      if (!response.data?.squadYear) {
        throwApiError(response.error, 'Team year response is missing data.');
      }

      return response.data.squadYear;
    },
    enabled: Boolean(leagueId) && Boolean(squadId),
    retry: false,
  });
}

/** One squad's whole history (#872): its contest medals, trophy shelf, and every year's rows. */
export function useSquadHistoryQuery(leagueId: string, squadId: string) {
  return useQuery({
    queryKey: QueryKeys.championship.squadHistory(leagueId, squadId),
    queryFn: async (): Promise<SquadHistoryDto> => {
      const response = await getSquadHistory({ path: { id: leagueId, squadId } });

      if (!response.data?.squadHistory) {
        throwApiError(response.error, 'Team history response is missing data.');
      }

      return response.data.squadHistory;
    },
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
    queryKey: QueryKeys.championship.squadRecurringContests(leagueId, squadId),
    queryFn: async (): Promise<RecurringSportLeagueDto[]> => {
      const response = await getSquadRecurringContests({ path: { id: leagueId, squadId } });

      if (!response.data?.sportLeagues) {
        throwApiError(response.error, 'Recurring contest history response is missing data.');
      }

      return response.data.sportLeagues;
    },
    enabled: Boolean(leagueId) && Boolean(squadId),
    retry: false,
  });
}

/** The league's perpetual trophies (#874): each contest it runs every year, with a plate per year. */
export function usePerpetualTrophiesQuery(leagueId: string) {
  return useQuery({
    queryKey: QueryKeys.championship.perpetualTrophies(leagueId),
    queryFn: async (): Promise<PerpetualTrophyDto[]> => {
      const response = await listPerpetualTrophies({ path: { id: leagueId } });

      if (!response.data?.trophies) {
        throwApiError(response.error, 'Perpetual trophies response is missing data.');
      }

      return response.data.trophies;
    },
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
