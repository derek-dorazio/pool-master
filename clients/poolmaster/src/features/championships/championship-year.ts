import { slotLabel, displayString } from '@poolmaster/contract/display-strings';
import type { ChampionshipCalendarResponse } from '@/lib/api';
import { formatAndList, type DisplayPreferences, formatDateDisplay, formatDayDisplay } from '@/features/shared/ui';
import { buildLeagueChampionshipsPath, buildLeaguePointsRaceIndexPath, buildLeagueTeamYearIndexPath, buildLeagueTrophyCasePath } from '@/features/leagues/league-routing';

/** A year from the route, such as "2026"; null for anything else. */
export function parseChampionshipYearParam(value: string | undefined): number | null {
  return value && /^\d{4}$/.test(value) ? Number(value) : null;
}

/** Whether the league has closed the year (#2021), as the calendar says; a year it has nothing in is open. */
export function isChampionshipYearClosed(calendar: ChampionshipCalendarResponse | undefined, year: number): boolean {
  return calendar?.years.some((row) => row.championshipYear === year && row.isClosed) ?? false;
}

/** Every year of the league's calendar, newest first: what the year pickers list, whatever the league's plan. */
export function championshipYears(calendar: ChampionshipCalendarResponse | undefined): number[] {
  return (calendar?.years ?? []).map((row) => row.championshipYear);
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

/** The Championships tabs that read one year, which the season picker moves between years; All years is the other one. */
export type ChampionshipsYearTab = 'championship' | 'trophies' | 'race' | 'teams';

/** Where each year-based tab opens for a year. */
export function championshipsYearTabPaths(leagueCode: string, year: number): Record<ChampionshipsYearTab, string> {
  return {
    championship: buildLeagueChampionshipsPath(leagueCode, year),
    trophies: buildLeagueTrophyCasePath(leagueCode, year),
    race: buildLeaguePointsRaceIndexPath(leagueCode, year),
    teams: buildLeagueTeamYearIndexPath(leagueCode, year),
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
      const at = slot.endsAt ?? slot.startsAt;
      if (at === null) return slotLabel(slot);
      const date = slot.lastDay === null ? formatDateDisplay(at, preferences) : formatDayDisplay(slot.lastDay, preferences);
      return displayString('page.championships.yearSlotDate', { slot: slotLabel(slot), date });
    });
    return displayString('page.championships.yearClosesAfter', { year, slots: formatAndList(slots, preferences.locale) });
  }
  const contests = row.unfinishedContests.map((contest) => contest.name);
  if (contests.length) {
    return displayString('page.championships.yearClosesWhen', { year, contests: formatAndList(contests, preferences.locale), count: contests.length });
  }
  // Everything is played and final: the year waits only on its league's stat correction window.
  if (row.settlesAt === null) return null;
  return displayString('page.championships.yearClosesOn', { year, date: formatDateDisplay(row.settlesAt, preferences) });
}
