import { expect, type APIRequestContext, type Page } from '@playwright/test';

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

/** The lowest tiebreaker guess an entry's picks room takes, as the box takes it typed: for a step that needs any valid guess. */
export async function lowestTiebreaker(request: APIRequestContext, contestId: string, entryId: string): Promise<string> {
  const response = await request.get(`/api/v1/selections/${contestId}?entryId=${entryId}`);
  expect(response.ok(), `GET the picks room of contest ${contestId} answered ${response.status()}`).toBe(true);
  const { tiebreaker } = await response.json() as { tiebreaker: { min: number } | null };
  if (tiebreaker === null) throw new Error(`contest ${contestId} asks for no tiebreaker`);
  return String(tiebreaker.min);
}

/**
 * Opens every tier of a lineup that is still folded. Tiers start folded behind their name and
 * progress, so a journey opens them before it reads or presses a row; a lineup under a salary cap
 * is one open list, and this does nothing there.
 */
export async function openLineupTiers(page: Page): Promise<void> {
  const folded = page.locator('[data-testid^="contest-entry-group-"][data-testid$="-toggle"][aria-expanded="false"]');
  while (await folded.count() > 0) await folded.first().click();
}
