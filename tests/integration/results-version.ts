/**
 * An event's results version as stored (#3113): a test of a results writer reads it before and
 * after the write to show the write gave the event a new one, or none.
 */
import { getPrisma } from './helpers';

export async function resultsVersionOf(sportEventId: string): Promise<number> {
  return (await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { resultsVersion: true } })).resultsVersion;
}

/** The given events' versions now; the function answers how far each has moved since. */
export async function resultsVersionsSince(sportEventIds: readonly string[]): Promise<() => Promise<number[]>> {
  const before = await Promise.all(sportEventIds.map(resultsVersionOf));
  return async () => (await Promise.all(sportEventIds.map(resultsVersionOf))).map((version, index) => version - (before[index] ?? 0));
}
