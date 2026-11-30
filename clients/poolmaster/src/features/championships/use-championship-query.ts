import { queryOptions, skipToken, useQuery } from '@tanstack/react-query';
import {
  getChampionship,
  getChampionshipCalendar,
  getHistorySummary,
  getSquadHistory,
  getSquadYear,
  getYearReview,
  listChampionshipYears,
  listContestResults,
  listPerpetualTrophies,
  listRecords,
  type ChampionshipCalendarResponse,
  type ChampionshipDto,
  type ChampionshipYearDto,
  type ContestResultSummaryDto,
  type HistorySummaryDto,
  type PerpetualTrophyDto,
  type RecordDto,
  type SquadHistoryDto,
  type SquadYearDto,
  type YearReviewDto,
} from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';
import type { ContestResultFilter } from './championship-view';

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

/** The league championship's years with a counted contest, newest first (#863). */
export function useChampionshipYearsQuery(leagueId: string) {
  return useQuery({
    queryKey: QueryKeys.championship.years(leagueId),
    queryFn: async (): Promise<ChampionshipYearDto[]> => {
      const response = await listChampionshipYears({ path: { id: leagueId } });

      if (!response.data?.years) {
        throwApiError(response.error, 'Championship years response is missing data.');
      }

      return response.data.years;
    },
    enabled: Boolean(leagueId),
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
 * squad's counted contests, or one cell of its matrix row. `finishOf` puts one squad's finish on
 * every row without narrowing the list (the viewer's team on the Past tab); `finishedSince` keeps
 * only those gone final since an ISO instant (League Home's last few days, #1782). Asks for
 * nothing until a year is chosen.
 */
export function useChampionshipContestsQuery(
  leagueId: string,
  year: number | null,
  filter: ContestResultFilter | null,
  finishOf: string | null = null,
  finishedSince: string | null = null,
) {
  return useQuery(championshipContestsQueryOptions(leagueId, year, filter, finishOf, finishedSince));
}

/** `useChampionshipContestsQuery`'s read, for a screen that reads several years at once (`useQueries`). */
export function championshipContestsQueryOptions(
  leagueId: string,
  year: number | null,
  filter: ContestResultFilter | null,
  finishOf: string | null = null,
  finishedSince: string | null = null,
) {
  const squadId = filter?.squadId ?? null;
  const place = filter?.place ?? null;
  return queryOptions({
    queryKey: QueryKeys.championship.contests(leagueId, year, squadId, place, finishOf, finishedSince),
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
          ...(finishOf === null ? {} : { finishOf }),
          ...(finishedSince === null ? {} : { finishedSince }),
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

/** Where last year's year in review stands (#872): the commissioner's "ready to send" banner reads it. */
export function useYearReviewQuery(leagueId: string, enabled: boolean) {
  return useQuery({
    queryKey: QueryKeys.championship.yearReview(leagueId),
    queryFn: async (): Promise<YearReviewDto> => {
      const response = await getYearReview({ path: { id: leagueId } });

      if (!response.data?.yearReview) {
        throwApiError(response.error, 'Year in review response is missing data.');
      }

      return response.data.yearReview;
    },
    enabled: Boolean(leagueId) && enabled,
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
