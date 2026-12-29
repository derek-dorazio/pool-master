import { getContest, getContestEntryStanding, getContestLeaderboard, type Client } from '@poolmaster/contract/sdk';
import { LeaderboardKind } from '@poolmaster/shared/domain';
import type { ContestEntryStandingDetailDto, ContestEntryStandingPicksDto } from '@poolmaster/shared/dto';
import { expectDefined } from './expect-defined';
import { expectEntryStanding } from './registered-schema';

/** A lineup contest's picks in an opened row (#4097); another contest type's fail the test. */
export function lineupPicksOf({ picks }: Pick<ContestEntryStandingDetailDto, 'picks'>): Extract<ContestEntryStandingPicksDto, { kind: typeof LeaderboardKind.ROSTER }> {
  if (picks.kind !== LeaderboardKind.ROSTER) throw new Error(`Expected a lineup, got ${picks.kind} picks`);
  return picks;
}

/**
 * A lineup contest's leaderboard with every row opened, as a member who opens each one reads it:
 * the board's rows carry no picks, so each entry's come from its own read, on the event asked for
 * or the one the board shows.
 */
export async function openedLineupBoard(client: Client, contestId: string, sportEventId?: string) {
  const board = (await getContestLeaderboard({ throwOnError: true, client, path: { contestId }, query: { sportEventId } })).data;
  const { contest } = (await getContest({ throwOnError: true, client, path: { contestId } })).data;
  const { contestSeasonSlotId } = expectDefined(contest.coveredSlots.find((slot) => slot.sportEventId === board.sportEventId), 'the covered slot of the event shown');
  const entries = [];
  for (const row of board.entries) {
    const opened = expectEntryStanding((await getContestEntryStanding({ throwOnError: true, client, path: { contestId, entryId: row.id }, query: { contestSeasonSlotId } })).data);
    entries.push({ ...row, slotResult: opened.slotResult, lineup: lineupPicksOf(opened) });
  }
  return { ...board, entries };
}
