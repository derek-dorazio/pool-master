import { displayString } from '@poolmaster/contract/display-strings';
import { ContestResultCount, CupStatus, PodiumPlace } from '@poolmaster/contract';
import { createSearchParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import type { ChampionshipDto, ChampionshipStandingRowDto, ContestResultSummaryDto, HistoryCupDto, HistoryYearDto } from '@/lib/api';
import { formatAndList, formatCupPointsCount, formatOrdinal } from '@/features/shared/ui';

/** Which podium place the words name as leading. Words only: who holds a place is the API's to say. */
const IS_LEADING: Readonly<Record<PodiumPlace, boolean>> = {
  [PodiumPlace.FIRST]: true,
  [PodiumPlace.SECOND]: false,
  [PodiumPlace.THIRD]: false,
};

/** One step of a podium: its place and every squad sharing it. */
export type PodiumStep = {
  place: 1 | 2 | 3;
  squads: { squadId: string; squadName: string; points: number }[];
};

/**
 * The podium: 1st, 2nd and 3rd with every squad on each, squads at 0 left off. A shared place
 * leaves the next step empty (two tied 1sts and the next squad is 3rd), so that step is left out.
 */
export function buildPodium(rows: { squadId: string; squadName: string; position: number; points: number }[]): PodiumStep[] {
  return ([1, 2, 3] as const)
    .map((place) => ({
      place,
      squads: rows
        .filter((row) => row.position === place && row.points > 0)
        .map(({ squadId, squadName, points }) => ({ squadId, squadName, points })),
    }))
    .filter((step) => step.squads.length > 0);
}

/**
 * The line under the championship's name while it runs: who leads and by how much, and how many
 * contests are still to count. Once the year is over the winners banner says who won, so there is
 * a line only when nobody did.
 */
export function describeChampionshipStanding(championship: ChampionshipDto, locale: string): string | null {
  const leaders = championship.standings.filter(({ podiumPlace }) => podiumPlace !== null && IS_LEADING[podiumPlace]);
  if (!leaders.length) {
    return championship.isOver
      ? displayString('page.championships.viewNoneCounted', { year: championship.year })
      : displayString('page.championships.viewNoneCountedYet', { year: championship.year });
  }
  if (championship.isOver) return null;
  const names = formatAndList(leaders.map((row) => row.squadName), locale);
  const margin = leaders[0]?.leadMargin;
  const lead = leaders.length > 1
    ? displayString('page.championships.viewShareLead', { names })
    // No margin where there is nobody to lead, or only a tie-break between them.
    : margin
      ? displayString('page.championships.viewLeadsBy', { names, points: formatCupPointsCount(margin, locale) })
      : displayString('page.championships.viewLeads', { names });
  const toGo = championship.contestsToGo;
  return toGo ? displayString('page.championships.viewToGo', { lead, count: toGo }) : displayString('page.championships.viewLeadEnd', { lead });
}

/** What narrows a year's contest list: one squad's counted contests, or with a place one cell of its matrix row. */
export type ContestResultFilter = { squadId: string; squadName: string; place: number | null };

/** The Championship page with its contest list narrowed to what one count of the finish matrix counts. */
export function championshipContestsPath(year: { leagueCode: string; year: number }, { place, squadId }: Pick<ContestResultFilter, 'place' | 'squadId'>): string {
  const narrowed = createSearchParams({ squad: squadId, ...(place === null ? {} : { place: String(place) }) });
  return `${pathTo('championship', year)}?${narrowed.toString()}`;
}

/**
 * The contest list's filter from the page's search (`?squad=…&place=…`), so a filtered list can be
 * shared. Only a squad in the standings counts, and a place only within the API's finish matrix.
 */
export function parseContestResultFilter(search: URLSearchParams, standings: ChampionshipStandingRowDto[], matrixPlaces: number): ContestResultFilter | null {
  const squad = standings.find((row) => row.squadId === search.get('squad'));
  if (!squad) return null;
  const place = Number(search.get('place'));
  return { squadId: squad.squadId, squadName: squad.squadName, place: Number.isInteger(place) && place >= 1 && place <= matrixPlaces ? place : null };
}

/** The contest list's heading: the year's contests, a squad's, or those it finished in one place. */
export function describeContestResultFilter(filter: Pick<ContestResultFilter, 'place' | 'squadName'> | null, year: number): string {
  if (filter === null) {
    return displayString('page.championships.viewContestsIn', { year });
  }
  return filter.place === null
    ? displayString('page.championships.viewContestsPlayed', { team: filter.squadName, year })
    : displayString('page.championships.viewContestsFinished', { team: filter.squadName, place: formatOrdinal(filter.place), year });
}

export type ContestResultState = { badge: ContestResultCount | null; note: string };

/** A final contest's line: who won it and how many entries, or why it has no winner; and whether it counted. */
export function describeContestResult(contest: ContestResultSummaryDto, locale: string): ContestResultState {
  const entries = displayString('page.championships.viewEntries', { count: contest.rankedEntryCount });
  const won = displayString('page.championships.viewWonBy', { names: formatAndList(contest.winners.map((winner) => winner.squadName), locale), entries });
  switch (contest.count) {
    case ContestResultCount.COUNTED:
      return { badge: null, note: won };
    case ContestResultCount.NOT_COUNTED:
      return { badge: contest.count, note: won };
    case ContestResultCount.NO_RESULT:
      return { badge: contest.count, note: displayString('page.championships.viewAllCancelled') };
    case ContestResultCount.NOT_IN_CHAMPIONSHIP:
      // Its own page shows the winning boxes.
      return { badge: contest.count, note: entries };
  }
}

/** A year as All years heads it: "2026 so far" while it runs. */
export function historyYearTitle(year: Pick<HistoryYearDto, 'year' | 'isOver'>): string {
  return year.isOver ? String(year.year) : displayString('page.championships.viewSoFar', { year: year.year });
}

/** Who won the year's championship, or leads it while the year runs. */
export function describeHistoryChampions(year: HistoryYearDto, locale: string): string {
  if (!year.champions.length) {
    return displayString('page.championships.viewNoChampionship');
  }
  const names = formatAndList(year.champions.map((squad) => squad.squadName), locale);
  if (!year.isOver) {
    return displayString('page.championships.viewHistoryLead', { names, count: year.champions.length });
  }
  return year.champions.length > 1 ? displayString('page.championships.viewChampions', { names }) : displayString('page.championships.viewChampion', { names });
}

/** A cup's line on All years: its champions once crowned, its leaders while open, or nobody yet. */
export function describeHistoryCup(cup: HistoryCupDto, locale: string): string {
  if (!cup.winners.length) {
    return cup.status === CupStatus.CROWNED ? displayString('page.championships.viewCrowned') : displayString('page.championships.viewNobodyLeads');
  }
  const names = formatAndList(cup.winners.map((squad) => squad.squadName), locale);
  return cup.status === CupStatus.CROWNED ? displayString('page.championships.viewCupWonBy', { names }) : displayString('page.championships.viewHistoryLead', { names, count: cup.winners.length });
}

/** The years All years lists, with the cups the API shows (#2036); a year with no champion and no cup on show is skipped. */
export function historyYearsOnShow(years: HistoryYearDto[]): HistoryYearDto[] {
  return years.filter((year) => year.champions.length > 0 || year.cups.length > 0);
}
