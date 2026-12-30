/**
 * The match repository's reads of an event's games, over whole matches a fake keeps in memory: each
 * answers what its Prisma adapter answers from the same rows (#3964, #4052), at the depth its name
 * says. A shape has no Games, a schedule no score, a result both. `InMemorySportEvents` and
 * `InMemoryGamePicks` spread it, so the one answer to each question is written here.
 *
 * Scaffolding only: no assertions and no test-specific data here.
 */
import type { EventGames, GameInSlot, SlotGameCounts, SlotResultsBatchRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { gameKickoffOf, gamePickVoidReasonOf, hasPeriodScores, type SportEventRoundMatchResults, type SportEventRoundMatchSchedule, type SportEventRoundMatchStructure, isLocked, isMatchUnplayed, matchSpread, MatchStatus, openingRoundNumber, type SquaresGameChoice } from '@poolmaster/shared/domain';
import { EventGamesReader } from '../../packages/core-api/src/modules/events/event-games-reader';
import { GameResultsReader } from '../../packages/core-api/src/modules/events/game-results-reader';
import { movedToSlotsOf } from './moved-to-slots';
import { unexercised } from './unexercised';

/** Every stored match with its results, by event, then round and match number, as the adapter orders them. */
export type StoredMatches = () => Promise<readonly SportEventRoundMatchResults[]>;

export type InMemoryMatchReads = Pick<SportEventRoundMatchRepository,
  | 'countBySportEvents' | 'findSlotsWithMatchupsKnown' | 'findSeatedFieldRowIds' | 'findGameLocks' | 'findGameTimes'
  | 'findPostponedOrMoved' | 'findFirstLockingGames' | 'findGamesInSlot' | 'findSquaresGames' | 'findSquaresGameSlot' | 'findNextSquaresLocks' | 'findSlotsStillToLock' | 'findRoundCompletedAt'
  | 'findShapesBySportEvents' | 'findShapesInSeasonSlots'
  | 'findSchedulesBySportEvents' | 'findSchedulesInSeasonSlots' | 'findSchedulesByMatchIds' | 'findScheduledGames' | 'findShapeAtPlace'
  | 'findResultsBySportEvent' | 'findResultsInSeasonSlot' | 'findResultsByGameIds' | 'findGameInEvent'
  | 'findStructuresBySportEvents' | 'countWeekGamesBySportEvents' | 'findMovedToSlots'
  | 'findMatchResults' | 'findResultsInRound' | 'roundHoldsPeriodScore'>
  & SlotResultsBatchRepository;

function shapeOf({ games: _games, ...match }: SportEventRoundMatchResults): SportEventRoundMatchStructure {
  return match;
}

function inSlotOf({ id, status, movedToGameId }: GameInSlot): GameInSlot {
  return { id, status, movedToGameId };
}

export function scheduleOf(match: SportEventRoundMatchResults): SportEventRoundMatchSchedule {
  return { ...match, games: match.games.map(({ sideResults: _sideResults, ...game }) => game) };
}

export function inMemoryMatchReads(stored: StoredMatches): InMemoryMatchReads {
  const ofEvents = async (sportEventIds: readonly string[]) => (await stored()).filter((match) => sportEventIds.includes(match.sportEventId));
  const inSlots = async (sportEventIds: readonly string[], seasonSlotIds: readonly string[]) => (await ofEvents(sportEventIds)).filter((match) => seasonSlotIds.includes(match.slot.seasonSlotId));
  // The Games a squares contest can be played on: the rule the adapter asks the database, over the same rows.
  const squaresGames = async (sportEventIds: readonly string[], now: Date): Promise<SquaresGameChoice[]> => (await ofEvents(sportEventIds))
    .filter((match) => match.slot.squaresEligible)
    .flatMap((match) => match.games
      .filter((game) => isMatchUnplayed(game.status) && !hasPeriodScores({ games: [game] }) && game.locksAt !== null && !isLocked(game, now))
      .map(({ sideResults: _sideResults, ...game }) => ({ game, match: shapeOf(match) })))
    .sort((left, right) => (left.game.id < right.game.id ? -1 : 1));
  return {
    findSlotsWithMatchupsKnown: async (sportEventIds, seasonSlotIds) => {
      const played = (await inSlots(sportEventIds, seasonSlotIds)).filter((match) => match.status !== MatchStatus.CANCELLED);
      const waiting = new Set(played.filter((match) => match.sides.some((side) => side.sportEventParticipantId === null)).map((match) => match.slot.seasonSlotId));
      return [...new Set(played.map((match) => match.slot.seasonSlotId))].filter((seasonSlotId) => !waiting.has(seasonSlotId)).sort();
    },
    findPostponedOrMoved: async (sportEventId) => (await ofEvents([sportEventId]))
      .filter((match) => match.status === MatchStatus.POSTPONED || match.games.some((game) => game.movedToGameId !== null))
      .map((match) => ({ id: match.id, seasonSlotId: match.slot.seasonSlotId, status: match.status, games: match.games.map(({ movedToGameId }) => ({ movedToGameId })) })),
    findFirstLockingGames: async (sportEventId, seasonSlotIds) => {
      const games = (await inSlots([sportEventId], seasonSlotIds)).flatMap((match) => match.games);
      const first = Math.min(...games.flatMap((game) => (game.locksAt === null ? [] : [game.locksAt.getTime()])));
      return games.filter((game) => game.locksAt?.getTime() === first).map(inSlotOf).sort((left, right) => (left.id < right.id ? -1 : 1));
    },
    findGamesInSlot: async (gameIds) => {
      const games = (await stored()).flatMap((match) => match.games);
      return [...new Set(gameIds)].sort().flatMap((gameId) => games.filter((game) => game.id === gameId).map(inSlotOf));
    },
    findSquaresGames: async (sportEventId, now) => squaresGames([sportEventId], now),
    findSquaresGameSlot: async (sportEventIds, gameId, now) =>
      (await squaresGames(sportEventIds, now)).find(({ game }) => game.id === gameId)?.match.slot.seasonSlotId ?? null,
    findNextSquaresLocks: async (sportEventIds, now) => {
      const games = (await squaresGames(sportEventIds, now)).map(({ game }) => game);
      return [...new Set(games.map((game) => game.sportEventId))].sort().map((sportEventId) => ({
        sportEventId,
        locksAt: new Date(Math.min(...games.flatMap((game) => (game.sportEventId === sportEventId && game.locksAt !== null ? [game.locksAt.getTime()] : [])))),
      }));
    },
    findSlotsStillToLock: async (sportEventIds, seasonSlotIds, now) => [...new Set((await inSlots(sportEventIds, seasonSlotIds)).flatMap((match) => {
      const locksAt = match.games.find((game) => game.gameNumber === 1)?.locksAt ?? null;
      return locksAt === null || locksAt <= now || match.status === MatchStatus.CANCELLED || gamePickVoidReasonOf(match) !== null ? [] : [match.slot.seasonSlotId];
    }))].sort(),
    findRoundCompletedAt: async (sportEventId, roundNumber) => {
      const times = (await ofEvents([sportEventId])).filter((match) => match.roundNumber === roundNumber && match.status === MatchStatus.COMPLETED)
        .flatMap((match) => match.games.flatMap((game) => (game.completedAt === null ? [] : [game.completedAt.getTime()])));
      return times.length === 0 ? null : new Date(Math.max(...times));
    },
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
      return [...new Set(gameIds)].sort().flatMap((gameId) => games.filter((game) => game.id === gameId).map((game) => ({ id: game.id, sportEventId: game.sportEventId, locksAt: game.locksAt })));
    },
    findGameTimes: async (gameIds) => {
      const games = (await stored()).flatMap((match) => match.games.map((game) => ({ match, game })));
      return [...new Set(gameIds)].sort().flatMap((gameId) => games.filter(({ game }) => game.id === gameId)
        .map(({ match, game }) => ({ id: game.id, sportEventId: game.sportEventId, locksAt: game.locksAt, startsAt: gameKickoffOf(game, match) })));
    },
    // Needs the teams' names, which only a store with a field has.
    findStructuresBySportEvents: unexercised('SportEventRoundMatchRepository.findStructuresBySportEvents'),
    countWeekGamesBySportEvents: async (sportEventIds) => countWeekGames(await ofEvents(sportEventIds), sportEventIds),
    findMovedToSlots: async (ids) => movedToSlotsOf(await stored(), ids),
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
    findResultsOfMatches: async (matchIds) => (await stored()).filter((match) => matchIds.includes(match.id)).sort((left, right) => left.id.localeCompare(right.id)),
    findMatchResults: async (matchId) => (await stored()).find((match) => match.id === matchId) ?? null,
    findResultsInRound: async (sportEventId, roundNumber) => (await ofEvents([sportEventId])).filter((match) => match.roundNumber === roundNumber),
    roundHoldsPeriodScore: async (sportEventId, roundNumber) => (await ofEvents([sportEventId])).some((match) => match.roundNumber === roundNumber && hasPeriodScores(match)),
    findGameInEvent: async (sportEventId, gameId) => (await ofEvents([sportEventId])).flatMap((match) => match.games).find((game) => game.id === gameId) ?? null,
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

/**
 * Each event's games as the adapter's `countWeekGamesBySportEvents` counts them in the database
 * (#3956), counted here over matches in memory: head-to-head games not cancelled, by slot
 * definition, those with no spread on either side, and the opening round's with a side still to be
 * decided. The match-structures integration test holds the adapter to the same answer.
 */
export function countWeekGames(matches: readonly SportEventRoundMatchResults[], sportEventIds: readonly string[]): Map<string, EventGames> {
  const played = matches.filter((match) => match.status !== MatchStatus.CANCELLED);
  return new Map(sportEventIds.map((sportEventId) => {
    const games = played.filter((match) => match.sportEventId === sportEventId);
    const openingRound = openingRoundNumber(games);
    const bySlotDefinition = new Map<string, SlotGameCounts>();
    for (const match of games) {
      const counts = bySlotDefinition.get(match.slot.slotDefinitionId) ?? { games: 0, withoutSpread: 0 };
      bySlotDefinition.set(match.slot.slotDefinitionId, { games: counts.games + 1, withoutSpread: counts.withoutSpread + (matchSpread(match) === null ? 1 : 0) });
    }
    const undecidedOpeningRound = games.filter((match) => match.roundNumber === openingRound && match.sides.some((side) => side.sportEventParticipantId === null)).length;
    return [sportEventId, { bySlotDefinition, undecidedOpeningRound }] as const;
  }));
}
