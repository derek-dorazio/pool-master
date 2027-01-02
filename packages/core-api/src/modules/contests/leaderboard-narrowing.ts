/**
 * The one rule for narrowing a leaderboard's answer to the viewer's entries ("My entries") and to
 * a search (#3173). The kept board is the same for every reader, so the narrowing is applied to
 * a read after the board is found or computed: each entry keeps the place it has on the whole
 * board, and the entries stay in board order.
 */
import type { ContestEntryStandingSummaryDto } from '@poolmaster/shared/dto';

/** What a leaderboard read is narrowed by: the viewer's team for My entries, and a search. */
export interface LeaderboardNarrowing {
  /** The viewer's active team when the read asked for My entries; null when they hold none. Undefined: not asked. */
  mineOf?: string | null;
  /** The search text as asked; blank matches every entry. */
  search?: string;
}

/** What the narrowing reads of a board's row: the entry and its team. */
export type LeaderboardRow = Pick<ContestEntryStandingSummaryDto, 'id' | 'name' | 'squad'>;

/**
 * The board's entries a read answers. My entries keeps the viewer's team's entries, or every entry
 * when none of them is the viewer's, so a filter left on never shows an empty board; the search
 * then keeps the entries whose entry or team name holds its text, ignoring case and outer spaces.
 */
export function narrowedEntries<Entry extends LeaderboardRow>(entries: readonly Entry[], narrowing: LeaderboardNarrowing): Entry[] {
  const mine = narrowing.mineOf === undefined ? [] : entries.filter((entry) => entry.squad.id === narrowing.mineOf);
  const shown = mine.length > 0 ? mine : [...entries];
  const needle = (narrowing.search ?? '').trim().toLowerCase();
  if (needle === '') return shown;
  return shown.filter(({ name, squad }) => name.toLowerCase().includes(needle) || squad.name.toLowerCase().includes(needle));
}

/**
 * The team's entry placed highest on the board, by its id: the first of theirs with a place, as the
 * rows come best first. Null when the team has none placed, or there is no team.
 */
export function bestPlacedEntryId(entries: readonly (LeaderboardRow & Pick<ContestEntryStandingSummaryDto, 'position'>)[], squadId: string | null): string | null {
  if (squadId === null) return null;
  return entries.find(({ squad, position }) => squad.id === squadId && position !== null)?.id ?? null;
}
