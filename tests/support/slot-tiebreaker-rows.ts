import type { PrismaClient } from '@prisma/client';
import { chooseSlotTiebreakerGame } from '@poolmaster/shared/domain';
import { timedPrecisionOf } from '../support/timed-starts';
import { adaptersOver, seedUnit } from './adapters-over';

/**
 * Makes a match written straight to the database its slot's tiebreaker game (#2048), by the rule,
 * as a bracket load leaves it (the match must be its slot's last kickoff): the match's Game 1, made in its round's slot when the
 * fixture made none, named on that slot. For fixtures that build matches row by row rather than
 * through the bracket service, which would queue the rule.
 */
export async function makeSlotTiebreaker(prisma: PrismaClient, sportEventRoundMatchId: string): Promise<string> {
  const match = await prisma.sportEventRoundMatch.findUniqueOrThrow({
    where: { id: sportEventRoundMatchId },
    select: { sportEventId: true, scheduledDate: true, sportEventRound: { select: { sportEventSlotId: true } }, games: { where: { gameNumber: 1 }, select: { id: true } } },
  });
  const gameId = match.games[0]?.id ?? (await prisma.sportEventRoundMatchGame.create({
    data: {
      sportEventId: match.sportEventId,
      sportEventRoundMatchId,
      sportEventSlotId: match.sportEventRound.sportEventSlotId,
      gameNumber: 1,
      scheduledDate: match.scheduledDate, scheduledDatePrecision: timedPrecisionOf(match.scheduledDate),
    },
    select: { id: true },
  })).id;
  // The slot's tiebreaker game is the rule's choice (`chooseSlotTiebreakerGame`), as the bracket load leaves it.
  const slots = adaptersOver(prisma).slotTiebreakers;
  const slot = (await slots.findBySportEvents([match.sportEventId])).find((each) => each.sportEventSlotId === match.sportEventRound.sportEventSlotId);
  const chosen = slot === undefined ? null : chooseSlotTiebreakerGame(slot.games)?.id ?? null;
  if (slot === undefined || chosen !== gameId) throw new Error(`The tiebreaker rule chooses game ${String(chosen)} in this slot, not the match's Game 1 ${gameId}: make it the slot's last kickoff.`);
  const read = { tiebreakerGameId: slot.tiebreakerGameId, chosenAt: slot.chosen?.at ?? null };
  await seedUnit(prisma, async () => slots.saveTiebreakerGames([{ sportEventSlotId: slot.sportEventSlotId, tiebreakerGameId: gameId, chosen: null, read }], async () => []));
  return gameId;
}
