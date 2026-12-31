/** Prisma adapter for StartWatchGameReader (#3994): the events and Games the watch over posted starts reads. */
import type { Prisma } from '@prisma/client';
import type { NamedStartGame, StartGameRow, StartWatchGameReader, WatchedSlotEvent } from '@poolmaster/shared/db';
import { gameKickoffWithPrecisionOf, homeAwayOf } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { gameKickoffWhere } from './prisma-game-kickoff';
import { lockOf } from './prisma-lock';
import { REAL_EVENT, SYNCED_LEAGUE } from './prisma-synced-event';

/** A placed Game of an event a provider syncs: of a synced league, and no test event. */
const PLACED_SYNCED_GAME: Prisma.SportEventRoundMatchGameWhereInput = { movedToGameId: null, eventSlot: { sportEvent: { sportLeague: SYNCED_LEAGUE, ...REAL_EVENT } } };

const START_GAME_SELECT = {
  id: true,
  gameNumber: true,
  scheduledDate: true,
  scheduledDatePrecision: true,
  status: true,
  sportEventId: true,
  providerMappings: { select: { sportLeagueProviderMappingId: true, externalId: true } },
  match: { select: { matchNumber: true, scheduledDate: true, scheduledDatePrecision: true } },
} as const satisfies Prisma.SportEventRoundMatchGameSelect;

type StartGame = Prisma.SportEventRoundMatchGameGetPayload<{ select: typeof START_GAME_SELECT }>;

/** What both reads answer of a Game: its place, its kickoff (`gameKickoffOf`), its status and the provider ids that name it. */
function toStartGame({ id, gameNumber, status, sportEventId, providerMappings, ...game }: StartGame) {
  const kickoff = gameKickoffWithPrecisionOf({ gameNumber, ...game }, game.match);
  return { id, gameNumber, status, sportEventId, matchNumber: game.match.matchNumber, kickoff: kickoff?.at ?? null, kickoffPrecision: kickoff?.precision ?? null, namedBy: providerMappings };
}

/** The Games these name, as a Game read's filter. */
function namedGamesWhere(named: readonly NamedStartGame[]): Prisma.SportEventRoundMatchGameWhereInput[] {
  return named.map(({ sportEventId, sportLeagueProviderMappingId, externalId }) => ({ sportEventId, providerMappings: { some: { sportLeagueProviderMappingId, externalId } } }));
}

export class PrismaStartWatchGameReader implements StartWatchGameReader {
  constructor(private readonly prisma: ClientFor<'events'>) {}

  async findSlotsOfNamedGames(named: readonly NamedStartGame[]): Promise<string[]> {
    if (named.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      relationLoadStrategy: 'join',
      where: { OR: namedGamesWhere(named) },
      select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } },
    });
    return [...new Set(games.map((game) => game.eventSlot.sportLeagueSeasonCompetitionSlotId))];
  }

  async findWatchedEvents(seasonSlotIds: readonly string[], { from, to }: { from: Date; to: Date }, named: readonly NamedStartGame[]): Promise<ReadonlyMap<string, WatchedSlotEvent>> {
    if (seasonSlotIds.length === 0) return new Map();
    const slots = await this.prisma.sportEventSlot.findMany({
      relationLoadStrategy: 'join',
      where: { seasonSlot: { id: { in: [...seasonSlotIds] } } },
      select: {
        sportLeagueSeasonCompetitionSlotId: true,
        sportEvent: { select: { id: true, name: true, status: true } },
        games: {
          where: { ...PLACED_SYNCED_GAME, OR: [gameKickoffWhere({ gte: from, lte: to }), ...namedGamesWhere(named)] },
          select: {
            ...START_GAME_SELECT,
            locksAt: true,
            lockSource: true,
            isNeutralSite: true,
            sideResults: { select: { homeAway: true, side: { select: { sideNumber: true } } } },
            match: { select: { ...START_GAME_SELECT.match.select, sides: { select: { sideNumber: true, sportEventParticipant: { select: { participantId: true } } }, orderBy: { sideNumber: 'asc' } } } },
          },
          orderBy: { id: 'asc' },
        },
      },
    });
    return new Map(slots.map(({ sportLeagueSeasonCompetitionSlotId, sportEvent, games }) => [sportLeagueSeasonCompetitionSlotId, {
      ...sportEvent,
      games: games.map((game) => ({
        ...toStartGame(game),
        lock: lockOf(game),
        isNeutralSite: game.isNeutralSite,
        sides: game.match.sides.map(({ sideNumber, sportEventParticipant }) => ({
          sideNumber,
          participantId: sportEventParticipant?.participantId ?? null,
          homeAway: homeAwayOf({ sides: game.sideResults.map(({ homeAway, side }) => ({ sideNumber: side.sideNumber, homeAway })) }, sideNumber),
        })),
      })),
    }] as const));
  }

  async findNamedGames(named: readonly NamedStartGame[]): Promise<StartGameRow[]> {
    if (named.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      relationLoadStrategy: 'join',
      where: { ...PLACED_SYNCED_GAME, OR: namedGamesWhere(named) },
      select: { ...START_GAME_SELECT, eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true, sportEvent: { select: { status: true } } } } },
      orderBy: { id: 'asc' },
    });
    return games.map((game) => ({ ...toStartGame(game), seasonSlotId: game.eventSlot.sportLeagueSeasonCompetitionSlotId, eventStatus: game.eventSlot.sportEvent.status }));
  }

  async findPlacedGames(seasonSlotIds: readonly string[]): Promise<StartGameRow[]> {
    if (seasonSlotIds.length === 0) return [];
    const slots = await this.prisma.sportEventSlot.findMany({
      relationLoadStrategy: 'join',
      where: { seasonSlot: { id: { in: [...seasonSlotIds] } } },
      select: { sportLeagueSeasonCompetitionSlotId: true, sportEvent: { select: { status: true } }, games: { where: PLACED_SYNCED_GAME, select: START_GAME_SELECT, orderBy: { id: 'asc' } } },
    });
    return slots.flatMap((slot) => slot.games.map((game) => ({ ...toStartGame(game), seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId, eventStatus: slot.sportEvent.status })));
  }
}
