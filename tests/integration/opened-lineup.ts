import type { ContestEntryStandingPicksDto } from '@poolmaster/shared/dto';
import { expect } from '@jest/globals';
import { standingSlotOfEventRow } from '../support/contest-rows';
import { expectEntryStanding } from '../support/registered-schema';
import { getApp, getPrisma } from './helpers';

/**
 * One entry of a lineup contest, its leaderboard row opened on the event (#4096): its place and
 * total in the contest, its result in that event, and its scored picks there.
 */
export async function openedLineup(contestId: string, entryId: string, sportEventId: string, headers: Record<string, string>) {
  const slotId = await standingSlotOfEventRow(getPrisma(), contestId, sportEventId);
  const response = await getApp().inject({ method: 'GET', url: `/api/v1/contests/${contestId}/leaderboard/entries/${entryId}?contestSeasonSlotId=${slotId}`, headers });
  expect([response.statusCode, response.statusCode === 200 ? '' : response.body]).toEqual([200, '']);
  const row = expectEntryStanding(response.json());
  return { ...row, picks: lineupOf(row.picks) };
}

function lineupOf(picks: ContestEntryStandingPicksDto) {
  if (picks.kind !== 'ROSTER') throw new Error(`Expected a lineup, got ${picks.kind} picks`);
  return picks;
}
