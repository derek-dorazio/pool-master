/**
 * Test-only cleanup for a run's seated teams (10h.2c.5): the test seed loader seats each seated
 * postseason's teams on their Season bracket seats, and a seat keeps its Season team from being
 * deleted with its participant, so a run frees the seats of the participants it deletes first.
 */
import type { PrismaClient } from '@prisma/client';

/** Deletes `participantIds`, or only those no event's field still holds when `unfieldedOnly`, freeing any Season seat each holds. */
export async function deleteRunParticipants(db: PrismaClient, participantIds: readonly string[], { unfieldedOnly }: { unfieldedOnly: boolean }): Promise<void> {
  if (participantIds.length === 0) return;
  const gone = await db.sportLeagueParticipant.findMany({
    where: { id: { in: [...participantIds] }, ...(unfieldedOnly ? { sportEventParticipants: { none: {} } } : {}) },
    select: { id: true },
  });
  const ids = gone.map((row) => row.id);
  if (ids.length === 0) return;
  await db.sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { seasonTeam: { participantId: { in: ids } } }, data: { seasonTeamId: null } });
  // A participant loaded with a feed id (#2031) keeps its provider mapping, which restricts its delete.
  await db.sportLeagueParticipantProviderMapping.deleteMany({ where: { participantId: { in: ids } } });
  await db.sportLeagueParticipant.deleteMany({ where: { id: { in: ids } } });
}
