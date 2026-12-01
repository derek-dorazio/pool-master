/**
 * Prisma adapter for a postseason event's bracket seats (#2182): the event's rounds with their
 * Season slots' seats, its competition's seed groups and its field teams' Season conferences, in a
 * fixed number of statements however many rounds and seats it has; and the write that sets seats'
 * teams.
 */

import type { PrismaClient } from '@prisma/client';
import type { BracketSeatRepository, BracketSeatTeam, FieldSeed, EventBracketSeats } from '@poolmaster/shared/db';

export class PrismaBracketSeatRepository implements BracketSeatRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findForEvent(sportEventId: string): Promise<EventBracketSeats | null> {
    const event = await this.prisma.sportEvent.findUnique({
      where: { id: sportEventId },
      select: {
        sportLeagueSeasonId: true,
        roundSchedule: {
          orderBy: { roundNumber: 'asc' },
          select: {
            roundNumber: true,
            eventSlot: {
              select: {
                seasonSlot: {
                  select: {
                    id: true,
                    pairing: true,
                    definition: { select: { slotKind: true, sportLeagueCompetitionId: true } },
                    bracketSeats: { select: { id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true, participantId: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (event === null) return null;
    const slots = event.roundSchedule.map((round) => ({ roundNumber: round.roundNumber, slot: round.eventSlot.seasonSlot }));
    if (!slots.some(({ slot }) => slot.bracketSeats.length > 0)) return null;
    const competitionIds = [...new Set(slots.map(({ slot }) => slot.definition.sportLeagueCompetitionId))];
    const [seedGroups, teamConferences] = await Promise.all([
      this.prisma.sportLeagueCompetitionSeedGroup.findMany({
        where: { sportLeagueCompetitionId: { in: competitionIds } },
        orderBy: [{ sportLeagueCompetitionId: 'asc' }, { orderIndex: 'asc' }],
        select: { id: true, name: true, conferenceId: true },
      }),
      this.prisma.sportLeagueSeasonTeamConference.findMany({
        where: { sportLeagueSeasonId: event.sportLeagueSeasonId, team: { sportEventParticipants: { some: { sportEventId } } } },
        select: { participantId: true, conferenceId: true },
      }),
    ]);
    return {
      rounds: slots.map(({ roundNumber, slot }) => ({ roundNumber, seasonSlotId: slot.id, slotKind: slot.definition.slotKind, pairing: slot.pairing })),
      seats: slots.flatMap(({ slot }) => slot.bracketSeats.map(({ id, ...seat }) => ({ ...seat, seatId: id, slotId: slot.id }))),
      seedGroups,
      teamConferences,
    };
  }

  async setTeams(teams: readonly BracketSeatTeam[], seeds: readonly FieldSeed[] = []): Promise<void> {
    if (teams.length === 0 && seeds.length === 0) return;
    // A seat's team is unique on its Season slot, so a swap of two teams clears both before setting either.
    await this.prisma.$transaction([
      ...(teams.length === 0 ? [] : [this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { id: { in: teams.map((team) => team.seatId) } }, data: { participantId: null } })]),
      // poolmaster-allow-query-in-loop: one update per seat whose team changes, a few at most per sync
      ...teams.flatMap((team) => (team.participantId === null ? [] : [this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.update({ where: { id: team.seatId }, data: { participantId: team.participantId } })])),
      // poolmaster-allow-query-in-loop: one update per distinct seed, a bracket's seeds at most
      ...[...new Set(seeds.map((seed) => seed.seedNumber))].map((seedNumber) => this.prisma.sportEventParticipant.updateMany({
        where: { id: { in: seeds.filter((seed) => seed.seedNumber === seedNumber).map((seed) => seed.sportEventParticipantId) } },
        data: { seedNumber },
      })),
    ]);
  }
}
