/**
 * Events' matches at each depth, against real Postgres. Their shape (#3953): what the offerings'
 * event checks and an offering's teams are answered from, in one read of every event asked about,
 * with no Game and no score. Their schedule and their results (#3964): which tables each read
 * touches, and that no read's statement count grows with the events or Games asked about.
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { LockSource, MatchStatus, PeriodKind, ProviderCode, SportEventStatus, matchSpread, openingRoundNumber } from '@poolmaster/shared/domain';
import { seedUnit } from '../../support/adapters-over';
import { expectDefined } from '../../support/expect-defined';
import { FED_FACTS } from '../../support/fed-facts';
import { createMatchRow, resultsOfEvents, rowSideTeam } from '../../support/match-rows';
import { writeGolfRounds } from '../golf-rounds';
import { cleanupTestData, getAppPrisma, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { DAY, seedEventWithField, seedFootballWeek } from '../list-route-seeds';
import { recordStatements, statementCounts, statementsNamingScores } from '../statement-log';
import { oneEventSlotId } from '../../support/test-slots';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const repository = () => integrationOwners().events.sportEventRoundMatches;
const games = () => integrationOwners().events.sportEventRoundMatchGames;

describe('PrismaSportEventRoundMatchRepository.findStructuresBySportEvents', () => {
  it('lists each team seated in an event\'s Season slot games once, in game and side order, leaving out an empty side, and nothing for an event with no games', async () => {
    const prisma = getPrisma();
    const { event, games } = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 7 * DAY), status: SportEventStatus.SCHEDULED });
    const [first, second] = games;
    const eventSlot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true } });
    const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true } });
    // A third game whose first team already plays the first game, and whose other side is still to be decided.
    await createMatchRow(prisma, {
      sportEventId: event.id,
      sportEventRoundId: round.id,
      sportEventSlotId: eventSlot.id,
      matchNumber: 3,
      teams: [expectDefined(rowSideTeam(expectDefined(first), 1)), null],
      isNeutralSite: false,
    });
    const nameOf = async (sportEventParticipantId: string | null) => (await prisma.sportEventParticipant.findUniqueOrThrow({
      where: { id: expectDefined(sportEventParticipantId) },
      select: { participant: { select: { id: true, name: true } } },
    })).participant;
    const seated = await Promise.all([first, first, second, second].map((game, index) => nameOf(rowSideTeam(expectDefined(game), (index % 2) + 1))));

    const { slotTeams } = await repository().findStructuresBySportEvents([event.id, randomUUID()]);

    expect(slotTeams.get(eventSlot.sportLeagueSeasonCompetitionSlotId)).toEqual(seated.map((team) => ({ participantId: team.id, name: team.name })));
    expect([...slotTeams.keys()]).toEqual([eventSlot.sportLeagueSeasonCompetitionSlotId]);
  });

  it('answers each event\'s head-to-head matches as the full read has them, less their Games, with one read of the matches and none of Games, results or period scores', async () => {
    const [week, knockout] = [
      await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 7 * DAY), status: SportEventStatus.SCHEDULED, played: 1 }),
      await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 14 * DAY), status: SportEventStatus.SCHEDULED, rounds: 2, final: true }),
    ];
    const eventIds = [week.event.id, knockout.event.id];
    const whole = await resultsOfEvents(repository(), eventIds);

    const { result, statements } = await recordStatements(() => repository().findStructuresBySportEvents(eventIds));

    expect(result.matches).toEqual(whole.map(({ games: _games, ...match }) => match));
    expect(result.matches).toHaveLength(5);
    expect(statementCounts(statements)).toEqual([['SELECT sport_event_round_matches', 1]]);
  });

  it('seats a golf round\'s competitors as its slot\'s teams but answers its FIELD match as no head-to-head match', async () => {
    const { event, field } = await seedEventWithField(2);
    await getPrisma().sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId: await oneEventSlotId(getPrisma(), event.id), roundNumber: 1, scheduledDate: event.startDate } });
    await writeGolfRounds(getPrisma(), event.id, [{ roundNumber: 1, scores: field.map((row, index) => ({ sportEventParticipantId: row.id, strokes: 70 + index, scoreToPar: index - 2 })) }]);
    const roundSlot = await getPrisma().sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, roundNumber: 1 }, select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } });
    const golfers = await getPrisma().sportEventParticipant.findMany({ where: { id: { in: field.map((row) => row.id) } }, select: { participant: { select: { id: true, name: true } } } });

    const { matches, slotTeams } = await repository().findStructuresBySportEvents([event.id]);

    expect(matches).toEqual([]);
    expect(slotTeams.get(roundSlot.eventSlot.sportLeagueSeasonCompetitionSlotId)?.map((team) => team.participantId).sort()).toEqual(golfers.map((row) => row.participant.id).sort());
  });

  it('reads nothing for no events', async () => {
    const { result, statements } = await recordStatements(() => repository().findStructuresBySportEvents([]));

    expect(result).toEqual({ matches: [], slotTeams: new Map() });
    expect(statements).toEqual([]);
  });
});

describe('PrismaSportEventRoundMatchRepository.countWeekGamesBySportEvents', () => {
  it('counts each event\'s games by slot definition, those without a spread and its opening round\'s undecided ones, leaving out a cancelled game, as counting the matches\' shapes gives, in four statements, and nothing for an event with no games (#3956)', async () => {
    const prisma = getPrisma();
    const { event, games } = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 7 * DAY), status: SportEventStatus.SCHEDULED, rounds: 2, final: true });
    const [first, second] = games;
    await prisma.sportEventRoundMatch.update({ where: { id: expectDefined(first).id }, data: { status: MatchStatus.CANCELLED } });
    await prisma.sportEventRoundMatchSide.updateMany({ where: { sportEventRoundMatchId: expectDefined(second).id, sideNumber: 1 }, data: { spread: -3.5 } });
    const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, roundNumber: 1 }, select: { id: true, sportEventSlotId: true } });
    // An opening round game still waiting on a side.
    await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 9, teams: [expectDefined(rowSideTeam(expectDefined(second), 1)), null], isNeutralSite: false });
    const empty = randomUUID();
    const played = (await repository().findStructuresBySportEvents([event.id])).matches.filter((match) => match.status !== MatchStatus.CANCELLED);
    const opening = openingRoundNumber(played);
    const expected = new Map<string, { games: number; withoutSpread: number }>();
    for (const match of played) {
      const counts = expected.get(match.slot.slotDefinitionId) ?? { games: 0, withoutSpread: 0 };
      expected.set(match.slot.slotDefinitionId, { games: counts.games + 1, withoutSpread: counts.withoutSpread + (matchSpread(match) === null ? 1 : 0) });
    }

    const { result, statements } = await recordStatements(() => repository().countWeekGamesBySportEvents([event.id, empty]));

    expect(result.get(event.id)).toEqual({
      bySlotDefinition: expected,
      undecidedOpeningRound: played.filter((match) => match.roundNumber === opening && match.sides.some((side) => side.sportEventParticipantId === null)).length,
    });
    expect(result.get(event.id)?.undecidedOpeningRound).toBe(1);
    expect([...expected.values()].reduce((sum, counts) => sum + counts.withoutSpread, 0)).toBeGreaterThan(0);
    expect(result.get(empty)).toEqual({ bySlotDefinition: new Map(), undecidedOpeningRound: 0 });
    expect(statements).toHaveLength(4);
    expect(await repository().countWeekGamesBySportEvents([])).toEqual(new Map());
  });
});

/** The statements a read ran, as the tables it selected from. */
const tablesRead = (statements: Parameters<typeof statementCounts>[0]) => statementCounts(statements).map(([statement]) => statement);

/** Football weeks of two games each, the first game of each played, with their Games' ids. */
async function seedWeeks(count: number) {
  const weeks = [];
  for (let index = 0; index < count; index += 1) {
    weeks.push(await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + (7 + index) * DAY), status: SportEventStatus.SCHEDULED, played: 1 }));
  }
  const eventIds = weeks.map((week) => week.event.id);
  const games = await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventId: { in: eventIds } }, select: { id: true }, orderBy: { id: 'asc' } });
  return { eventIds, gameIds: games.map((game) => game.id) };
}

/** A golf event with one round played, whose match is a FIELD match and no head-to-head one. */
async function seedGolfRound(): Promise<string> {
  const { event, field } = await seedEventWithField(2);
  await getPrisma().sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId: await oneEventSlotId(getPrisma(), event.id), roundNumber: 1, scheduledDate: event.startDate } });
  await writeGolfRounds(getPrisma(), event.id, [{ roundNumber: 1, scores: field.map((row, index) => ({ sportEventParticipantId: row.id, strokes: 70 + index, scoreToPar: index - 2 })) }]);
  return event.id;
}

/** The feed's ids on an event's Games, each `feed-` and the Game's own id. */
async function mapGames(sportEventId: string, gameIds: readonly string[]): Promise<void> {
  await seedUnit(getPrisma(), () => games().applySync({
    enterableFacts: FED_FACTS, sportEventId, providerCode: ProviderCode.BALLDONTLIE, created: [], moved: [], rescheduled: [], scores: [], periods: [],
    mapped: gameIds.map((id) => ({ sportEventRoundMatchGameId: id, externalId: `feed-${id}` })),
  }));
}

describe('PrismaSportEventRoundMatchRepository.findSchedulesBySportEvents', () => {
  it('reads the matches, their Games and where each side plays, and no score or period score, in one statement for one event as for ten', async () => {
    const { eventIds } = await seedWeeks(10);

    const one = await recordStatements(() => repository().findSchedulesBySportEvents(eventIds.slice(0, 1)));
    const ten = await recordStatements(() => repository().findSchedulesBySportEvents(eventIds));

    expect(one.result).toHaveLength(2);
    expect(ten.result).toHaveLength(20);
    for (const { statements } of [one, ten]) {
      expect(statements).toHaveLength(1);
      const { sql } = expectDefined(statements[0]);
      expect(sql).toContain('"sport_event_round_match_games"');
      // The side result rows are read for where each side plays alone.
      expect(sql).toContain('"home_away"');
      expect(sql).not.toContain('"score"');
      expect(sql).not.toContain('sport_event_round_match_game_side_result_period_scores');
    }
  });

  it('leaves out a golf round\'s FIELD match', async () => {
    expect(await repository().findSchedulesBySportEvents([await seedGolfRound()])).toEqual([]);
  });
});

describe('PrismaSportEventRoundMatchRepository.findSchedulesInSeasonSlots and findSchedulesByMatchIds', () => {
  it('read the named slots\' or matches\' schedules in one statement that names no score, for one as for ten, and leave out a golf round\'s FIELD match', async () => {
    const { eventIds } = await seedWeeks(10);
    const golf = await seedGolfRound();
    const every = await repository().findShapesBySportEvents(eventIds);
    const first = expectDefined(every[0]);
    const slotIds = [...new Set(every.map((match) => match.slot.seasonSlotId))];
    const golfMatch = await getPrisma().sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId: golf }, select: { id: true, sportEventRound: { select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } } } });

    const oneSlot = await recordStatements(() => repository().findSchedulesInSeasonSlots([first.sportEventId], [first.slot.seasonSlotId]));
    const tenSlots = await recordStatements(() => repository().findSchedulesInSeasonSlots([...eventIds, golf], [...slotIds, golfMatch.sportEventRound.eventSlot.sportLeagueSeasonCompetitionSlotId]));
    const oneMatch = await recordStatements(() => repository().findSchedulesByMatchIds([first.id]));
    const tenMatches = await recordStatements(() => repository().findSchedulesByMatchIds([...every.map((match) => match.id), golfMatch.id]));

    expect([oneSlot, tenSlots, oneMatch, tenMatches].map(({ result }) => result.length)).toEqual([2, 20, 1, 20]);
    expect([oneSlot, tenSlots, oneMatch, tenMatches].map(({ statements }) => statements.length)).toEqual([1, 1, 1, 1]);
    expect(statementsNamingScores([...tenSlots.statements, ...tenMatches.statements])).toEqual([]);
  });
});

describe('PrismaSportEventRoundMatchRepository.findResultsInSeasonSlot and PrismaSlotResultsBatchRepository.findResultsOfSlots', () => {
  it('read one slot\'s results, or ten slots\' in the same number of statements, and leave out a golf round\'s FIELD match', async () => {
    const { eventIds } = await seedWeeks(10);
    const golf = await seedGolfRound();
    const every = await resultsOfEvents(repository(), eventIds);
    const slots = [...new Map(every.map((match) => [match.slot.seasonSlotId, { sportEventId: match.sportEventId, seasonSlotId: match.slot.seasonSlotId }])).values()];
    const golfSlot = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: golf }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    const batch = integrationAdapters(getAppPrisma()).slotResultsBatch;
    const first = expectDefined(slots[0]);

    const single = await recordStatements(() => repository().findResultsInSeasonSlot(first.sportEventId, first.seasonSlotId));
    const one = await recordStatements(() => batch.findResultsOfSlots([first]));
    const ten = await recordStatements(() => batch.findResultsOfSlots([...slots, { sportEventId: golf, seasonSlotId: golfSlot.sportLeagueSeasonCompetitionSlotId }]));

    expect(single.result).toEqual(every.filter((match) => match.sportEventId === first.sportEventId));
    expect(one.result).toEqual(single.result);
    expect(ten.result).toHaveLength(20);
    expect(statementCounts(ten.statements)).toEqual(statementCounts(one.statements));
    expect(statementCounts(one.statements)).toEqual(statementCounts(single.statements));
  });
});

describe('PrismaSportEventRoundMatchGameRepository provider ids', () => {
  it('reads the ids of an event\'s Games in one statement that names no score', async () => {
    const { eventIds, gameIds } = await seedWeeks(1);
    const sportEventId = expectDefined(eventIds[0]);
    await mapGames(sportEventId, gameIds);

    const { result, statements } = await recordStatements(() => games().findProviderIdsBySportEvent(sportEventId, ProviderCode.BALLDONTLIE));

    expect(result).toEqual(gameIds.map((gameId) => ({ gameId, externalId: `feed-${gameId}` })));
    expect(statements).toHaveLength(1);
    expect(expectDefined(statements[0]).sql).not.toContain('side_result');
  });

  it('reads only the Games that hold the asked ids, in one statement for one id or all of them, naming no score', async () => {
    const { eventIds, gameIds } = await seedWeeks(1);
    const sportEventId = expectDefined(eventIds[0]);
    await mapGames(sportEventId, gameIds);
    const [asked] = gameIds;

    const one = await recordStatements(() => games().findGameIdsByProviderExternalIds(sportEventId, ProviderCode.BALLDONTLIE, [`feed-${asked}`]));
    const all = await recordStatements(() => games().findGameIdsByProviderExternalIds(sportEventId, ProviderCode.BALLDONTLIE, gameIds.map((gameId) => `feed-${gameId}`)));

    expect(one.result).toEqual([{ gameId: asked, externalId: `feed-${asked}` }]);
    expect(all.result).toHaveLength(gameIds.length);
    expect([one.statements.length, all.statements.length]).toEqual([1, 1]);
    expect(expectDefined(one.statements[0]).sql).not.toContain('side_result');
  });

  it('asks which of twenty ids another event holds in the same one statement as for two', async () => {
    const { eventIds, gameIds } = await seedWeeks(10);
    const asking = expectDefined(eventIds[0]);

    const two = await recordStatements(() => games().findProviderIdsHeldElsewhere(asking, ProviderCode.BALLDONTLIE, gameIds.slice(0, 2)));
    const twenty = await recordStatements(() => games().findProviderIdsHeldElsewhere(asking, ProviderCode.BALLDONTLIE, gameIds));

    expect([two.statements.length, twenty.statements.length]).toEqual([1, 1]);
  });
});

describe('PrismaSportEventRoundMatchRepository.findResultsBySportEvent', () => {
  it('reads one event\'s matches with their results, period scores included, and leaves out a golf round\'s FIELD match', async () => {
    const { eventIds } = await seedWeeks(2);
    const golf = await seedGolfRound();

    const { result, statements } = await recordStatements(() => repository().findResultsBySportEvent(expectDefined(eventIds[0])));

    expect(result.map((match) => match.sportEventId)).toEqual([eventIds[0], eventIds[0]]);
    expect(result).toHaveLength(2);
    expect(tablesRead(statements)).toContain('SELECT sport_event_round_match_game_side_result_period_scores');
    expect(await repository().findResultsBySportEvent(golf)).toEqual([]);
  });
});

describe('PrismaSportEventRoundMatchRepository.findResultsByGameIds', () => {
  it('reads the named Games in the same statements for two ids as for twenty, and nothing for none', async () => {
    const { gameIds } = await seedWeeks(10);

    const two = await recordStatements(() => repository().findResultsByGameIds(gameIds.slice(0, 2)));
    const twenty = await recordStatements(() => repository().findResultsByGameIds(gameIds));
    const none = await recordStatements(() => repository().findResultsByGameIds([]));

    expect(two.result.map(({ game }) => game.id)).toEqual(gameIds.slice(0, 2));
    expect(twenty.result.map(({ game }) => game.id)).toEqual(gameIds);
    expect(statementCounts(twenty.statements)).toEqual(statementCounts(two.statements));
    expect(none).toEqual({ result: [], statements: [] });
  });
});

describe('PrismaSportEventRoundMatchRepository.findScheduledGames', () => {
  it('reads the named Games in one statement that names no score, the same for one id as for twenty, leaves out a golf round\'s FIELD Game, and reads nothing for none', async () => {
    const { gameIds } = await seedWeeks(10);
    const fieldGame = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: await seedGolfRound() }, select: { id: true } });

    const one = await recordStatements(() => repository().findScheduledGames(gameIds.slice(0, 1)));
    const twenty = await recordStatements(() => repository().findScheduledGames([...gameIds, fieldGame.id]));
    const none = await recordStatements(() => repository().findScheduledGames([]));

    expect([one, twenty].map(({ result, statements }) => [result.length, statements.length])).toEqual([[1, 1], [20, 1]]);
    expect(statementsNamingScores(twenty.statements)).toEqual([]);
    expect(none).toEqual({ result: [], statements: [] });
  });
});

describe('PrismaSportEventRoundMatchRepository reads of one match and one round (#4052)', () => {
  it('read one match, by its place or its id, and one round\'s matches in the same statements for a week of 2 games as of 16, the place and the round\'s yes or no in one', async () => {
    const readsOf = async (games: number) => {
      const { event } = await seedFootballWeek({ games, startDate: new Date(Date.now() + 7 * DAY), status: SportEventStatus.SCHEDULED });
      const place = await recordStatements(() => repository().findShapeAtPlace(event.id, { roundNumber: 1, matchNumber: 2 }));
      const match = await recordStatements(() => repository().findMatchResults(expectDefined(place.result).id));
      const round = await recordStatements(() => repository().findResultsInRound(event.id, 1));
      const begun = await recordStatements(() => repository().roundHoldsPeriodScore(event.id, 1));
      expect([match.result?.id, round.result.length, begun.result]).toEqual([expectDefined(place.result).id, games, false]);
      return [place, match, round, begun].map(({ statements }) => statements.length);
    };

    const small = await readsOf(2);

    expect([small[0], small[3]]).toEqual([1, 1]);
    expect(await readsOf(16)).toEqual(small);
  });
});

describe('PrismaSportEventRoundMatchRepository.countBySportEvents', () => {
  it('counts the events\' games in one statement that reads no side, Game or result, the same for one event as for ten, and does not count a golf round\'s FIELD match', async () => {
    const { eventIds } = await seedWeeks(10);
    const { event, field } = await seedEventWithField(2);
    await getPrisma().sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId: await oneEventSlotId(getPrisma(), event.id), roundNumber: 1, scheduledDate: event.startDate } });
    await writeGolfRounds(getPrisma(), event.id, [{ roundNumber: 1, scores: field.map((row, index) => ({ sportEventParticipantId: row.id, strokes: 70 + index, scoreToPar: index - 2 })) }]);

    const one = await recordStatements(() => repository().countBySportEvents(eventIds.slice(0, 1)));
    const ten = await recordStatements(() => repository().countBySportEvents([...eventIds, event.id]));

    expect(one.result).toEqual([{ sportEventId: eventIds[0], matches: 2 }]);
    expect([...ten.result].sort((left, right) => left.sportEventId.localeCompare(right.sportEventId))).toEqual([...eventIds].sort().map((sportEventId) => ({ sportEventId, matches: 2 })));
    expect(ten.statements).toHaveLength(1);
    expect(statementCounts(ten.statements)).toEqual(statementCounts(one.statements));
    expect(tablesRead(ten.statements)).toEqual(['SELECT sport_event_round_matches']);
  });
});

describe('PrismaSportEventRoundMatchRepository.findSeatedFieldRowIds', () => {
  it('reads the asked rows\' sides in one statement, the same for two rows as for twenty, and does not seat a golfer of a FIELD round', async () => {
    const { eventIds } = await seedWeeks(1);
    const sportEventId = expectDefined(eventIds[0]);
    const sides = await getPrisma().sportEventRoundMatchSide.findMany({ where: { sportEventId }, select: { sportEventParticipantId: true } });
    const seated = sides.flatMap((side) => (side.sportEventParticipantId === null ? [] : [side.sportEventParticipantId])).sort();
    const { event, field } = await seedEventWithField(2);
    await getPrisma().sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId: await oneEventSlotId(getPrisma(), event.id), roundNumber: 1, scheduledDate: event.startDate } });
    await writeGolfRounds(getPrisma(), event.id, [{ roundNumber: 1, scores: field.map((row, index) => ({ sportEventParticipantId: row.id, strokes: 70 + index, scoreToPar: index - 2 })) }]);

    const two = await recordStatements(() => repository().findSeatedFieldRowIds(sportEventId, seated.slice(0, 2)));
    const twenty = await recordStatements(() => repository().findSeatedFieldRowIds(sportEventId, [...seated, ...Array.from({ length: 16 }, () => randomUUID())]));

    expect(two.result).toEqual(seated.slice(0, 2));
    expect(twenty.result).toEqual(seated);
    expect(twenty.statements).toHaveLength(1);
    expect(statementCounts(twenty.statements)).toEqual(statementCounts(two.statements));
    expect(await repository().findSeatedFieldRowIds(event.id, field.map((row) => row.id))).toEqual([]);
  });
});

describe('PrismaSportEventRoundMatchRepository.findShapesInSeasonSlots', () => {
  it('reads only the named slots\' matches of the asked events, in one statement that reads no Game or result, the same for one event and slot as for ten', async () => {
    const { eventIds } = await seedWeeks(10);
    const sportEventId = expectDefined(eventIds[0]);
    const every = (await repository().findStructuresBySportEvents(eventIds)).matches;
    const mine = every.filter((match) => match.sportEventId === sportEventId);
    const mySlot = expectDefined(mine[0]).slot.seasonSlotId;
    const slotIds = [...new Set(every.map((match) => match.slot.seasonSlotId))];

    const one = await recordStatements(() => repository().findShapesInSeasonSlots([sportEventId], [mySlot]));
    const ten = await recordStatements(() => repository().findShapesInSeasonSlots([sportEventId], slotIds));
    const tenEvents = await recordStatements(() => repository().findShapesInSeasonSlots(eventIds, slotIds));
    const others = await repository().findShapesInSeasonSlots([sportEventId], slotIds.filter((id) => id !== mySlot));

    expect(slotIds).toHaveLength(10);
    expect(one.result).toEqual(mine);
    expect(ten.result).toEqual(mine);
    expect(others).toEqual([]);
    // Ten events' slots in one ask: every match, each event's in order, still one statement.
    expect(tenEvents.result).toHaveLength(every.length);
    expect(tenEvents.result.filter((match) => match.sportEventId === sportEventId)).toEqual(mine);
    expect(tenEvents.statements).toHaveLength(1);
    expect(statementCounts(tenEvents.statements)).toEqual(statementCounts(one.statements));
    expect(ten.statements).toHaveLength(1);
    expect(statementCounts(ten.statements)).toEqual(statementCounts(one.statements));
    expect(tablesRead(ten.statements)).not.toContain('SELECT sport_event_round_match_games');
  });
});

describe('PrismaSportEventRoundMatchRepository.findShapesBySportEvents', () => {
  it('reads the asked events\' matches in one statement that reads no Game, result or slot team, the same for one event as for ten, and leaves out a golf round\'s FIELD match', async () => {
    const { eventIds } = await seedWeeks(10);
    const { event, field } = await seedEventWithField(2);
    await getPrisma().sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId: await oneEventSlotId(getPrisma(), event.id), roundNumber: 1, scheduledDate: event.startDate } });
    await writeGolfRounds(getPrisma(), event.id, [{ roundNumber: 1, scores: field.map((row, index) => ({ sportEventParticipantId: row.id, strokes: 70 + index, scoreToPar: index - 2 })) }]);
    const every = (await repository().findStructuresBySportEvents(eventIds)).matches;

    const one = await recordStatements(() => repository().findShapesBySportEvents(eventIds.slice(0, 1)));
    const ten = await recordStatements(() => repository().findShapesBySportEvents([...eventIds, event.id]));

    expect(one.result).toEqual(every.filter((match) => match.sportEventId === eventIds[0]));
    expect([...ten.result].sort((left, right) => left.id.localeCompare(right.id))).toEqual([...every].sort((left, right) => left.id.localeCompare(right.id)));
    expect(ten.statements).toHaveLength(1);
    expect(statementCounts(ten.statements)).toEqual(statementCounts(one.statements));
    expect(tablesRead(ten.statements)).not.toContain('SELECT sport_event_round_match_games');
  });
});

describe('PrismaSportEventRoundMatchRepository.findGameTimes', () => {
  it('reads the named Games\' locks and kickoffs in one statement of the Games and their matches, the same for two ids as for twenty', async () => {
    const { gameIds } = await seedWeeks(10);

    const two = await recordStatements(() => repository().findGameTimes(gameIds.slice(0, 2)));
    const twenty = await recordStatements(() => repository().findGameTimes(gameIds));

    expect(two.result.map((game) => game.id)).toEqual(gameIds.slice(0, 2));
    const rows = await getPrisma().sportEventRoundMatchGame.findMany({ where: { id: { in: gameIds } }, select: { id: true, sportEventId: true, locksAt: true, match: { select: { scheduledDate: true } } }, orderBy: { id: 'asc' } });
    expect(twenty.result).toEqual(rows.map(({ match, ...game }) => ({ ...game, startsAt: match.scheduledDate })));
    expect(twenty.statements).toHaveLength(1);
    expect(statementCounts(twenty.statements)).toEqual(statementCounts(two.statements));
    expect(statementsNamingScores(twenty.statements)).toEqual([]);
  });

  it('answers a series\' Game 2 with its own kickoff, not its match\'s', async () => {
    const { gameIds } = await seedWeeks(1);
    const later = new Date('2030-01-05T20:00:00.000Z');
    const gameId = expectDefined(gameIds[0]);
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: gameId }, data: { gameNumber: 2, scheduledDate: later } });

    expect((await repository().findGameTimes([gameId])).map((game) => game.startsAt)).toEqual([later]);
  });
});

describe('PrismaSportEventRoundMatchRepository.findGameLocks', () => {
  it('reads the named Games\' locks in one statement of the Games alone, the same for two ids as for twenty', async () => {
    const { gameIds } = await seedWeeks(10);

    const two = await recordStatements(() => repository().findGameLocks(gameIds.slice(0, 2)));
    const twenty = await recordStatements(() => repository().findGameLocks(gameIds));

    expect(two.result.map((lock) => lock.id)).toEqual(gameIds.slice(0, 2));
    expect(twenty.result).toEqual(await getPrisma().sportEventRoundMatchGame.findMany({ where: { id: { in: gameIds } }, select: { id: true, sportEventId: true, locksAt: true }, orderBy: { id: 'asc' } }));
    expect(statementCounts(twenty.statements)).toEqual(statementCounts(two.statements));
    expect(tablesRead(twenty.statements)).toEqual(['SELECT sport_event_round_match_games']);
  });
});

/** The Season slots the events' games are played in. */
async function slotsOf(eventIds: readonly string[]) {
  const slots = await getPrisma().sportEventSlot.findMany({ where: { sportEventId: { in: [...eventIds] } }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  return slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId);
}

describe('the narrow asks of an event\'s games (#4064)', () => {
  it('findSlotsWithMatchupsKnown answers a slot whose games not cancelled all have both teams, not one with no game, every game cancelled, a side to be decided or a FIELD round, in one statement that selects no match, for 2 slots as for 20 (#4103)', async () => {
    const { eventIds } = await seedWeeks(20);
    const [waiting, called, partly, unplaced] = [2, 3, 4, 5].map((index) => expectDefined(eventIds[index]));
    const golf = await seedGolfRound();
    const prisma = getPrisma();
    const slotIds = await slotsOf([...eventIds, golf]);
    const gameOf = (sportEventId: string) => prisma.sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId, status: MatchStatus.SCHEDULED }, select: { id: true } });
    const undecide = async (id: string) => prisma.sportEventRoundMatchSide.updateMany({ where: { sportEventRoundMatchId: id, sideNumber: 1 }, data: { sportEventParticipantId: null } });
    await undecide((await gameOf(waiting)).id);
    await prisma.sportEventRoundMatch.updateMany({ where: { sportEventId: called }, data: { status: MatchStatus.CANCELLED } });
    const calledOff = await gameOf(partly);
    await undecide(calledOff.id);
    await prisma.sportEventRoundMatch.update({ where: { id: calledOff.id }, data: { status: MatchStatus.CANCELLED } });
    await prisma.sportEventRoundMatch.deleteMany({ where: { sportEventId: unplaced } });

    const two = await recordStatements(() => repository().findSlotsWithMatchupsKnown(eventIds.slice(0, 2), slotIds));
    const twenty = await recordStatements(() => repository().findSlotsWithMatchupsKnown([...eventIds, golf], slotIds));

    expect(two.result).toEqual((await slotsOf(eventIds.slice(0, 2))).sort());
    expect(twenty.result).toEqual((await slotsOf(eventIds.filter((id) => ![waiting, called, unplaced].includes(id)))).sort());
    for (const { statements } of [two, twenty]) expect(statementCounts(statements)).toEqual([['SELECT sport_event_slots', 1]]);
  });

  it('findPostponedOrMoved reads a postponed match alone, in one statement that names no score', async () => {
    const { eventIds } = await seedWeeks(1);
    const sportEventId = expectDefined(eventIds[0]);
    const postponed = await getPrisma().sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId, status: MatchStatus.SCHEDULED }, select: { id: true } });
    await getPrisma().sportEventRoundMatch.update({ where: { id: postponed.id }, data: { status: MatchStatus.POSTPONED } });

    const { result, statements } = await recordStatements(() => repository().findPostponedOrMoved(sportEventId));

    expect(result).toEqual([{ id: postponed.id, seasonSlotId: (await slotsOf([sportEventId]))[0], status: MatchStatus.POSTPONED, games: [{ movedToGameId: null }] }]);
    expect(statements).toHaveLength(1);
    expect(statementsNamingScores(statements)).toEqual([]);
  });

  it('findFirstLockingGames asks when the first Game locks and then for the Games locking then, two statements of the Games however many the event has, and findGamesInSlot one; neither names a score, and a golf round\'s FIELD Game is never answered (#3440)', async () => {
    const prisma = getPrisma();
    const { eventIds } = await seedWeeks(1);
    const sportEventId = expectDefined(eventIds[0]);
    const golf = await seedGolfRound();
    const locksAt = new Date(Date.now() - DAY);
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventId: { in: [sportEventId, golf] } }, data: { locksAt: new Date(locksAt.getTime() + DAY), lockSource: LockSource.START_TIME } });
    const opener = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId }, select: { id: true } });
    await prisma.sportEventRoundMatchGame.update({ where: { id: opener.id }, data: { locksAt, status: MatchStatus.POSTPONED } });

    const slotIds = await slotsOf([sportEventId]);
    const first = await recordStatements(() => repository().findFirstLockingGames(sportEventId, slotIds));
    const named = await recordStatements(() => repository().findGamesInSlot([opener.id]));

    const off = [{ id: opener.id, status: MatchStatus.POSTPONED, movedToGameId: null }];
    expect([first.result, named.result]).toEqual([off, off]);
    expect(statementCounts(first.statements)).toEqual([['SELECT sport_event_round_match_games', 2]]);
    expect(statementCounts(named.statements)).toEqual([['SELECT sport_event_round_match_games', 1]]);
    expect(statementsNamingScores([...first.statements, ...named.statements])).toEqual([]);
    expect(await repository().findFirstLockingGames(golf, await slotsOf([golf]))).toEqual([]);
  });

  it('findSquaresGames, findSquaresGameSlot and findNextSquaresLocks each answer in one statement that reads no score, leaving out a slot that takes no squares, a Game with no lock and a golf round\'s FIELD Game, and keeping one with only a shoot-out scored', async () => {
    const prisma = getPrisma();
    const { eventIds } = await seedWeeks(10);
    const golf = await seedGolfRound();
    const now = new Date();
    const locksAt = new Date(now.getTime() + DAY);
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventId: { in: [...eventIds, golf] } }, data: { locksAt, lockSource: LockSource.START_TIME } });
    const [first, second] = [expectDefined(eventIds[0]), expectDefined(eventIds[1])];
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventId: second }, data: { locksAt: null, lockSource: null } });
    const open = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: first, status: MatchStatus.SCHEDULED }, select: { id: true, sideResults: { select: { id: true } } } });
    await prisma.sportEventRoundMatchGameSideResultPeriodScore.create({ data: { sportEventRoundMatchGameSideResultId: expectDefined(open.sideResults[0]).id, kind: PeriodKind.SHOOTOUT, periodNumber: 1, score: 4 } });

    const choices = await recordStatements(() => repository().findSquaresGames(first, now));
    const one = await recordStatements(() => repository().findNextSquaresLocks([first], now));
    const ten = await recordStatements(() => repository().findNextSquaresLocks([...eventIds, golf], now));

    expect(choices.result.map(({ game }) => game.id)).toEqual([open.id]);
    expect(choices.statements).toHaveLength(1);
    expect(choices.result.some(({ game }) => 'sideResults' in game)).toBe(false);
    expect(one.result).toEqual([{ sportEventId: first, locksAt }]);
    expect(ten.result.map((next) => next.sportEventId)).toEqual(eventIds.filter((id) => id !== second).sort());
    expect(ten.statements).toHaveLength(1);
    expect(await repository().findSquaresGames(golf, now)).toEqual([]);

    const [firstSlot] = await slotsOf([first]);
    const named = await recordStatements(() => repository().findSquaresGameSlot([...eventIds, golf], open.id, now));
    expect(named.result).toBe(firstSlot);
    expect(named.statements).toHaveLength(1);
    const golfGame = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: golf }, select: { id: true } });
    expect(await repository().findSquaresGameSlot([golf], golfGame.id, now)).toBeNull();

    // The slot's own answer: a two-legged tie or a short series takes no squares.
    const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: first }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
    await prisma.sportLeagueCompetitionSlot.update({ where: { id: slot.seasonSlot.sportLeagueCompetitionSlotId }, data: { squaresEligible: false } });
    try {
      expect([await repository().findSquaresGames(first, now), await repository().findSquaresGameSlot([first], open.id, now), await repository().findNextSquaresLocks([first], now)]).toEqual([[], null, []]);
    } finally {
      await prisma.sportLeagueCompetitionSlot.update({ where: { id: slot.seasonSlot.sportLeagueCompetitionSlotId }, data: { squaresEligible: true } });
    }
  });

  it('findSlotsStillToLock names each slot with a game still to lock in one statement that answers one row a slot, however many weeks and games, and passes over a cancelled or postponed game, one with no lock and a golf round\'s FIELD Game', async () => {
    const prisma = getPrisma();
    const { eventIds } = await seedWeeks(10);
    const golf = await seedGolfRound();
    const slotIds = await slotsOf([...eventIds, golf]);
    const [early, late] = [new Date(Date.now() - DAY), new Date(Date.now() + DAY)];
    // Each week's played game locked first, and the one still to come locks last.
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventId: { in: [...eventIds, golf] } }, data: { locksAt: early, lockSource: LockSource.START_TIME } });
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventId: { in: eventIds }, status: MatchStatus.SCHEDULED }, data: { locksAt: late } });
    const [cancelled, postponed, untimed] = [expectDefined(eventIds[0]), expectDefined(eventIds[1]), expectDefined(eventIds[2])];
    await prisma.sportEventRoundMatch.updateMany({ where: { sportEventId: cancelled, status: MatchStatus.SCHEDULED }, data: { status: MatchStatus.CANCELLED } });
    await prisma.sportEventRoundMatch.updateMany({ where: { sportEventId: postponed, status: MatchStatus.SCHEDULED }, data: { status: MatchStatus.POSTPONED } });
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventId: untimed }, data: { locksAt: null, lockSource: null } });

    const now = new Date();
    const two = await recordStatements(() => repository().findSlotsStillToLock(eventIds.slice(0, 2), slotIds, now));
    const ten = await recordStatements(() => repository().findSlotsStillToLock([...eventIds, golf], slotIds, now));
    const stillToLock = await slotsOf(eventIds.filter((id) => id !== cancelled && id !== postponed && id !== untimed));

    expect(two.result).toEqual([]);
    expect(ten.result).toEqual([...stillToLock].sort());
    // Before the games already locked did, every week but the one with no lock had one to come.
    expect(await repository().findSlotsStillToLock([...eventIds, golf], slotIds, new Date(early.getTime() - 1))).toHaveLength(eventIds.length - 1);
    expect(two.statements).toHaveLength(1);
    expect(ten.statements).toHaveLength(1);
    expect(statementsNamingScores(ten.statements)).toEqual([]);
  });

  it('findRoundCompletedAt answers from one statement that reads no side or result, and nothing for a golf round', async () => {
    const { eventIds } = await seedWeeks(1);
    const golf = await seedGolfRound();
    const sportEventId = expectDefined(eventIds[0]);
    const completedAt = new Date('2026-01-11T04:00:00.000Z');
    await getPrisma().sportEventRoundMatchGame.updateMany({ where: { sportEventId, status: MatchStatus.COMPLETED }, data: { completedAt } });

    const { result, statements } = await recordStatements(() => repository().findRoundCompletedAt(sportEventId, 1));

    expect(result).toEqual(completedAt);
    expect(statements).toHaveLength(1);
    expect(tablesRead(statements)).toEqual(['SELECT sport_event_round_match_games']);
    expect(await repository().findRoundCompletedAt(golf, 1)).toBeNull();
  });
});
