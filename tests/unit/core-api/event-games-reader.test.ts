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
  PredictionVoidReason,
  ProviderCode,
  SlotKind,
  type SportEventRoundMatchResults,
  type SportEventRoundMatchSchedule,
  type SportEventRoundMatchStructure,
} from '@poolmaster/shared/domain';
import { EventGamesReader } from '../../../packages/core-api/src/modules/events/event-games-reader';
import { expectDefined } from '../../support/expect-defined';
import { inMemoryMatchReads } from '../../support/in-memory-match-reads';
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
function reader(matches: readonly SportEventRoundMatchResults[] = STORED) {
  const stored = inMemoryMatchReads(async () => matches);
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
      findSlotsWithMatchupsKnown: async (sportEventIds, seasonSlotIds) => {
        reads.push(`matchupsKnown:${sportEventIds.join(',')}:${seasonSlotIds.join(',')}`);
        return stored.findSlotsWithMatchupsKnown(sportEventIds, seasonSlotIds);
      },
      findShapesInSeasonSlots: async (sportEventIds, seasonSlotIds) => {
        reads.push(`slotShapes:${sportEventIds.join(',')}:${seasonSlotIds.join(',')}`);
        return STORED.filter((match) => sportEventIds.includes(match.sportEventId) && seasonSlotIds.includes(match.slot.seasonSlotId)).map(shapeOf);
      },
      findShapesBySportEvents: async (sportEventIds) => {
        reads.push(`eventShapes:${sportEventIds.join(',')}`);
        return STORED.filter((match) => sportEventIds.includes(match.sportEventId)).map(shapeOf);
      },
      findGameTimes: async (gameIds) => {
        reads.push(`times:${gameIds.join(',')}`);
        return stored.findGameTimes(gameIds);
      },
      findStructuresBySportEvents: async (sportEventIds) => {
        reads.push(`structures:${sportEventIds.join(',')}`);
        return { matches: STORED.filter((match) => sportEventIds.includes(match.sportEventId)).map(shapeOf), slotTeams: new Map([['wild-card', [{ participantId: 'team-1', name: 'Bills' }]]]) };
      },
      countWeekGamesBySportEvents: async (sportEventIds) => {
        reads.push(`weekGames:${sportEventIds.join(',')}`);
        return stored.countWeekGamesBySportEvents(sportEventIds);
      },
      findMovedToSlots: async (matchIds) => {
        reads.push(`movedTo:${matchIds.join(',')}`);
        return stored.findMovedToSlots(matchIds);
      },
      findGameLocks: async (gameIds) => {
        reads.push(`locks:${gameIds.join(',')}`);
        return STORED.flatMap((match) => match.games).filter((game) => gameIds.includes(game.id)).map((game) => ({ id: game.id, sportEventId: game.sportEventId, locksAt: game.locksAt }));
      },
      findSchedulesBySportEvents: async (sportEventIds) => {
        reads.push(`schedules:${sportEventIds.join(',')}`);
        return STORED.filter((match) => sportEventIds.includes(match.sportEventId)).map(scheduleOf);
      },
      findSchedulesInSeasonSlots: async (sportEventIds, seasonSlotIds) => {
        reads.push(`slotSchedules:${sportEventIds.join(',')}:${seasonSlotIds.join(',')}`);
        return STORED.filter((match) => sportEventIds.includes(match.sportEventId) && seasonSlotIds.includes(match.slot.seasonSlotId)).map(scheduleOf);
      },
      findPostponedOrMoved: async (sportEventId) => {
        reads.push(`outOfSlot:${sportEventId}`);
        return stored.findPostponedOrMoved(sportEventId);
      },
      findGamesLockingAt: async (sportEventId, seasonSlotIds, locksAt) => {
        reads.push(`lockingAt:${sportEventId}:${seasonSlotIds.join(',')}:${locksAt.toISOString()}`);
        return stored.findGamesLockingAt(sportEventId, seasonSlotIds, locksAt);
      },
      findGamesInSlot: async (gameIds) => {
        reads.push(`gamesInSlot:${gameIds.join(',')}`);
        return stored.findGamesInSlot(gameIds);
      },
      findSquaresGames: async (sportEventId, now) => {
        reads.push(`squares:${sportEventId}`);
        return stored.findSquaresGames(sportEventId, now);
      },
      findSquaresGameSlot: async (sportEventIds, gameId, now) => {
        reads.push(`squaresSlot:${sportEventIds.join(',')}:${gameId}`);
        return stored.findSquaresGameSlot(sportEventIds, gameId, now);
      },
      findNextSquaresLocks: async (sportEventIds, now) => {
        reads.push(`squaresLocks:${sportEventIds.join(',')}`);
        return stored.findNextSquaresLocks(sportEventIds, now);
      },
      findSlotsStillToLock: async (sportEventIds, seasonSlotIds, now) => {
        reads.push(`slotsStillToLock:${sportEventIds.join(',')}:${seasonSlotIds.join(',')}`);
        return stored.findSlotsStillToLock(sportEventIds, seasonSlotIds, now);
      },
      findRoundCompletedAt: async (sportEventId, roundNumber) => {
        reads.push(`roundCompleted:${sportEventId}:${String(roundNumber)}`);
        return stored.findRoundCompletedAt(sportEventId, roundNumber);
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

    expect(locks).toEqual([{ id: game.id, sportEventId: 'event-1', locksAt: game.locksAt }]);
    expect(reads).toEqual([`locks:${game.id},no-such-game`]);
  });

  it('answers when each named Game locks and kicks off, whose Game it is, with no score, and leaves out a Game that is not found', async () => {
    const kickoff = new Date('2099-01-10T18:00:00.000Z');
    const { games, reads } = reader([WON, legacyMatch({ id: 'title', sportEventId: 'event-2', slot: DIVISIONAL, scheduledDate: kickoff })]);

    const times = await games.gameTimes(['title-g1', 'no-such-game']);

    expect(times).toEqual([{ id: 'title-g1', sportEventId: 'event-2', locksAt: kickoff, startsAt: kickoff }]);
    expect(reads).toEqual(['times:title-g1,no-such-game']);
  });

  it('hands out the events\' matches as shapes with the teams of each slot, from one read', async () => {
    const { games, reads } = reader();

    const structures = await games.matchStructures(['event-1', 'event-2']);

    expect(structures.matches.map((match) => match.id)).toEqual(['wild-card-1', 'wild-card-2', 'divisional-1', 'week-1']);
    expect(structures.slotTeams.get('wild-card')).toEqual([{ participantId: 'team-1', name: 'Bills' }]);
    expect(reads).toEqual(['structures:event-1,event-2']);
  });

  it('counts what each event\'s weeks offer from one count of all the events, and no game for an event with none', async () => {
    const { games, reads } = reader();

    const counts = await games.weekGameCounts(['event-1', 'event-9']);

    expect([...expectDefined(counts.get('event-1')).bySlotDefinition.values()].map(({ games: count }) => count)).toEqual([2, 1]);
    expect(expectDefined(counts.get('event-9')).bySlotDefinition.size).toBe(0);
    expect(reads).toEqual(['weekGames:event-1,event-9']);
  });

  it('names the slot a moved match is now played in, and leaves out a match that has not moved', async () => {
    const moved = legacyMatch({ id: 'moved', sportEventId: 'event-1', slot: WILD_CARD });
    const replayed = legacyMatch({ id: 'replayed', sportEventId: 'event-1', slot: DIVISIONAL });
    const { games, reads } = reader([{ ...moved, games: moved.games.map((game) => ({ ...game, movedToGameId: 'replayed-g1' })) }, replayed, WON]);

    const slots = await games.movedToSlots(['moved', WON.id]);

    expect([...slots].map(([matchId, slot]) => [matchId, slot.seasonSlotId])).toEqual([['moved', DIVISIONAL.seasonSlotId]]);
    expect(reads).toEqual([`movedTo:moved,${WON.id}`]);
  });

  it('names the slots whose matchups are known from one ask, leaving out one with a side still to be decided and reading no match', async () => {
    const waiting = legacyMatch({ id: 'divisional-9', sportEventId: 'event-1', roundNumber: 2, matchNumber: 9, status: MatchStatus.SCHEDULED, slot: DIVISIONAL, homeSportEventParticipantId: 'row-1', awaySportEventParticipantId: null });
    const { games, reads } = reader([...STORED, waiting]);

    expect(await games.slotsWithMatchupsKnown(['event-1'], [WILD_CARD.seasonSlotId, DIVISIONAL.seasonSlotId])).toEqual(new Set([WILD_CARD.seasonSlotId]));
    expect(reads).toEqual([`matchupsKnown:event-1:${WILD_CARD.seasonSlotId},${DIVISIONAL.seasonSlotId}`]);
  });

  it('names a postponed game and one moved to another slot, each with its slot and why its picks are void, and not a match with a Game still to play in its slot', async () => {
    const movedOf = (id: string, matchNumber: number, moved: readonly (string | null)[]) => {
      const match = legacyMatch({ id, sportEventId: 'event-1', matchNumber, slot: WILD_CARD });
      const game = expectDefined(match.games.at(0));
      return { ...match, games: moved.map((movedToGameId, index) => ({ ...game, id: `${id}-g${String(index + 1)}`, gameNumber: index + 1, movedToGameId })) };
    };
    const postponed = legacyMatch({ id: 'postponed', sportEventId: 'event-1', matchNumber: 4, status: MatchStatus.POSTPONED, slot: DIVISIONAL });
    const { games, reads } = reader([WON, movedOf('moved', 5, ['week-9-g1']), movedOf('one-leg-moved', 6, ['week-9-g2', null]), postponed]);

    expect((await games.gamesOutOfSlot('event-1')).sort((left, right) => (left.sportEventRoundMatchId < right.sportEventRoundMatchId ? -1 : 1))).toEqual([
      { sportEventRoundMatchId: 'moved', seasonSlotId: WILD_CARD.seasonSlotId, reason: PredictionVoidReason.GAME_MOVED },
      { sportEventRoundMatchId: 'postponed', seasonSlotId: DIVISIONAL.seasonSlotId, reason: PredictionVoidReason.GAME_POSTPONED },
    ]);
    expect(reads).toEqual(['outOfSlot:event-1']);
  });

  it('says why the games a slot closed at are not played there, asking only for those: not while one that locked with them is on, and never for a game of another lock that is postponed', async () => {
    const [first, later] = ['2026-01-10T18:00:00.000Z', '2026-01-11T18:00:00.000Z'].map((at) => new Date(at));
    const at = (id: string, matchNumber: number, scheduledDate: Date, status: MatchStatus) => legacyMatch({ id, sportEventId: 'event-1', matchNumber, slot: WILD_CARD, scheduledDate, status });
    const opener = at('opener', 1, first, MatchStatus.POSTPONED);
    const laterOn = at('later', 2, later, MatchStatus.SCHEDULED);

    const alone = reader([opener, laterOn]);
    expect(await alone.games.openingGamesOff('event-1', [WILD_CARD.seasonSlotId], first)).toBe(PredictionVoidReason.GAME_POSTPONED);
    expect(alone.reads).toEqual([`lockingAt:event-1:${WILD_CARD.seasonSlotId}:${first.toISOString()}`]);

    expect(await reader([opener, at('beside', 3, first, MatchStatus.SCHEDULED), laterOn]).games.openingGamesOff('event-1', [WILD_CARD.seasonSlotId], first)).toBeNull();
    expect(await reader([at('opener', 1, first, MatchStatus.SCHEDULED), at('later', 2, later, MatchStatus.POSTPONED)]).games.openingGamesOff('event-1', [WILD_CARD.seasonSlotId], first)).toBeNull();
    expect(await alone.games.openingGamesOff('event-1', [DIVISIONAL.seasonSlotId], first)).toBeNull();
    // Postponed, but the slot closed at the later game.
    expect(await alone.games.openingGamesOff('event-1', [WILD_CARD.seasonSlotId], later)).toBeNull();
  });

  it('says why a named Game is not played in its slot, asking about that Game alone, and nothing for one still on', async () => {
    const postponed = legacyMatch({ id: 'postponed', sportEventId: 'event-1', slot: WILD_CARD, status: MatchStatus.POSTPONED });
    const on = legacyMatch({ id: 'on', sportEventId: 'event-1', matchNumber: 2, slot: WILD_CARD });
    const { games, reads } = reader([postponed, on]);

    expect([await games.namedGamesOff(['postponed-g1']), await games.namedGamesOff(['on-g1'])]).toEqual([PredictionVoidReason.GAME_POSTPONED, null]);
    expect(reads).toEqual(['gamesInSlot:postponed-g1', 'gamesInSlot:on-g1']);
  });

  it('offers a squares contest the event\'s Games still to be played, the soonest to lock first and with no score, and says when each event\'s next one locks', async () => {
    const soon = new Date('2099-01-10T18:00:00.000Z');
    const later = new Date('2099-01-11T18:00:00.000Z');
    const open = (id: string, sportEventId: string, matchNumber: number, scheduledDate: Date | null) => legacyMatch({ id, sportEventId, matchNumber, slot: WILD_CARD, scheduledDate });
    const { games, reads } = reader([WON, open('later', 'event-1', 1, later), open('soon', 'event-1', 2, soon), open('no-lock', 'event-1', 3, null), open('elsewhere', 'event-2', 1, later)]);
    const now = new Date('2099-01-01T00:00:00.000Z');

    const choices = await games.squaresGameChoices('event-1', now);

    expect(choices.map(({ game }) => game.id)).toEqual(['soon-g1', 'later-g1']);
    expect(choices.some(({ game }) => 'sideResults' in game)).toBe(false);
    expect(await games.nextSquaresLocks(['event-1', 'event-2', 'event-9'], now)).toEqual(new Map([['event-1', soon], ['event-2', later]]));
    expect(reads).toEqual(['squares:event-1', 'squaresLocks:event-1,event-2,event-9']);
  });

  it('names the slot of the one Game a squares contest is sent, asking about that Game alone, and nothing for a Game no squares contest can be played on', async () => {
    const open = legacyMatch({ id: 'open', sportEventId: 'event-2', slot: DIVISIONAL, scheduledDate: new Date('2099-01-10T18:00:00.000Z') });
    const { games, reads } = reader([WON, open]);
    const now = new Date('2099-01-01T00:00:00.000Z');

    expect(await games.squaresGameSlot(['event-1', 'event-2'], 'open-g1', now)).toBe(DIVISIONAL.seasonSlotId);
    expect(await games.squaresGameSlot(['event-1'], expectDefined(WON.games.at(0)).id, now)).toBeNull();
    expect(reads).toEqual(['squaresSlot:event-1,event-2:open-g1', `squaresSlot:event-1:${expectDefined(WON.games.at(0)).id}`]);
  });

  it('names a slot while its last game is still to lock, passing over one postponed or cancelled and a slot with no lock', async () => {
    const [first, last, never] = ['2026-01-10T18:00:00.000Z', '2026-01-12T01:00:00.000Z', '2026-01-13T01:00:00.000Z'].map((at) => new Date(at));
    const { games, reads } = reader([
      legacyMatch({ id: 'first', sportEventId: 'event-1', slot: WILD_CARD, scheduledDate: first }),
      legacyMatch({ id: 'last', sportEventId: 'event-1', matchNumber: 2, slot: WILD_CARD, scheduledDate: last }),
      legacyMatch({ id: 'postponed', sportEventId: 'event-1', matchNumber: 3, slot: WILD_CARD, status: MatchStatus.POSTPONED, scheduledDate: never }),
      legacyMatch({ id: 'cancelled', sportEventId: 'event-1', matchNumber: 4, slot: WILD_CARD, status: MatchStatus.CANCELLED, scheduledDate: never }),
      WAITING,
    ]);

    const slotIds = [WILD_CARD.seasonSlotId, DIVISIONAL.seasonSlotId];
    expect(await games.slotsStillToLock(['event-1'], slotIds, new Date(last.getTime() - 1))).toEqual(new Set([WILD_CARD.seasonSlotId]));
    expect(await games.slotsStillToLock(['event-1'], slotIds, last)).toEqual(new Set());
    expect(reads).toEqual(Array.from({ length: 2 }, () => `slotsStillToLock:event-1:${slotIds.join(',')}`));
  });

  it('says when a round\'s last result went in, and nothing for a round with none', async () => {
    const at = new Date('2026-01-11T04:00:00.000Z');
    const { games, reads } = reader([
      legacyMatch({ id: 'first', sportEventId: 'event-1', status: MatchStatus.COMPLETED, slot: WILD_CARD, completedAt: new Date('2026-01-10T22:00:00.000Z') }),
      legacyMatch({ id: 'last', sportEventId: 'event-1', matchNumber: 2, status: MatchStatus.COMPLETED, slot: WILD_CARD, completedAt: at }),
      WAITING,
    ]);

    expect([await games.roundCompletedAt('event-1', 1), await games.roundCompletedAt('event-1', 2)]).toEqual([at, null]);
    expect(reads).toEqual(['roundCompleted:event-1:1', 'roundCompleted:event-1:2']);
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

  it('answers the one match an edit changed with its games as they are scheduled, and fails, naming it, for a match that is gone', async () => {
    const { games, reads } = reader();

    const match = await games.matchSchedule('divisional-1');

    expect([match.id, match.games.some((game) => 'sideResults' in game)]).toEqual(['divisional-1', false]);
    await expect(games.matchSchedule('no-such-match')).rejects.toThrow('Match no-such-match was not found.');
    expect(reads).toEqual(['matchSchedules:divisional-1', 'matchSchedules:no-such-match']);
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
