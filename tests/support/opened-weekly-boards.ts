import { getContestEntryStanding, getPickEmLeaderboard, getSurvivorLeaderboard, type Client } from '@poolmaster/contract/sdk';
import { LeaderboardKind } from '@poolmaster/shared/domain';
import type { ContestEntryStandingDetailDto, ContestEntryStandingPicksDto, ContestEntryStandingSummaryDto } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from './expect-matches-schema';
import { expectEntryStanding, pickEmLeaderboardSchema, survivorLeaderboardSchema } from './registered-schema';

/** A pick'em entry's picks in an opened row (#4097); another contest type's fail the test. */
export function pickEmPicksOf({ picks }: Pick<ContestEntryStandingDetailDto, 'picks'>): Extract<ContestEntryStandingPicksDto, { kind: typeof LeaderboardKind.PICK_EM }> {
  if (picks.kind !== LeaderboardKind.PICK_EM) throw new Error(`Expected a pick'em week, got ${picks.kind} picks`);
  return picks;
}

/** One survivor week of an opened row (#4097); another contest type's fail the test. */
function survivorPicksOf({ picks }: Pick<ContestEntryStandingDetailDto, 'picks'>): Extract<ContestEntryStandingPicksDto, { kind: typeof LeaderboardKind.SURVIVOR }> {
  if (picks.kind !== LeaderboardKind.SURVIVOR) throw new Error(`Expected a survivor week, got ${picks.kind} picks`);
  return picks;
}

/** What a survivor's board row says of its season (#4097); another contest type's fails the test. */
export function survivorStandingOf({ standing }: Pick<ContestEntryStandingSummaryDto, 'standing'>): Extract<ContestEntryStandingSummaryDto['standing'], { kind: typeof LeaderboardKind.SURVIVOR }> {
  if (standing.kind !== LeaderboardKind.SURVIVOR) throw new Error(`Expected a survivor standing, got ${standing.kind}`);
  return standing;
}

/** One entry's row opened on each of its board's weeks. */
async function openedWeeks(client: Client, contestId: string, entryId: string, weeks: ReadonlyArray<{ contestSeasonSlotId: string }>) {
  const opened = [];
  for (const { contestSeasonSlotId } of weeks) {
    opened.push({
      contestSeasonSlotId,
      row: expectEntryStanding((await getContestEntryStanding({ throwOnError: true, client, path: { contestId, entryId }, query: { contestSeasonSlotId } })).data),
    });
  }
  return opened;
}

/**
 * A pick'em contest's leaderboard with every row opened on every week, as a member who opens each
 * one reads it: the board's rows carry no week and no pick, so each comes from its own read.
 */
export async function openedPickEmBoard(client: Client, contestId: string) {
  const board = expectMatchesSchema(pickEmLeaderboardSchema, (await getPickEmLeaderboard({ throwOnError: true, client, path: { contestId } })).data);
  const entries = [];
  for (const row of board.entries) {
    const opened = await openedWeeks(client, contestId, row.id, board.weeks);
    entries.push({ ...row, weeks: opened.map(({ contestSeasonSlotId, row: { slotResult, picks } }) => ({ contestSeasonSlotId, slotResult, picks: pickEmPicksOf({ picks }).picks })) });
  }
  return { ...board, entries };
}

/** A survivor contest's leaderboard with every row opened on every week, the same way: each row's season, and how each week went. */
export async function openedSurvivorBoard(client: Client, contestId: string) {
  const board = expectMatchesSchema(survivorLeaderboardSchema, (await getSurvivorLeaderboard({ throwOnError: true, client, path: { contestId } })).data);
  const entries = [];
  for (const { standing, ...row } of board.entries) {
    const opened = await openedWeeks(client, contestId, row.id, board.weeks);
    entries.push({
      ...row, ...survivorStandingOf({ standing }),
      weeks: opened.map(({ contestSeasonSlotId, row: { picks } }) => ({ contestSeasonSlotId, outcome: survivorPicksOf({ picks }).outcome })),
    });
  }
  return { ...board, entries };
}
