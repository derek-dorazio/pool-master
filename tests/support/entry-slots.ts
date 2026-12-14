import { getContest } from '@poolmaster/shared/generated/hey-api';
import type { Client } from '@poolmaster/shared/generated/hey-api/client';
import { expectDefined } from './expect-defined';

/** What a contest read gives of each slot it covers: the event that plays it and the entry slot its picks sit on. */
interface ContestEventsRead {
  coveredSlots: ReadonlyArray<{ sportEventId: string | null; entrySlotId: string }>;
}

/**
 * The covered slot an entry picks and submits the event on (#2016), as the API's contest read
 * names it on the event's covered slot (`entrySlotId`, 18.A0): what the game-picks and submit
 * routes take in their path. For an event of several weeks it is its first week's; a test of a
 * later week reads that week's covered slot itself.
 */
export function entrySlotIdOf(contest: ContestEventsRead, sportEventId: string): string {
  return expectDefined(
    contest.coveredSlots.find((slot) => slot.sportEventId === sportEventId)?.entrySlotId,
    `the contest's entry slot for event ${sportEventId}`,
  );
}

/**
 * The submit and game-picks routes' path for an entry's picks in one event of its contest (#2016):
 * the contest read as its entrant sees it names the event's entry slot.
 */
export async function entrySlotPath(client: Client, contestId: string, entryId: string, sportEventId: string) {
  return { contestId, entryId, contestSeasonSlotId: await readEntrySlotId(client, contestId, sportEventId) };
}

/** The event's entry slot, read from the contest as the client sees it (#2016). */
export async function readEntrySlotId(client: Client, contestId: string, sportEventId: string): Promise<string> {
  const read = await getContest({ throwOnError: false, client, path: { contestId } });
  const { contest } = expectDefined(read.data, `contest ${contestId} (${JSON.stringify(read.error)})`);
  return entrySlotIdOf(contest, sportEventId);
}
