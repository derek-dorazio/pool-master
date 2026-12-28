/**
 * The match repository's reads of an event's games, over whole matches a fake keeps in memory: each
 * answers what its Prisma adapter answers from the same rows (#3964, #4052), at the depth its name
 * says. A shape has no Games, a schedule no score, a result both. `InMemorySportEvents` and
 * `InMemoryGamePicks` spread it, so the one answer to each question is written here.
 *
 * Scaffolding only: no assertions and no test-specific data here.
 */
import type { SlotResultsBatchRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { hasPeriodScores, type SportEventRoundMatchResults, type SportEventRoundMatchSchedule, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import { EventGamesReader } from '../../packages/core-api/src/modules/events/event-games-reader';
import { GameResultsReader } from '../../packages/core-api/src/modules/events/game-results-reader';
import { unexercised } from './unexercised';

/** Every stored match with its results, by event, then round and match number, as the adapter orders them. */
export type StoredMatches = () => Promise<readonly SportEventRoundMatchResults[]>;

export type InMemoryMatchReads = Pick<SportEventRoundMatchRepository,
  | 'countBySportEvents' | 'findSeatedFieldRowIds' | 'findGameLocks'
  | 'findShapesBySportEvents' | 'findShapesInSeasonSlots'
  | 'findSchedulesBySportEvents' | 'findSchedulesInSeasonSlots' | 'findSchedulesByMatchIds' | 'findScheduledGames' | 'findShapeAtPlace'
  | 'findResultsBySportEvent' | 'findResultsInSeasonSlot' | 'findResultsByGameIds'
  | 'findMatchResults' | 'findResultsInRound' | 'roundHoldsPeriodScore'>
  & SlotResultsBatchRepository;

function shapeOf({ games: _games, ...match }: SportEventRoundMatchResults): SportEventRoundMatchStructure {
  return match;
}

function scheduleOf(match: SportEventRoundMatchResults): SportEventRoundMatchSchedule {
  return { ...match, games: match.games.map(({ sideResults: _sideResults, ...game }) => game) };
}

export function inMemoryMatchReads(stored: StoredMatches): InMemoryMatchReads {
  const ofEvents = async (sportEventIds: readonly string[]) => (await stored()).filter((match) => sportEventIds.includes(match.sportEventId));
  const inSlots = async (sportEventIds: readonly string[], seasonSlotIds: readonly string[]) => (await ofEvents(sportEventIds)).filter((match) => seasonSlotIds.includes(match.slot.seasonSlotId));
  return {
    countBySportEvents: async (sportEventIds) => {
      const matches = await ofEvents(sportEventIds);
      return [...new Set(matches.map((match) => match.sportEventId))].sort()
        .map((sportEventId) => ({ sportEventId, matches: matches.filter((match) => match.sportEventId === sportEventId).length }));
    },
    findSeatedFieldRowIds: async (sportEventId, sportEventParticipantIds) => {
      const seated = new Set((await ofEvents([sportEventId])).flatMap((match) => match.sides.map((side) => side.sportEventParticipantId)));
      return [...new Set(sportEventParticipantIds)].filter((id) => seated.has(id)).sort();
    },
    findGameLocks: async (gameIds) => {
      const games = (await stored()).flatMap((match) => match.games);
      return [...new Set(gameIds)].sort().flatMap((gameId) => games.filter((game) => game.id === gameId).map((game) => ({ id: game.id, locksAt: game.locksAt })));
    },
    findShapesBySportEvents: async (sportEventIds) => (await ofEvents(sportEventIds)).map(shapeOf),
    findShapesInSeasonSlots: async (sportEventIds, seasonSlotIds) => (await inSlots(sportEventIds, seasonSlotIds)).map(shapeOf),
    findSchedulesBySportEvents: async (sportEventIds) => (await ofEvents(sportEventIds)).map(scheduleOf),
    findSchedulesInSeasonSlots: async (sportEventIds, seasonSlotIds) => (await inSlots(sportEventIds, seasonSlotIds)).map(scheduleOf),
    findSchedulesByMatchIds: async (matchIds) => (await stored()).filter((match) => matchIds.includes(match.id))
      .sort((left, right) => (left.id < right.id ? -1 : 1)).map(scheduleOf),
    findResultsBySportEvent: async (sportEventId) => ofEvents([sportEventId]),
    findResultsInSeasonSlot: async (sportEventId, seasonSlotId) => inSlots([sportEventId], [seasonSlotId]),
    findResultsOfSlots: async (slots) => (await stored()).filter((match) => slots.some((slot) => slot.sportEventId === match.sportEventId && slot.seasonSlotId === match.slot.seasonSlotId)),
    findScheduledGames: async (gameIds) => {
      const games = (await stored()).flatMap((match) => scheduleOf(match).games.map((game) => ({ match: shapeOf(match), game })));
      return [...new Set(gameIds)].sort().flatMap((gameId) => games.filter(({ game }) => game.id === gameId));
    },
    findShapeAtPlace: async (sportEventId, { roundNumber, matchNumber }) => {
      const match = (await ofEvents([sportEventId])).find((each) => each.roundNumber === roundNumber && each.matchNumber === matchNumber);
      return match === undefined ? null : shapeOf(match);
    },
    findMatchResults: async (matchId) => (await stored()).find((match) => match.id === matchId) ?? null,
    findResultsInRound: async (sportEventId, roundNumber) => (await ofEvents([sportEventId])).filter((match) => match.roundNumber === roundNumber),
    roundHoldsPeriodScore: async (sportEventId, roundNumber) => (await ofEvents([sportEventId])).some((match) => match.roundNumber === roundNumber && hasPeriodScores(match)),
    findResultsByGameIds: async (gameIds) => {
      const games = (await stored()).flatMap(({ games: played, ...match }) => played.map((game) => ({ match, game })));
      return [...new Set(gameIds)].sort().flatMap((gameId) => games.filter(({ game }) => game.id === gameId));
    },
  };
}

/** The two event-owned readers of an event's games, the real ones, over these reads: what ContestService and settlement are given. */
export function gameReadersOver(reads: InMemoryMatchReads): { eventGames: EventGamesReader; gameResults: GameResultsReader } {
  return {
    eventGames: new EventGamesReader({
      matches: reads,
      games: {
        findProviderIdsBySportEvent: unexercised('SportEventRoundMatchGameRepository.findProviderIdsBySportEvent'),
        findProviderIdsHeldElsewhere: unexercised('SportEventRoundMatchGameRepository.findProviderIdsHeldElsewhere'),
      },
    }),
    gameResults: new GameResultsReader({ matches: reads, slotsBatch: reads }),
  };
}

/** Both readers of a world with no games. */
export function noGames(): { eventGames: EventGamesReader; gameResults: GameResultsReader } {
  return gameReadersOver(inMemoryMatchReads(async () => []));
}
