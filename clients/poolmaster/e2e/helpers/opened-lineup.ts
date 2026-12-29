import { expect, type APIRequestContext } from '@playwright/test';

/** One pick of an opened lineup, as the leaderboard scores it. */
export interface OpenedPick {
  pickId: string;
  sportEventParticipantId: string;
  isDropped: boolean;
  /** Its score as shown ("-4", "25"); null while unscored. */
  totalText: string | null;
}

/** An entry's leaderboard row with its picks, which the API answers only once the row is opened. */
export interface OpenedLineup {
  position: number | null;
  displayPosition: string | null;
  totalText: string | null;
  picks: OpenedPick[];
}

/** Opens an entry's row in the contest's one event, as the page does, for the signed-in user. */
export async function readOpenedLineup(request: APIRequestContext, contestId: string, entryId: string): Promise<OpenedLineup> {
  const contestRead = await request.get(`/api/v1/contests/${contestId}`);
  expect(contestRead.ok(), `GET the contest answered ${contestRead.status()}`).toBe(true);
  const { contest } = (await contestRead.json()) as { contest: { coveredSlots: { contestSeasonSlotId: string }[] } };
  const slotId = contest.coveredSlots.at(0)?.contestSeasonSlotId;
  if (slotId === undefined) throw new Error(`contest ${contestId} covers no slot`);
  const response = await request.get(`/api/v1/contests/${contestId}/leaderboard/entries/${entryId}?contestSeasonSlotId=${slotId}`);
  expect(response.ok(), `GET the entry's opened row answered ${response.status()}`).toBe(true);
  const { picks, ...row } = (await response.json()) as Omit<OpenedLineup, 'picks'> & { picks: { picks: OpenedPick[] } };
  return { ...row, picks: picks.picks };
}
