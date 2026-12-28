/**
 * The event games reader (#3964): each question about an event's games answered from a read of
 * no more than the question names, and never from a read that carries a score.
 */
import { expect } from '@jest/globals';
import {
  gameScoreOf,
  HomeAway,
  matchScoreOf,
  MatchStatus,
  ProviderCode,
  SlotKind,
  type SportEventRoundMatchResults,
  type SportEventRoundMatchSchedule,
  type SportEventRoundMatchStructure,
} from '@poolmaster/shared/domain';
import { EventGamesReader } from '../../../packages/core-api/src/modules/events/event-games-reader';
import { expectDefined } from '../../support/expect-defined';
import { legacyMatch, MatchSide } from '../../support/match-sides';
import { roundSlot } from '../../support/round-slots';

const WILD_CARD = roundSlot(SlotKind.WEEK, { seasonSlotId: 'season-wild-card' });
const DIVISIONAL = roundSlot(SlotKind.WEEK, { seasonSlotId: 'season-divisional' });

/** A match as its shape: a built match less its Games. */
function shapeOf({ games: _games, ...shape }: SportEventRoundMatchResults): SportEventRoundMatchStructure {
  return shape;
}

/** A match as its schedule: a built match with each Game less its side results. */
function scheduleOf(match: SportEventRoundMatchResults): SportEventRoundMatchSchedule {
  return { ...match, games: match.games.map(({ sideResults: _sideResults, ...game }) => game) };
}

const WON = legacyMatch({
  id: 'wild-card-1', sportEventId: 'event-1', roundNumber: 1, matchNumber: 1, status: MatchStatus.COMPLETED, slot: WILD_CARD,
  awaySportEventParticipantId: 'row-bills', homeSportEventParticipantId: 'row-chiefs', winnerSide: MatchSide.AWAY, awayScore: 27, homeScore: 24,
});
const UNDER_WAY = legacyMatch({
  id: 'wild-card-2', sportEventId: 'event-1', roundNumber: 1, matchNumber: 2, status: MatchStatus.IN_PROGRESS, slot: WILD_CARD,
  awaySportEventParticipantId: 'row-eagles', homeSportEventParticipantId: 'row-cowboys',
});
const WAITING = legacyMatch({
  id: 'divisional-1', sportEventId: 'event-1', roundNumber: 2, matchNumber: 1, slot: DIVISIONAL, awaySportEventParticipantId: 'row-bills',
});
const OTHER_EVENT = legacyMatch({
  id: 'week-1', sportEventId: 'event-2', roundNumber: 1, matchNumber: 1, slot: WILD_CARD, awaySportEventParticipantId: 'row-jets', homeSportEventParticipantId: 'row-giants',
});
const STORED = [WON, UNDER_WAY, WAITING, OTHER_EVENT];

/** The reader over a match repository holding `STORED`, recording which read each question made and what it asked for. */
function reader() {
  const reads: string[] = [];
  const games = new EventGamesReader({
    matches: {
      countBySportEvents: async (sportEventIds) => {
        reads.push(`count:${sportEventIds.join(',')}`);
        return [...new Set(STORED.map((match) => match.sportEventId))].filter((id) => sportEventIds.includes(id))
          .map((sportEventId) => ({ sportEventId, matches: STORED.filter((match) => match.sportEventId === sportEventId).length }));
      },
      findSeatedFieldRowIds: async (sportEventId, fieldRowIds) => {
        reads.push(`seated:${sportEventId}:${fieldRowIds.join(',')}`);
        const seated = STORED.filter((match) => match.sportEventId === sportEventId).flatMap((match) => match.sides.map((side) => side.sportEventParticipantId));
        return fieldRowIds.filter((id) => seated.includes(id));
      },
      findShapesInSeasonSlots: async (sportEventIds, seasonSlotIds) => {
        reads.push(`slotShapes:${sportEventIds.join(',')}:${seasonSlotIds.join(',')}`);
        return STORED.filter((match) => sportEventIds.includes(match.sportEventId) && seasonSlotIds.includes(match.slot.seasonSlotId)).map(shapeOf);
      },
      findShapesBySportEvents: async (sportEventIds) => {
        reads.push(`eventShapes:${sportEventIds.join(',')}`);
        return STORED.filter((match) => sportEventIds.includes(match.sportEventId)).map(shapeOf);
      },
      findGameLocks: async (gameIds) => {
        reads.push(`locks:${gameIds.join(',')}`);
        return STORED.flatMap((match) => match.games).filter((game) => gameIds.includes(game.id)).map((game) => ({ id: game.id, locksAt: game.locksAt }));
      },
      findSchedulesBySportEvents: async (sportEventIds) => {
        reads.push(`schedules:${sportEventIds.join(',')}`);
        return STORED.filter((match) => sportEventIds.includes(match.sportEventId)).map(scheduleOf);
      },
      findSchedulesInSeasonSlots: async (sportEventIds, seasonSlotIds) => {
        reads.push(`slotSchedules:${sportEventIds.join(',')}:${seasonSlotIds.join(',')}`);
        return STORED.filter((match) => sportEventIds.includes(match.sportEventId) && seasonSlotIds.includes(match.slot.seasonSlotId)).map(scheduleOf);
      },
      findSchedulesByMatchIds: async (matchIds) => {
        reads.push(`matchSchedules:${matchIds.join(',')}`);
        return STORED.filter((match) => matchIds.includes(match.id)).map(scheduleOf);
      },
      findScheduledGames: async (gameIds) => {
        reads.push(`scheduledGames:${gameIds.join(',')}`);
        return STORED.flatMap((match) => scheduleOf(match).games.filter((game) => gameIds.includes(game.id)).map((game) => ({ match: shapeOf(match), game })));
      },
      findShapeAtPlace: async (sportEventId, { roundNumber, matchNumber }) => {
        reads.push(`shapeAtPlace:${sportEventId}:${String(roundNumber)}/${String(matchNumber)}`);
        const match = STORED.find((each) => each.sportEventId === sportEventId && each.roundNumber === roundNumber && each.matchNumber === matchNumber);
        return match === undefined ? null : shapeOf(match);
      },
    },
    games: {
      findProviderIdsBySportEvent: async (sportEventId, providerCode) => {
        reads.push(`providerIds:${sportEventId}:${providerCode}`);
        return [{ gameId: 'game-1', externalId: 'feed-1' }];
      },
      findProviderIdsHeldElsewhere: async (sportEventId, providerCode, externalIds) => {
        reads.push(`elsewhere:${sportEventId}:${providerCode}:${externalIds.join(',')}`);
        return externalIds.filter((id) => id === 'feed-moved');
      },
    },
  });
  return { games, reads };
}

describe('EventGamesReader', () => {
  it('names which of the field rows asked about are seated in the event\'s games, asking the repository about those rows alone', async () => {
    const { games, reads } = reader();

    const seated = await games.seatedFieldRows('event-1', ['row-bills', 'row-jets', 'row-nobody']);

    expect([...seated]).toEqual(['row-bills']);
    expect(reads).toEqual(['seated:event-1:row-bills,row-jets,row-nobody']);
  });

  it('seats no field row for an event with no games', async () => {
    expect((await reader().games.seatedFieldRows('event-9', ['row-bills'])).size).toBe(0);
  });

  it('names the loser of a decided game of an earlier slot as knocked out, and nobody from a game under way, reading only the slots named earlier', async () => {
    const { games, reads } = reader();

    expect([...await games.knockedOutBefore('event-1', new Set([WILD_CARD.seasonSlotId]))]).toEqual(['row-chiefs']);
    expect([...await games.knockedOutBefore('event-1', new Set([DIVISIONAL.seasonSlotId]))]).toEqual([]);
    expect(reads).toEqual(['slotShapes:event-1:season-wild-card', 'slotShapes:event-1:season-divisional']);
  });

  it('answers each event\'s game count from one count of all the events, and 0 for an event the count leaves out', async () => {
    const { games, reads } = reader();

    const counts = await games.gameCounts(['event-1', 'event-2', 'event-9']);

    expect([...counts]).toEqual([['event-1', { games: 3 }], ['event-2', { games: 1 }], ['event-9', { games: 0 }]]);
    expect(reads).toEqual(['count:event-1,event-2,event-9']);
  });

  it('hands a rule over named slots those slots\' matches of the events asked about, from one read, with no Game on them', async () => {
    const { games, reads } = reader();

    const shapes = await games.slotShapes(['event-1', 'event-2'], [WILD_CARD.seasonSlotId]);

    expect(shapes.map((match) => match.id)).toEqual(['wild-card-1', 'wild-card-2', 'week-1']);
    expect(shapes.some((match) => 'games' in match)).toBe(false);
    expect(reads).toEqual(['slotShapes:event-1,event-2:season-wild-card']);
  });

  it('answers the Games a row names as they are scheduled, each with its match, with no score on them, asking for those Games alone', async () => {
    const { games, reads } = reader();
    const named = expectDefined(UNDER_WAY.games.at(0));

    const found = await games.scheduledGames([named.id, 'no-such-game']);

    expect(found.map(({ match, game }) => [match.id, match.status, game.id])).toEqual([['wild-card-2', MatchStatus.IN_PROGRESS, named.id]]);
    expect(found.some(({ match, game }) => 'games' in match || 'sideResults' in game)).toBe(false);
    expect(reads).toEqual([`scheduledGames:${named.id},no-such-game`]);
  });

  it('answers the one match at a place of an event, and null where the event has none, reading no other match', async () => {
    const { games, reads } = reader();

    expect((await games.shapeAtPlace('event-1', { roundNumber: 1, matchNumber: 2 }))?.id).toBe('wild-card-2');
    await expect(games.shapeAtPlace('event-2', { roundNumber: 1, matchNumber: 2 })).resolves.toBeNull();
    expect(reads).toEqual(['shapeAtPlace:event-1:1/2', 'shapeAtPlace:event-2:1/2']);
  });

  it('hands a rule over an event\'s whole bracket every match of the events asked about, from one read, with no Game on them', async () => {
    const { games, reads } = reader();

    const shapes = await games.eventShapes(['event-1']);

    expect(shapes.map((match) => match.id)).toEqual(STORED.filter((match) => match.sportEventId === 'event-1').map((match) => match.id));
    expect(shapes.some((match) => 'games' in match)).toBe(false);
    expect(reads).toEqual(['eventShapes:event-1']);
  });

  it('answers when each named Game locks, and leaves out a Game that is not found', async () => {
    const { games, reads } = reader();
    const game = expectDefined(WON.games.at(0));

    const locks = await games.gameLocks([game.id, 'no-such-game']);

    expect(locks).toEqual([{ id: game.id, locksAt: game.locksAt }]);
    expect(reads).toEqual([`locks:${game.id},no-such-game`]);
  });

  it('hands out an event\'s matches with each Game\'s kickoff and home and away, from one read, with no result on a Game', async () => {
    const { games, reads } = reader();

    const [first] = await games.gameSchedules(['event-1']);

    const game = expectDefined(first.games.at(0));
    expect([game.scheduledDate, game.sides.map((side) => side.homeAway)]).toEqual([expectDefined(WON.games.at(0)).scheduledDate, [HomeAway.AWAY, HomeAway.HOME]]);
    expect('sideResults' in game).toBe(false);
    expect(reads).toEqual(['schedules:event-1']);
  });

  it('hands out a slot\'s games, or the games of named picks, with their kickoffs and no result, from one read each', async () => {
    const { games, reads } = reader();

    const slot = await games.slotSchedules(['event-1'], [WILD_CARD.seasonSlotId]);
    const named = await games.matchSchedules(['divisional-1']);

    expect([slot, named].map((matches) => matches.map((match) => match.id))).toEqual([['wild-card-1', 'wild-card-2'], ['divisional-1']]);
    expect([...slot, ...named].flatMap((match) => match.games).every((game) => 'scheduledDate' in game && !('sideResults' in game))).toBe(true);
    expect(reads).toEqual(['slotSchedules:event-1:season-wild-card', 'matchSchedules:divisional-1']);
  });

  it('reads once for the leaderboards built side by side, giving each only its own events\', slots\' and picks\' games', async () => {
    const { games, reads } = reader();
    const boards = games.batchedForLeaderboards();

    const answers = await Promise.all([
      boards.eventShapes(['event-1']), boards.eventShapes(['event-2']),
      boards.slotShapes(['event-1'], [DIVISIONAL.seasonSlotId]), boards.slotShapes(['event-2'], [WILD_CARD.seasonSlotId]),
      boards.slotSchedules(['event-1'], [WILD_CARD.seasonSlotId]), boards.slotSchedules(['event-2'], [WILD_CARD.seasonSlotId]),
      boards.matchSchedules(['week-1']), boards.matchSchedules(['divisional-1']),
    ]);

    expect(answers.map((matches) => matches.map((match) => match.id))).toEqual([
      ['wild-card-1', 'wild-card-2', 'divisional-1'], ['week-1'],
      ['divisional-1'], ['week-1'],
      ['wild-card-1', 'wild-card-2'], ['week-1'],
      ['week-1'], ['divisional-1'],
    ]);
    expect(reads.sort()).toEqual([
      'eventShapes:event-1,event-2', 'matchSchedules:week-1,divisional-1',
      'slotSchedules:event-1,event-2:season-wild-card', 'slotShapes:event-1,event-2:season-divisional,season-wild-card',
    ]);
  });

  it('names the provider\'s id of each Game of the event that holds one', async () => {
    const { games, reads } = reader();

    await expect(games.gameProviderIds('event-1', ProviderCode.BALLDONTLIE)).resolves.toEqual([{ gameId: 'game-1', externalId: 'feed-1' }]);
    expect(reads).toEqual(['providerIds:event-1:BALLDONTLIE']);
  });

  it('names which provider game ids another event holds, and reads nothing when asked about none', async () => {
    const { games, reads } = reader();

    expect([...await games.providerIdsHeldElsewhere('event-1', ProviderCode.BALLDONTLIE, ['feed-moved', 'feed-new'])]).toEqual(['feed-moved']);
    expect((await games.providerIdsHeldElsewhere('event-1', ProviderCode.BALLDONTLIE, [])).size).toBe(0);
    expect(reads).toEqual(['elsewhere:event-1:BALLDONTLIE:feed-moved,feed-new']);
  });
});

describe('a match read as its shape or its schedule', () => {
  it('cannot be handed to a score helper: only a match read with its results compiles there', () => {
    const results = WON;
    const schedule = scheduleOf(WON);
    const shape = shapeOf(WON);
    const scheduledGame = expectDefined(schedule.games.at(0));

    expect(matchScoreOf(results, 1)).toBe(27);
    // Never run: each line is here for the compiler to refuse.
    const refused = [
      // @ts-expect-error A schedule's Games carry no side results, so a schedule cannot be asked for a score.
      () => matchScoreOf(schedule, 1),
      // @ts-expect-error A shape has no Games at all.
      () => matchScoreOf(shape, 1),
      // @ts-expect-error A scheduled Game has no side results to read a score from.
      () => gameScoreOf(scheduledGame, 1),
    ];
    expect(refused).toHaveLength(3);
  });
});
