/**
 * A league's championship calendar (#2021): its championship years, open or closed, the year it is
 * in now and what still holds each open year open. Read from its contests, its closed years and
 * the sport leagues' Seasons, never from the clock, so every screen names the same year.
 */
import { ContestStatus, type LeaguePhase, StartPrecision } from '@poolmaster/contract';
import type { SportLeagueSeasonSlot } from './sport-league-seasons';
import { compareInPlayOrder } from './play-order';

/** A Season slot of a championship year still to finish, where its Season plays it. */
export interface UnfinishedYearSlot extends Pick<SportLeagueSeasonSlot, 'id' | 'key' | 'slotKind' | 'weekNumber' | 'name' | 'startsAt' | 'endsAt' | 'isTestData' | 'label'> {
  championshipYear: number;
  sportLeagueId: string;
  /** What screens call the sport league, such as "NFL". */
  sportLeagueName: string;
  phase: LeaguePhase;
  /**
   * The calendar day it is played until ("2026-02-08"), when its dates state that day alone
   * (`closingDayOf`): shown as that day in every time zone. Null when they state a time, or nothing.
   */
  lastDay: string | null;
  /** Its competition's place in the phase. */
  competitionOrderIndex: number;
}

/** A contest of the year not yet final, named as screens name it. */
export interface UnfinishedYearContest {
  id: string;
  name: string;
}

/** A counted contest of the league not yet final, with its year and status. */
export interface UnfinishedContest extends UnfinishedYearContest {
  championshipYear: number;
  status: ContestStatus;
}

/** One year of the calendar. */
export interface ChampionshipCalendarYear {
  championshipYear: number;
  /** Closed for good: every contest in it final and every Season slot of it finished. */
  isClosed: boolean;
  /**
   * Each sport league's last slot of the year still to finish, the one whose end closes the year
   * once its contests are final: earliest date first, an undated slot last. Empty once closed.
   */
  closesAfter: UnfinishedYearSlot[];
  /** Its contests not yet final; empty once closed. */
  unfinishedContests: UnfinishedYearContest[];
}

export interface ChampionshipCalendar {
  /**
   * The year the league is in now: the earliest open year with a live contest, else its earliest
   * open year, else the earliest year of a sport league's current Season it has not closed. Null
   * only when none of those exists.
   */
  currentYear: number | null;
  /** Every year with a counted contest, every closed year and the current year, newest first. */
  years: ChampionshipCalendarYear[];
}

export interface ChampionshipCalendarInput {
  /** The years not closed that the league has a counted contest in. */
  openContestYears: readonly number[];
  /** Those years' counted contests not yet final, oldest first. */
  unfinishedContests: readonly UnfinishedContest[];
  closedYears: readonly number[];
  /** The unfinished slots of the league's open years, in the sport leagues of their contests: of each Season, only those that can be its last in play. */
  unfinishedSlots: readonly UnfinishedYearSlot[];
  /** The championship year of each sport league's current Season. */
  currentSeasonYears: readonly number[];
}

/** What the year a league is in now is worked out from. */
export interface CurrentChampionshipYearInput extends Pick<ChampionshipCalendarInput, 'openContestYears' | 'closedYears' | 'currentSeasonYears'> {
  /** The open years with a live contest. */
  liveContestYears: readonly number[];
}

const earliest = (years: readonly number[]): number | null => (years.length === 0 ? null : Math.min(...years));

/** The year the league is in now, as `ChampionshipCalendar.currentYear` states it: the one computation, for the calendar and the current year's own read. */
export function currentChampionshipYear({ openContestYears, liveContestYears, closedYears, currentSeasonYears }: CurrentChampionshipYearInput): number | null {
  // A live contest of a closed year never makes it the current one.
  return earliest(liveContestYears.filter((year) => openContestYears.includes(year)))
    ?? earliest(openContestYears)
    ?? earliest(currentSeasonYears.filter((year) => !closedYears.includes(year)));
}

/**
 * The day a slot is played until when that is all its dates state: its end's day, or with no end
 * its start's. A day-only date is stored at 00:00 UTC of its day, so the UTC day is the one stated.
 */
export function closingDayOf(slot: Pick<SportLeagueSeasonSlot, 'startsAt' | 'startsAtPrecision' | 'endsAt' | 'endsAtPrecision'>): string | null {
  return slot.endsAt === null ? statedDayOf(slot.startsAt, slot.startsAtPrecision) : statedDayOf(slot.endsAt, slot.endsAtPrecision);
}

/** The calendar day a date states when it states that alone; null when it states a time, or there is none. */
export function statedDayOf(date: Date | null, precision: StartPrecision | null): string | null {
  return date === null || precision !== StartPrecision.DATE ? null : date.toISOString().slice(0, 10);
}

const slotDate = (slot: UnfinishedYearSlot): number => (slot.endsAt ?? slot.startsAt)?.getTime() ?? Number.MAX_SAFE_INTEGER;

/** Each sport league's last slot still to finish in the year, earliest date first, then by sport league name. */
function lastSlots(slots: readonly UnfinishedYearSlot[]): UnfinishedYearSlot[] {
  const lastBySportLeague = new Map<string, UnfinishedYearSlot>();
  for (const slot of slots) {
    const last = lastBySportLeague.get(slot.sportLeagueId);
    if (last === undefined || compareInPlayOrder(slot, last) > 0) lastBySportLeague.set(slot.sportLeagueId, slot);
  }
  return [...lastBySportLeague.values()]
    .sort((left, right) => slotDate(left) - slotDate(right) || left.sportLeagueName.localeCompare(right.sportLeagueName));
}

/**
 * A league's championship calendar from its contests, closed years and Seasons; the one
 * computation.
 */
export function championshipCalendar(input: ChampionshipCalendarInput): ChampionshipCalendar {
  const closed = new Set(input.closedYears);
  const currentYear = currentChampionshipYear({
    ...input,
    liveContestYears: input.unfinishedContests.filter((contest) => contest.status === ContestStatus.ACTIVE).map((contest) => contest.championshipYear),
  });
  const yearNumbers = [...new Set([
    ...input.openContestYears,
    ...input.closedYears,
    ...(currentYear === null ? [] : [currentYear]),
  ])].sort((left, right) => right - left);
  return {
    currentYear,
    years: yearNumbers.map((championshipYear) => {
      const isClosed = closed.has(championshipYear);
      return {
        championshipYear,
        isClosed,
        closesAfter: isClosed ? [] : lastSlots(input.unfinishedSlots.filter((slot) => slot.championshipYear === championshipYear)),
        unfinishedContests: isClosed ? [] : input.unfinishedContests
          .filter((contest) => contest.championshipYear === championshipYear)
          .map((contest) => ({ id: contest.id, name: contest.name })),
      };
    }),
  };
}
