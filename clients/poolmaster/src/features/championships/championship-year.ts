import { slotLabel, displayString } from '@poolmaster/shared/display-strings';
import type { ChampionshipCalendarResponse } from '@/lib/api';
import { type DisplayPreferences, formatDateDisplay } from '@/features/shared/ui';
import { joinNames } from './cup-view';
import { buildLeagueChampionshipsPath, buildLeaguePointsRaceIndexPath, buildLeagueTrophyCasePath } from '@/features/leagues/league-routing';

/** A year from the route, such as "2026"; null for anything else. */
export function parseChampionshipYearParam(value: string | undefined): number | null {
  return value && /^\d{4}$/.test(value) ? Number(value) : null;
}

/**
 * The years the Championships page offers, newest first: every championship year and cup season
 * the league has, and the calendar's years (#2021), which always hold the current year, so a
 * league with nothing counted yet still opens it.
 */
export function championshipYearsOffered(championshipYears: readonly number[], cupSeasons: readonly number[], calendarYears: readonly number[]): number[] {
  return [...new Set([...calendarYears, ...championshipYears, ...cupSeasons])].sort((left, right) => right - left);
}

/** Whether the league has closed the year (#2021), as the calendar says; a year it has nothing in is open. */
export function isChampionshipYearClosed(calendar: ChampionshipCalendarResponse | undefined, year: number): boolean {
  return calendar?.years.some((row) => row.championshipYear === year && row.isClosed) ?? false;
}

/** The calendar's open years (#2021), which the year picker marks Open. */
export function openChampionshipYears(calendar: ChampionshipCalendarResponse | undefined): number[] {
  return (calendar?.years ?? []).filter((row) => !row.isClosed).map((row) => row.championshipYear);
}

/** The fact line naming the championship a contest counts toward (#2021): its Season's year, never the clock's. */
export function describeCountsToward(championshipYear: number): string {
  return displayString('page.championships.yearCountsToward', { year: championshipYear });
}

/** The year's title: the race while it is open, its championships once the league has closed it. */
export function championshipsTitle(year: number, isClosed: boolean) {
  return isClosed ? displayString('page.championships.yearChampionships', { year }) : displayString('page.championships.yearRace', { year });
}

/** The Championships tabs that read one year, which the season picker moves between years; All years is the fourth. */
export type ChampionshipsYearTab = 'championship' | 'trophies' | 'race';

/** Where each year-based tab opens for a year. */
export function championshipsYearTabPaths(leagueCode: string, year: number): Record<ChampionshipsYearTab, string> {
  return {
    championship: buildLeagueChampionshipsPath(leagueCode, year),
    trophies: buildLeagueTrophyCasePath(leagueCode, year),
    race: buildLeaguePointsRaceIndexPath(leagueCode, year),
  };
}

/**
 * What still holds an open year open (#2021), from the calendar: "2025 closes after Super Bowl
 * (2/8/2026)", or with no slot left to play, the contests it waits on ("2025 closes when Playoff
 * pool goes final"), or with nothing left to play or settle, its settle date (#2666), the date the
 * API works out. Null for a closed year, and for one with nothing holding it.
 */
export function describeYearClose(calendar: ChampionshipCalendarResponse | undefined, year: number, preferences: DisplayPreferences): string | null {
  const row = calendar?.years.find((candidate) => candidate.championshipYear === year);
  if (!row || row.isClosed) return null;
  if (row.closesAfter.length) {
    const slots = row.closesAfter.map((slot) => {
      const date = slot.endsAt ?? slot.startsAt;
      return date === null ? slotLabel(slot) : displayString('page.championships.yearSlotDate', { slot: slotLabel(slot), date: formatDateDisplay(date, preferences) });
    });
    return displayString('page.championships.yearClosesAfter', { year, slots: joinNames(slots) });
  }
  const contests = row.unfinishedContests.map((contest) => contest.name);
  if (contests.length) {
    return displayString('page.championships.yearClosesWhen', { year, contests: joinNames(contests), count: contests.length });
  }
  // Everything is played and final: the year waits only on its league's stat correction window.
  if (row.settlesAt === null) return null;
  return displayString('page.championships.yearClosesOn', { year, date: formatDateDisplay(row.settlesAt, preferences) });
}
