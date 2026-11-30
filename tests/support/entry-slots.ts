import { getContest } from '@poolmaster/shared/generated/hey-api';
import type { Client } from '@poolmaster/shared/generated/hey-api/client';
import { expectDefined } from './expect-defined';

/** What a contest read gives of each event it covers: the event and the entry slot its picks sit on. */
interface ContestEventsRead {
  sportEvents: ReadonlyArray<{ sportEventId: string; entrySlotId: string | null }>;
}

/**
 * The covered slot an entry picks and submits the event on (#2016), as the API's contest read
 * names it (`entrySlotId`): what the game-picks and submit routes take in their path.
 */
export function entrySlotIdOf(contest: ContestEventsRead, sportEventId: string): string {
  return expectDefined(
    contest.sportEvents.find((event) => event.sportEventId === sportEventId)?.entrySlotId,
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
  const read = await getContest({ client, path: { contestId } });
  const { contest } = expectDefined(read.data, `contest ${contestId} (${JSON.stringify(read.error)})`);
  return entrySlotIdOf(contest, sportEventId);
}
