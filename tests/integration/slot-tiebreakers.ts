import { chooseSlotTiebreakerGame } from '@poolmaster/shared/domain';
import { getAppPrisma, integrationAdapters } from './helpers';

/**
 * Names each slot's tiebreaker game of an event by the rule (#2048), as the job a bracket load
 * queues leaves it, for fixtures that write an event's matches through the repository rather
 * than the bracket service. Writes no job, so a test that counts jobs sees only its own.
 */
export async function applySlotTiebreakerRule(sportEventId: string): Promise<void> {
  const slots = integrationAdapters(getAppPrisma()).slotTiebreakers;
  const writes = (await slots.findBySportEvents([sportEventId]))
    .map((slot) => ({
      sportEventSlotId: slot.sportEventSlotId,
      tiebreakerGameId: chooseSlotTiebreakerGame(slot.games)?.id ?? null,
      chosen: null,
      read: { tiebreakerGameId: slot.tiebreakerGameId, chosenAt: slot.chosen?.at ?? null },
    }));
  await slots.saveTiebreakerGames(writes, async () => []);
}
