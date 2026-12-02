import { expect, type APIRequestContext } from '@playwright/test';

/**
 * The covered slot an entry picks and submits an event of its contest on (#2016), as the contest
 * read names it on its covered slots (`entrySlotId`): what the submit and game-picks routes take in their path.
 */
export async function entrySlotIdOf(request: APIRequestContext, contestId: string, sportEventId: string): Promise<string> {
  const response = await request.get(`/api/v1/contests/${contestId}`);
  expect(response.ok(), `read contest ${contestId} answered ${response.status()}`).toBe(true);
  const { contest } = await response.json() as { contest: { coveredSlots: Array<{ sportEventId: string | null; entrySlotId: string | null }> } };
  const entrySlotId = contest.coveredSlots.find((slot) => slot.sportEventId === sportEventId)?.entrySlotId ?? null;
  if (entrySlotId === null) throw new Error(`contest ${contestId} names no entry slot for event ${sportEventId}`);
  return entrySlotId;
}

/** The base of an entry's routes on its entry slot for one event of the contest (#2016). */
export async function entrySlotRoute(request: APIRequestContext, contestId: string, entryId: string, sportEventId: string): Promise<string> {
  return `/api/v1/selections/${contestId}/entries/${entryId}/slots/${await entrySlotIdOf(request, contestId, sportEventId)}`;
}
