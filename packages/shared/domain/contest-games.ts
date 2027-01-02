/**
 * What the games a contest covers are like (#4623), for its rules sentence: read from the slots it
 * covers, never from its sport or league. The one owner: a saved contest, an offering of one and
 * the emails ask it, and the API sends the answer, so no screen works it out.
 */
import { SeriesFormat } from '@poolmaster/contract';
import type { SlotPeriods } from './slot-periods';

/** The facts of a covered slot its games' own facts are read from. */
export interface GamesSlot {
  seriesFormat: SeriesFormat;
  canEndTied: boolean;
  periods: SlotPeriods | null;
}

/** What a contest's rules sentence says of its games. */
export interface ContestGames {
  /** Whether a match it covers can finish level: in any of its slots, since one is enough for members to need the rule. */
  canEndTied: boolean;
  /** What its games are played in, where every slot it covers agrees; null where they differ or keep no periods. */
  periods: SlotPeriods | null;
}

/**
 * Whether a match of the slot can finish level: its slot says one game can, and a match of more
 * games never ends level as a whole, whatever each of them can do.
 */
export function canMatchEndTied(slot: Pick<GamesSlot, 'seriesFormat' | 'canEndTied'>): boolean {
  return slot.seriesFormat === SeriesFormat.SINGLE_GAME && slot.canEndTied;
}

/** The facts of the games a contest covers, from its covered slots. */
export function contestGamesOf(slots: readonly GamesSlot[]): ContestGames {
  const shared = slots.find(({ periods }) => periods !== null)?.periods ?? null;
  const agree = slots.every(({ periods }) => periods?.unit === shared?.unit && periods?.count === shared?.count);
  return { canEndTied: slots.some(canMatchEndTied), periods: agree ? shared : null };
}
