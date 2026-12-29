/** Prisma adapter for PickedPlayReader (#3995): the matches and field rows contest picks name. */

import type { PickedFieldRowFacts, PickedMatchSides, PickedMatchWeek, PickedPlayReader } from '@poolmaster/shared/db';
import type { ClientFor } from '../composition/model-owners';

export class PrismaPickedPlayReader implements PickedPlayReader {
  constructor(private readonly prisma: ClientFor<'events'>) {}

  async findMatchWeeks(sportEventRoundMatchIds: readonly string[]): Promise<PickedMatchWeek[]> {
    if (sportEventRoundMatchIds.length === 0) return [];
    const matches = await this.prisma.sportEventRoundMatch.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...new Set(sportEventRoundMatchIds)] } },
      select: {
        id: true,
        sportEventId: true,
        sportEventRound: { select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } },
        sides: { select: { sportEventParticipant: { select: { id: true, sportEventId: true, participantId: true } } } },
      },
    });
    return matches.map(({ id, sportEventId, sportEventRound, sides }) => ({
      sportEventRoundMatchId: id,
      sportEventId,
      seasonSlotId: sportEventRound.eventSlot.sportLeagueSeasonCompetitionSlotId,
      fieldRows: sides.flatMap((side) => side.sportEventParticipant ?? []),
    }));
  }

  async findMatchSides(sportEventRoundMatchIds: readonly string[]): Promise<PickedMatchSides[]> {
    if (sportEventRoundMatchIds.length === 0) return [];
    const matches = await this.prisma.sportEventRoundMatch.findMany({
      relationLoadStrategy: 'join',
      where: { id: { in: [...new Set(sportEventRoundMatchIds)] } },
      select: { id: true, matchNumber: true, sportEventRound: { select: { roundNumber: true } }, sides: { select: { id: true, sideNumber: true } } },
    });
    return matches.map(({ id, matchNumber, sportEventRound, sides }) => ({ sportEventRoundMatchId: id, roundNumber: sportEventRound.roundNumber, matchNumber, sides }));
  }

  async findFieldRows(sportEventParticipantIds: readonly string[]): Promise<PickedFieldRowFacts[]> {
    if (sportEventParticipantIds.length === 0) return [];
    return this.prisma.sportEventParticipant.findMany({
      where: { id: { in: [...new Set(sportEventParticipantIds)] } },
      select: { id: true, sportEventId: true, participantId: true },
    });
  }

  async findFieldRowsOf(participantIds: readonly string[], sportEventIds: readonly string[]): Promise<PickedFieldRowFacts[]> {
    if (participantIds.length === 0 || sportEventIds.length === 0) return [];
    return this.prisma.sportEventParticipant.findMany({
      where: { participantId: { in: [...new Set(participantIds)] }, sportEventId: { in: [...new Set(sportEventIds)] } },
      select: { id: true, sportEventId: true, participantId: true },
    });
  }
}
