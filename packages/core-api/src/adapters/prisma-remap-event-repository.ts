/** Prisma adapter for RemapEventRepository (#3994): the events' and Games' ids at the provider a league syncs from and the one it moves to. */
import type { RemapEventRepository, RemapGameMappingWrite, RemapGameRow, RemapKickoffGameRow, RemapProviderMapping, RemapUnmappedEvent } from '@poolmaster/shared/db';
import { ACTIVE_LEAGUE_CONTEST_STATUSES, gameKickoffOf, gameKickoffWithPrecisionOf, onlyOne } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { eventNameIn, eventNamesOf } from './event-names';

export class PrismaRemapEventRepository implements RemapEventRepository {
  constructor(private readonly prisma: ClientFor<'events'>) {}

  async findGamesToRemap(from: RemapProviderMapping, to: RemapProviderMapping, sportLeagueSeasonIds: readonly string[]): Promise<RemapGameRow[]> {
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: {
        match: { sportEvent: { sportLeagueId: from.sportLeagueId, sportLeagueSeasonId: { in: [...sportLeagueSeasonIds] } } },
        movedToGameId: null,
        AND: [
          { providerMappings: { some: { sportLeagueProviderMappingId: from.id } } },
          { providerMappings: { none: { sportLeagueProviderMappingId: to.id } } },
        ],
      },
      select: {
        id: true,
        sportEventId: true,
        gameNumber: true,
        scheduledDate: true,
        providerMappings: { where: { sportLeagueProviderMappingId: from.id }, select: { externalId: true } },
        match: {
          select: {
            scheduledDate: true,
            sportEvent: { select: { sportLeagueSeasonId: true, providerMappings: { where: { providerId: to.providerRowId }, select: { externalId: true } } } },
            sides: { orderBy: { sideNumber: 'asc' }, select: { sportEventParticipant: { select: { participantId: true } } } },
          },
        },
      },
      orderBy: { id: 'asc' },
    });
    return games.map((game) => ({
      id: game.id,
      sportEventId: game.sportEventId,
      sportLeagueSeasonId: game.match.sportEvent.sportLeagueSeasonId,
      currentExternalId: onlyOne(game.providerMappings, 'game id at the old provider').externalId,
      // Game 1's kickoff is its match's (#2689).
      scheduledDate: gameKickoffOf(game, game.match),
      eventExternalIdAtTarget: game.match.sportEvent.providerMappings[0]?.externalId ?? null,
      sideParticipantIds: game.match.sides.map((side) => side.sportEventParticipant?.participantId ?? null),
    }));
  }

  async findKickoffGames(gameIds: readonly string[], mappingId: string): Promise<ReadonlyMap<string, RemapKickoffGameRow>> {
    if (gameIds.length === 0) return new Map();
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: { id: { in: [...gameIds] } },
      select: {
        id: true,
        sportEventId: true,
        gameNumber: true,
        scheduledDate: true,
        scheduledDatePrecision: true,
        providerMappings: { where: { sportLeagueProviderMappingId: mappingId }, select: { externalId: true } },
        match: { select: { scheduledDate: true, scheduledDatePrecision: true, sportEvent: { select: { sportLeagueSeasonId: true } } } },
      },
    });
    return new Map(games.map((game) => [game.id, {
      sportEventId: game.sportEventId,
      sportLeagueSeasonId: game.match.sportEvent.sportLeagueSeasonId,
      kickoff: gameKickoffWithPrecisionOf(game, game.match),
      externalIdAtTarget: game.providerMappings[0]?.externalId ?? null,
    }]));
  }

  async findEventsUnmappedAt(from: RemapProviderMapping, to: RemapProviderMapping, sportLeagueSeasonIds: readonly string[]): Promise<RemapUnmappedEvent[]> {
    const rows = await this.prisma.sportEventProviderMapping.findMany({
      where: { sportLeagueProviderMappingId: from.id, sportEvent: { sportLeagueSeasonId: { in: [...sportLeagueSeasonIds] }, providerMappings: { none: { providerId: to.providerRowId } } } },
      select: { sportEventId: true, externalId: true, sportEvent: { select: { id: true, name: true, sportLeagueSeasonId: true } } },
      orderBy: { sportEventId: 'asc' },
    });
    const names = await eventNamesOf(this.prisma, rows.map((row) => row.sportEvent));
    return rows.map((row) => ({ sportEventId: row.sportEventId, sportLeagueSeasonId: row.sportEvent.sportLeagueSeasonId, ...eventNameIn(names, row.sportEventId), currentExternalId: row.externalId }));
  }

  async findIdsAtTarget(fromMappingId: string, toMappingId: string, externalIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (externalIds.length === 0) return new Map();
    const rows = await this.prisma.sportEventRoundMatchGameProviderMapping.findMany({
      where: { sportLeagueProviderMappingId: fromMappingId, externalId: { in: [...externalIds] } },
      select: { externalId: true, game: { select: { providerMappings: { where: { sportLeagueProviderMappingId: toMappingId }, select: { externalId: true } } } } },
    });
    return new Map(rows.flatMap((row) => row.game.providerMappings.slice(0, 1).map((there) => [row.externalId, there.externalId] as const)));
  }

  async findPlayersInOpenContests(sportLeagueId: string, participantIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (participantIds.length === 0) return new Set();
    const rows = await this.prisma.sportEventParticipant.findMany({
      where: {
        participantId: { in: [...participantIds] },
        sportEvent: { sportLeagueId, slots: { some: { seasonSlot: { contestSlots: { some: { contest: { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } } } } } } } },
      },
      select: { participantId: true },
      distinct: ['participantId'],
    });
    return new Set(rows.map((row) => row.participantId));
  }

  async writeGameMappings(to: RemapProviderMapping, write: RemapGameMappingWrite): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.sportEventRoundMatchGameProviderMapping.createMany({
        data: write.games.map((game) => ({ sportEventRoundMatchGameId: game.sportEventRoundMatchGameId, sportLeagueId: to.sportLeagueId, sportLeagueProviderMappingId: to.id, externalId: game.externalId })),
        skipDuplicates: true,
      }),
      this.prisma.sportEventProviderMapping.createMany({
        data: write.events.map((event) => ({ sportEventId: event.sportEventId, providerId: to.providerRowId, sportLeagueProviderMappingId: to.id, externalId: event.externalId })),
        skipDuplicates: true,
      }),
    ]);
  }
}
