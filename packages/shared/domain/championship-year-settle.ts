/**
 * When a championship year settles (#2666): the latest end of its real Season slots, each plus
 * its provider league's stat correction window, so no result or stat can still change after it.
 * Nothing stores the date; the hourly year check and the root admin screens both read it from here.
 */

import { HOUR_MS } from './durations';

/**
 * What one championship year's check found and did (#2666). Never sent: it is the check job's own
 * answer, so it is not in the contract.
 */
export const YearCheckOutcome = {
  NOT_DUE: 'NOT_DUE',
  WAITING_ON_CONTESTS: 'WAITING_ON_CONTESTS',
  CLOSING_LEAGUES: 'CLOSING_LEAGUES',
  SETTLED: 'SETTLED',
} as const;
export type YearCheckOutcome = (typeof YearCheckOutcome)[keyof typeof YearCheckOutcome];

/** One Season of the year: its real (non-test) slots, as one grouped read gives them. */
export interface ChampionshipYearSeasonSlots {
  /** Its real slots. */
  slotCount: number;
  /** Its real slots with an end date. */
  datedSlotCount: number;
  /** The latest end among them; null when none has one. */
  latestEndsAt: Date | null;
  /**
   * Its sport league's provider league's `statCorrectionHours`: how long after a game its stats
   * may still be corrected. 0 for a sport league no provider syncs.
   */
  statCorrectionHours: number;
}

/**
 * The year's settle date: the latest (slot end + its provider league's stat correction hours)
 * over every Season of the year. Null while the year cannot have one yet: a real slot with no end
 * date (a round not yet scheduled) keeps the year open, and so does a year with no real slot.
 */
export function championshipYearSettlesAt(seasons: readonly ChampionshipYearSeasonSlots[]): Date | null {
  let settlesAt: number | null = null;
  for (const season of seasons) {
    if (season.slotCount === 0) continue;
    if (season.datedSlotCount < season.slotCount || season.latestEndsAt === null) return null;
    const end = season.latestEndsAt.getTime() + season.statCorrectionHours * HOUR_MS;
    if (settlesAt === null || end > settlesAt) settlesAt = end;
  }
  return settlesAt === null ? null : new Date(settlesAt);
}
