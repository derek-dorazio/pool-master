import { TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { JobStartedAs, BackgroundJobType, HomeAway, ProviderCode, JobTrigger, MatchEnding, MatchSideOutcome, MatchStatus, PeriodKind, matchCompletedAt, matchIsNeutralSite, Sport, gameNumbered, homeAwayOf, matchSpread, shootoutScoreOf, sideParticipantId, gameScoreOf, StartPrecision } from '@poolmaster/shared/domain';
import type { SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import type { MatchResultWrite, MatchSideWrite, SportEventRoundMatchWrite } from '@poolmaster/shared/db';
import { expectDefined } from '../../support/expect-defined';
import { createFieldRows } from '../../support/field-row-seeds';
import { FED_FACTS, FEED_SOURCE, ADMIN_FIELD_FACTS } from '../../support/fed-facts';
import { recordStatements, StatementVerb, statementsOn } from '../statement-log';
import {
  cleanupTestData,
  createTestUser,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withBackgroundJobsFailing,
  eachCallAsWriteRoute,
  asWriteRoute,
  integrationOwners,
} from '../helpers';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { eventLiveStandingsJob } from '../../support/live-standings-jobs';
import { readMatchById, resultsOfEvents } from '../../support/match-rows';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { fixtureSeasonId, putEventInSlot } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { matchAdvancingIntoItself, matchRowForTableChecks, matchSendingItsLoserIntoItself, matchSideForTableChecks } from '../../support/unreachable-states';
import { feedWrite } from '../../support/feed-bracket-load';

// An event's bracket against real Postgres (#698): the match port's one read and its writes, what
// removing a field row or the event does to it, and every database check the
// migration adds to sport_event_round_matches. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

function repos() {
  return {
    events: eachCallAsWriteRoute(integrationOwners().events.sportEvents, ['delete']),
    rounds: integrationOwners().events.sportEventRounds,
    field: eachCallAsWriteRoute(integrationOwners().events.sportEventParticipants, ['createMany', 'delete']),
    matches: eachCallAsWriteRoute(integrationOwners().events.sportEventRoundMatches, ['replaceBracket', 'edit', 'addMatches']),
    games: integrationOwners().events.sportEventRoundMatchGames,
  };
}

const matchById = (id: string) => readMatchById(getPrisma(), repos().matches, id);

/** A two-round basketball event with a field of four teams. */
async function createBracketEvent() {
  const prisma = getPrisma();
  // The integration cleanup empties sport leagues no template names, so the basketball rows are set up here.
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.BASKETBALL },
    create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) },
    update: {},
  });
  const sportLeague = await prisma.sportLeague.upsert({
    where: { sportId_name: { sportId: sport.id, name: 'NCAA Men\'s Basketball' } },
    create: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: 'NCAA Men\'s Basketball' },
    update: {},
  });
  const { events, rounds, field } = repos();
  const event = await createSportEventRow(events, {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2027),
    name: 'NCAA Tournament',
    startDate: new Date('2027-03-18T16:00:00.000Z'),
    status: 'DRAFT',
    autoLifecycleEnabled: true,
  });
  // In the NCAA tournament's own competition, not a conference tournament's (#2155): a slot of its final.
  const final = await prisma.sportLeagueCompetitionSlot.findFirstOrThrow({
    where: { sportLeagueId: sportLeague.id, key: 'FINAL', competition: { code: 'POSTSEASON' } },
    select: { id: true },
  });
  await putEventInSlot(prisma, event.id, final.id);
  await asWriteRoute(() => createRoundRows(getPrisma(), rounds, event, [
    { roundNumber: 1, scheduledDate: new Date('2027-03-18T16:00:00.000Z') },
    { roundNumber: 2, scheduledDate: new Date('2027-03-20T16:00:00.000Z') },
  ]));
  const teams = await Promise.all(['Duke', 'Vermont', 'Houston', 'Texas'].map((name) => prisma.sportLeagueParticipant.create({
    data: { sportLeagueId: sportLeague.id, name, participantType: 'TEAM' },
  })));
  await asWriteRoute(() => createFieldRows(field, event.id, teams.map((team, index) => ({ participantId: team.id, seedNumber: index + 1 }))));
  const entries = await field.findBySportEvent(event.id);
  const entryOf = (name: string) => expectDefined(entries.find((entry) => entry.participantId === teams.find((team) => team.name === name)?.id), name);
  return { event, sport, sportLeague, entries, entryOf };
}

/** A neutral-site match's two sides: side 1 then side 2, each with its team or none yet. */
/** A match's two sides, each changed the same way. */
function bothSides(sides: readonly [MatchSideWrite, MatchSideWrite], change: (side: MatchSideWrite) => MatchSideWrite): readonly [MatchSideWrite, MatchSideWrite] {
  return [change(sides[0]), change(sides[1])];
}

function neutralSides(sideOne: string | null, sideTwo: string | null): readonly [MatchSideWrite, MatchSideWrite] {
  return [
    { sideNumber: 1, sportEventParticipantId: sideOne, homeAway: HomeAway.NONE },
    { sideNumber: 2, sportEventParticipantId: sideTwo, homeAway: HomeAway.NONE },
  ];
}

/** Two semifinals feeding a final, with ids chosen up front so the links can name them. */
function fourTeamBracket(entryOf: (name: string) => { id: string }): SportEventRoundMatchWrite[] {
  const finalId = randomUUID();
  return [
    { id: randomUUID(), roundNumber: 1, matchNumber: 1, sides: neutralSides(entryOf('Vermont').id, entryOf('Duke').id), isNeutralSite: true, scheduledDate: new Date('2027-03-18T19:10:00.000Z'), scheduledDatePrecision: StartPrecision.DATE_TIME, advancesToMatchId: finalId, advancesToSideNumber: 2, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null },
    { id: randomUUID(), roundNumber: 1, matchNumber: 2, sides: neutralSides(entryOf('Texas').id, entryOf('Houston').id), isNeutralSite: true, scheduledDate: null, scheduledDatePrecision: null, advancesToMatchId: finalId, advancesToSideNumber: 1, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null },
    { id: finalId, roundNumber: 2, matchNumber: 3, sides: neutralSides(null, null), isNeutralSite: true, scheduledDate: null, scheduledDatePrecision: null, advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null },
  ];
}

/** The match's Game 1, which every loaded match has. */
function gameOneOf(match: SportEventRoundMatchResults) {
  return expectDefined(gameNumbered(match, 1), `Game 1 of match ${match.matchNumber}`);
}

/** Each side's own points per period of Game 1, as the read gives them. */
function periodScoresOf(match: SportEventRoundMatchResults) {
  return gameOneOf(match).sideResults.map((result) => ({ sideNumber: result.sideNumber, periodScores: result.periodScores }));
}

/** Each side's period of play, side 1's then side 2's points. */
function regularPeriods(periods: readonly [number, number, number][]) {
  return [1, 2].map((sideNumber) => ({
    sideNumber,
    periodScores: periods.map(([periodNumber, sideOne, sideTwo]) => ({ kind: PeriodKind.REGULAR, periodNumber, score: sideNumber === 1 ? sideOne : sideTwo })),
  }));
}

/** When a test's results were recorded. */
const RECORDED_AT = new Date('2027-03-19T05:00:00.000Z');

interface ResultRequest {
  status?: MatchStatus;
  /** Side 1's outcome then side 2's. */
  outcomes: [MatchSideOutcome, MatchSideOutcome];
  /** Side 1's score then side 2's in Game 1, or null to leave the Games as they are. */
  scores: [number | null, number | null] | null;
  shootout?: [number, number];
  ending?: MatchEnding;
}

/** A single-game match's result, written to its Game 1. */
function resultOf(match: SportEventRoundMatchResults, { status = MatchStatus.COMPLETED, outcomes, scores, shootout, ending = MatchEnding.PLAYED }: ResultRequest): MatchResultWrite {
  return {
    id: match.id,
    status,
    ending,
    completedAt: status === MatchStatus.COMPLETED ? RECORDED_AT : null,
    outcomes: outcomes.map((outcome, index) => ({ sideNumber: index + 1, outcome })),
    gameOne: scores === null ? null : {
      gameId: gameOneOf(match).id,
      scores: scores.map((score, index) => ({ sideNumber: index + 1, score, shootoutScore: shootout?.[index] ?? null })),
      enterableFacts: FED_FACTS,
    },
  };
}

/** The result cleared: SCHEDULED, both sides PENDING, Game 1 unscored. */
function clearedResultOf(match: SportEventRoundMatchResults): MatchResultWrite {
  return resultOf(match, { status: MatchStatus.SCHEDULED, outcomes: [MatchSideOutcome.PENDING, MatchSideOutcome.PENDING], scores: [null, null] });
}

const SIDE_TWO_WINS: [MatchSideOutcome, MatchSideOutcome] = [MatchSideOutcome.LOST, MatchSideOutcome.WON];
const SIDE_ONE_WINS: [MatchSideOutcome, MatchSideOutcome] = [MatchSideOutcome.WON, MatchSideOutcome.LOST];

describe('PrismaSportEventRoundMatchRepository', () => {
  it('loads a bracket in one write and reads it back in match order with each match\'s round number and where its winner goes', async () => {
    const { event, entryOf } = await createBracketEvent();
    const bracket = fourTeamBracket(entryOf);

    await repos().matches.replaceBracket(event.id, feedWrite([...bracket].reverse()));
    const matches = await repos().matches.findResultsBySportEvent(event.id);

    expect(matches.map((match) => ({
      matchNumber: match.matchNumber,
      roundNumber: match.roundNumber,
      advancesToMatchId: match.advancesToMatchId,
      advancesToSideNumber: match.advancesToSideNumber,
      status: match.status,
    }))).toEqual([
      { matchNumber: 1, roundNumber: 1, advancesToMatchId: bracket[2].id, advancesToSideNumber: 2, status: MatchStatus.SCHEDULED },
      { matchNumber: 2, roundNumber: 1, advancesToMatchId: bracket[2].id, advancesToSideNumber: 1, status: MatchStatus.SCHEDULED },
      { matchNumber: 3, roundNumber: 2, advancesToMatchId: null, advancesToSideNumber: null, status: MatchStatus.SCHEDULED },
    ]);
    expect(matches[0]).toMatchObject({ scheduledDate: new Date('2027-03-18T19:10:00.000Z') });
    expect(matches[0].sides.map((side) => [side.sideNumber, side.sportEventParticipantId, side.outcome, side.spread])).toEqual([
      [1, entryOf('Vermont').id, MatchSideOutcome.PENDING, null],
      [2, entryOf('Duke').id, MatchSideOutcome.PENDING, null],
    ]);
  });

  it('gives every loaded match its Game 1 with one unscored result per side, each where the side plays it', async () => {
    const { event, entryOf } = await createBracketEvent();
    const [first, second, final] = fourTeamBracket(entryOf);
    const homeAndAway = { ...second, isNeutralSite: false, sides: [
      { sideNumber: 1, sportEventParticipantId: entryOf('Texas').id, homeAway: HomeAway.AWAY },
      { sideNumber: 2, sportEventParticipantId: entryOf('Houston').id, homeAway: HomeAway.HOME },
    ] as const };

    await repos().matches.replaceBracket(event.id, feedWrite([first, homeAndAway, final]));
    const matches = await repos().matches.findResultsBySportEvent(event.id);

    expect(matches.map((match) => match.games.map((game) => [game.gameNumber, game.status, game.completedAt]))).toEqual([
      [[1, MatchStatus.SCHEDULED, null]],
      [[1, MatchStatus.SCHEDULED, null]],
      [[1, MatchStatus.SCHEDULED, null]],
    ]);
    expect(matches.map((match) => gameOneOf(match).sideResults.map((result) => [result.sideNumber, homeAwayOf(gameOneOf(match), result.sideNumber), result.score]))).toEqual([
      [[1, HomeAway.NONE, null], [2, HomeAway.NONE, null]],
      [[1, HomeAway.AWAY, null], [2, HomeAway.HOME, null]],
      [[1, HomeAway.NONE, null], [2, HomeAway.NONE, null]],
    ]);
  });

  it('replaces a loaded bracket whole, though its matches point at each other', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));

    const [first] = fourTeamBracket(entryOf);
    await repos().matches.replaceBracket(event.id, feedWrite([{ ...first, advancesToMatchId: null, advancesToSideNumber: null }]));

    expect((await repos().matches.findResultsBySportEvent(event.id)).map((match) => match.matchNumber)).toEqual([1]);
  });

  it('names each match\'s seed group by its code and its name this Season, else its own name, and a corrected Season name reads at once (10h.2f)', async () => {
    const prisma = getPrisma();
    const { event, entryOf } = await createBracketEvent();
    const seasonSlot = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({
      where: { eventSlot: { sportEventId: event.id } },
      select: { sportLeagueId: true, sportLeagueSeasonCompetitionId: true, definition: { select: { sportLeagueCompetitionId: true } } },
    });
    const sportLeagueCompetitionId = seasonSlot.definition.sportLeagueCompetitionId;
    // The tournament's first region, as the migration writes it, with no name yet this Season.
    const region = await prisma.sportLeagueCompetitionSeedGroup.upsert({
      where: { sportLeagueCompetitionId_code: { sportLeagueCompetitionId, code: 'REGION_1' } },
      create: { sportLeagueId: seasonSlot.sportLeagueId, sportLeagueCompetitionId, code: 'REGION_1', name: 'Region 1', description: 'A region named afresh each Season.', orderIndex: 1, namedPerSeason: true },
      update: {},
    });
    await prisma.sportLeagueSeasonCompetitionSeedGroup.deleteMany({ where: { sportLeagueSeasonCompetitionId: seasonSlot.sportLeagueSeasonCompetitionId } });
    const [first, second, final] = fourTeamBracket(entryOf);
    await repos().matches.replaceBracket(event.id, feedWrite([{ ...first, seedGroupId: region.id }, { ...second, seedGroupId: region.id }, final]));
    const groupsOf = async () => (await repos().matches.findResultsBySportEvent(event.id)).map((match) => [match.seedGroupId, match.seedGroupCode, match.seedGroupName]);

    expect(await groupsOf()).toEqual([[region.id, 'REGION_1', 'Region 1'], [region.id, 'REGION_1', 'Region 1'], [null, null, null]]);
    await prisma.sportLeagueSeasonCompetitionSeedGroup.create({
      data: { sportLeagueSeasonCompetitionId: seasonSlot.sportLeagueSeasonCompetitionId, sportLeagueCompetitionId, seedGroupId: region.id, name: 'Sout' },
    });
    expect((await groupsOf())[0]).toEqual([region.id, 'REGION_1', 'Sout']);
    await prisma.sportLeagueSeasonCompetitionSeedGroup.updateMany({ where: { sportLeagueSeasonCompetitionId: seasonSlot.sportLeagueSeasonCompetitionId, seedGroupId: region.id }, data: { name: 'South' } });
    expect((await groupsOf())[0]).toEqual([region.id, 'REGION_1', 'South']);
  });

  it('reads only the asked-about event\'s matches', async () => {
    const one = await createBracketEvent();
    const other = await createBracketEvent();
    await repos().matches.replaceBracket(one.event.id, feedWrite(fourTeamBracket(one.entryOf)));

    await expect(repos().matches.findResultsBySportEvent(other.event.id)).resolves.toEqual([]);
  });

  it('reads several events\' matches in one call, each event\'s in match order, leaving out events not asked about and reading none for none', async () => {
    const one = await createBracketEvent();
    const two = await createBracketEvent();
    const notAsked = await createBracketEvent();
    for (const { event, entryOf } of [one, two, notAsked]) {
      await repos().matches.replaceBracket(event.id, feedWrite([...fourTeamBracket(entryOf)].reverse()));
    }

    const matches = await resultsOfEvents(repos().matches, [two.event.id, one.event.id]);

    const byEvent = (sportEventId: string) => matches.filter((match) => match.sportEventId === sportEventId).map((match) => [match.matchNumber, match.roundNumber]);
    expect(matches).toHaveLength(6);
    expect(byEvent(one.event.id)).toEqual([[1, 1], [2, 1], [3, 2]]);
    expect(byEvent(two.event.id)).toEqual([[1, 1], [2, 1], [3, 2]]);
    await expect(resultsOfEvents(repos().matches, [])).resolves.toEqual([]);
  });

  it('reads a match with its round number and each side\'s period scores in period order', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const final = expectDefined((await repos().matches.findResultsBySportEvent(event.id)).find((match) => match.roundNumber === 2));
    await repos().matches.saveGamePeriodScores({ source: FEED_SOURCE, sportEventRoundMatchId: final.id, gameId: gameOneOf(final).id, sides: regularPeriods([[2, 28, 30], [1, 10, 14]]) });

    const read = expectDefined((await repos().matches.findResultsBySportEvent(event.id)).find((match) => match.id === final.id));

    expect(read.roundNumber).toBe(2);
    expect(gameOneOf(read).sideResults.map((result) => result.periodScores.map((period) => period.periodNumber))).toEqual([[1, 2], [1, 2]]);
  });

  it('edits one match, clearing a value sent as null and keeping the ones left out', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);

    await repos().matches.edit(first.id, { kickoff: { scheduled: null, source: FEED_SOURCE } });

    const [edited] = await repos().matches.findResultsBySportEvent(event.id);
    expect([edited.scheduledDate, matchIsNeutralSite(edited)]).toEqual([null, matchIsNeutralSite(first)]);
    expect(sideParticipantId(edited, 2)).toBe(entryOf('Duke').id);
  });

  it('moves a series\' later Game to the kickoff a sync gives it, leaving Game 1 and the match alone', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);
    const gameOne = gameOneOf(first);
    const gameTwoId = randomUUID();
    await repos().games.applySync({ enterableFacts: FED_FACTS,
      providerCode: 'BALLDONTLIE',
      sportEventId: event.id,
      created: [{ id: gameTwoId, sportEventId: event.id, sportEventRoundMatchId: first.id, sportEventSlotId: gameOne.sportEventSlotId, gameNumber: 2, isNeutralSite: false, scheduledDate: new Date('2027-04-22T23:00:00.000Z'), scheduledDatePrecision: StartPrecision.DATE_TIME}],
      mapped: [], moved: [], rescheduled: [], scores: [], periods: [],
    });

    await repos().games.applySync({ enterableFacts: FED_FACTS,
      providerCode: 'BALLDONTLIE',
      sportEventId: event.id,
      created: [], mapped: [], moved: [], scores: [], periods: [],
      rescheduled: [{ id: gameTwoId, scheduledDate: new Date('2027-04-23T19:30:00.000Z'), scheduledDatePrecision: StartPrecision.DATE_TIME}],
    });

    const moved = expectDefined(await matchById(first.id));
    expect(moved.games.map((game) => [game.gameNumber, game.scheduledDate?.toISOString() ?? null])).toEqual([[1, gameOne.scheduledDate?.toISOString() ?? null], [2, '2027-04-23T19:30:00.000Z']]);
    expect(moved.scheduledDate).toEqual(first.scheduledDate);
  });

  it('changes where each side plays Game 1 without moving either team off its side, as a provider listing the teams the other way round does', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);

    await repos().matches.edit(first.id, { gameOneHomeAway: [{ sideNumber: 1, homeAway: HomeAway.HOME }, { sideNumber: 2, homeAway: HomeAway.AWAY }] });

    const [edited] = await repos().matches.findResultsBySportEvent(event.id);
    expect(gameOneOf(edited).sides.map((side) => [side.sideNumber, side.homeAway])).toEqual([[1, HomeAway.HOME], [2, HomeAway.AWAY]]);
    expect([sideParticipantId(edited, 1), sideParticipantId(edited, 2)]).toEqual([entryOf('Vermont').id, entryOf('Duke').id]);
  });

  it('stores a game\'s spread on side 1 in half points and reads it back as a number, clearing it with null (#720)', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first, second] = await repos().matches.findResultsBySportEvent(event.id);
    expect([matchSpread(first), matchSpread(second)]).toEqual([null, null]);

    await repos().matches.edit(first.id, { spread: -3.5 });
    await repos().matches.edit(second.id, { spread: 14 });
    const spread = await repos().matches.findResultsBySportEvent(event.id);
    expect(spread.slice(0, 2).map(matchSpread)).toEqual([-3.5, 14]);
    expect(spread[0].sides.map((side) => side.spread)).toEqual([-3.5, null]);

    await repos().matches.edit(first.id, { spread: null });
    expect(matchSpread(expectDefined((await repos().matches.findResultsBySportEvent(event.id))[0]))).toBeNull();
  });

  it('saves and replaces a Game\'s period scores for each side, reading them in period order, and drops them with the bracket (#772)', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);
    const save = (periods: readonly [number, number, number][]) => repos().matches.saveGamePeriodScores({ source: FEED_SOURCE, sportEventRoundMatchId: first.id, gameId: gameOneOf(first).id, sides: regularPeriods(periods) });

    await save([[3, 7, 14], [1, 0, 7]]);
    await save([[3, 7, 14], [1, 3, 7]]);
    expect(periodScoresOf(expectDefined((await repos().matches.findResultsBySportEvent(event.id))[0]))).toEqual([
      { sideNumber: 1, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 3 }, { kind: PeriodKind.REGULAR, periodNumber: 3, score: 7 }] },
      { sideNumber: 2, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }, { kind: PeriodKind.REGULAR, periodNumber: 3, score: 14 }] },
    ]);

    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    await expect(getPrisma().sportEventRoundMatchGameSideResultPeriodScore.count({ where: { sideResult: { sportEventRoundMatchId: first.id } } })).resolves.toBe(0);
  });

  it('keeps a Game\'s shoot-out when its periods of play are saved again', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);
    await repos().matches.applyResults({ results: [resultOf(first, { outcomes: SIDE_TWO_WINS, scores: [1, 1], shootout: [3, 4] })], sideFills: [], standings: [] });

    await repos().matches.saveGamePeriodScores({ source: FEED_SOURCE, sportEventRoundMatchId: first.id, gameId: gameOneOf(first).id, sides: regularPeriods([[1, 1, 0], [2, 0, 1]]) });

    const game = gameOneOf(expectDefined(await matchById(first.id)));
    expect([shootoutScoreOf(game, 1), shootoutScoreOf(game, 2)]).toEqual([3, 4]);
    expect(game.sideResults.find((result) => result.sideNumber === 1)?.periodScores.map((period) => period.kind)).toEqual([PeriodKind.REGULAR, PeriodKind.REGULAR, PeriodKind.SHOOTOUT]);
  });

  it('refuses a period before the first and a negative period score in the database', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);
    const save = (periodNumber: number, score: number) => repos().matches.saveGamePeriodScores({ source: FEED_SOURCE,
      sportEventRoundMatchId: first.id,
      gameId: gameOneOf(first).id,
      sides: [{ sideNumber: 1, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber, score }] }],
    });

    await expect(save(0, 0)).rejects.toThrow(/period_scores_check/);
    await expect(save(1, -1)).rejects.toThrow(/period_scores_check/);
  });

  it('refuses a bracket naming a round the event does not have, and writes none of it', async () => {
    const { event, entryOf } = await createBracketEvent();
    const [first] = fourTeamBracket(entryOf);

    await expect(repos().matches.replaceBracket(event.id, feedWrite([{ ...first, roundNumber: 3, advancesToMatchId: null, advancesToSideNumber: null }])))
      .rejects.toThrow(`Sport event ${event.id} has no round 3`);
    await expect(repos().matches.findResultsBySportEvent(event.id)).resolves.toEqual([]);
  });

  it('saves period scores and queues their background jobs together, so a saved score always has its follow-up queued', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);

    await repos().matches.saveGamePeriodScores({ source: FEED_SOURCE, sportEventRoundMatchId: first.id, gameId: gameOneOf(first).id, sides: regularPeriods([[1, 8, 10]]) }, [
      { type: BackgroundJobType.SYNC_EVENT_SCORES, payload: { sportEventId: event.id }, start: { trigger: JobTrigger.SYSTEM }, startedAs: JobStartedAs.FOLLOW_UP },
    ]);

    expect(periodScoresOf(expectDefined(await matchById(first.id))).map((side) => side.periodScores.map((period) => period.score))).toEqual([[8], [10]]);
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.SYNC_EVENT_SCORES } })).resolves.toBe(1);
  });

  it('places both sides of each named match in one write and leaves the other matches as they were', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first, , final] = await repos().matches.findResultsBySportEvent(event.id);

    await repos().matches.placeSides([
      { id: final.id, sides: [{ sideNumber: 1, sportEventParticipantId: entryOf('Texas').id }, { sideNumber: 2, sportEventParticipantId: entryOf('Duke').id }] },
    ], new Date());

    const [unchanged, , placed] = await repos().matches.findResultsBySportEvent(event.id);
    expect([sideParticipantId(placed, 1), sideParticipantId(placed, 2)]).toEqual([entryOf('Texas').id, entryOf('Duke').id]);
    expect(unchanged.sides).toEqual(first.sides);
  });

  it('moves a team from one side of a match to the other in one placement, though a team is on a match once', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);

    await repos().matches.placeSides([
      { id: first.id, sides: [{ sideNumber: 1, sportEventParticipantId: entryOf('Duke').id }, { sideNumber: 2, sportEventParticipantId: entryOf('Vermont').id }] },
    ], new Date());

    const [swapped] = await repos().matches.findResultsBySportEvent(event.id);
    expect([sideParticipantId(swapped, 1), sideParticipantId(swapped, 2)]).toEqual([entryOf('Duke').id, entryOf('Vermont').id]);
  });

  it('keeps the time a side\'s team was set when a placement names the same team, sets a new team at the time of the write, and clears it with the team', async () => {
    const { event, entryOf } = await createBracketEvent();
    const announced = new Date('2027-03-16T00:00:00.000Z');
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf).map((match) => ({ ...match, sides: bothSides(match.sides, (side) => ({ ...side, teamSetAt: side.sportEventParticipantId === null ? null : announced })) }))));
    const [first, second] = await repos().matches.findResultsBySportEvent(event.id);
    const before = new Date();

    await repos().matches.placeSides([{ id: first.id, sides: first.sides.map(({ sideNumber, sportEventParticipantId }) => ({ sideNumber, sportEventParticipantId })) }], new Date());
    await repos().matches.placeSides([{ id: second.id, sides: [{ sideNumber: 1, sportEventParticipantId: second.sides[0].sportEventParticipantId }, { sideNumber: 2, sportEventParticipantId: null }] }], new Date());
    await repos().matches.placeSides([{ id: first.id, sides: [{ sideNumber: 1, sportEventParticipantId: entryOf('Texas').id }] }], new Date());

    const [placed, edited] = await repos().matches.findResultsBySportEvent(event.id);
    expect(placed.sides[1].teamSetAt).toEqual(announced);
    expect(placed.sides[0].teamSetAt?.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(edited.sides.map((side) => side.teamSetAt)).toEqual([announced, null]);
  });

  it('loads each side at the time it is handed for its team, and a side handed none as not known', async () => {
    const { event, entryOf } = await createBracketEvent();
    const announced = new Date('2027-03-16T00:00:00.000Z');
    const [first, ...rest] = fourTeamBracket(entryOf);

    await repos().matches.replaceBracket(event.id, feedWrite([{ ...first, sides: bothSides(first.sides, (side) => ({ ...side, teamSetAt: announced })) }, ...rest]));

    const [seated, unknown, final] = await repos().matches.findResultsBySportEvent(event.id);
    expect(seated.sides.map((side) => side.teamSetAt)).toEqual([announced, announced]);
    expect(unknown.sides.map((side) => side.teamSetAt)).toEqual([null, null]);
    expect(final.sides.map((side) => side.teamSetAt)).toEqual([null, null]);
  });

  it('replaceBracket and PrismaAdminOverrideRepository.deleteOfDroppedMatches [leaves-others]: removes the overrides a reload drops and clears the tiebreaker choice of the slots it names, before the delete, leaving another event\'s choice alone (#3500)', async () => {
    const chosenOn = async () => {
      const { event, entryOf } = await createBracketEvent();
      await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
      const game = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true } });
      const slot = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true } });
      const admin = await createTestUser({ isRootAdmin: true });
      await getPrisma().sportEventSlot.update({ where: { id: slot.id }, data: { tiebreakerGameId: game.id, tiebreakerGameChosenAt: new Date(), tiebreakerGameChosenByUserId: admin.user.id } });
      const override = await getPrisma().adminOverride.create({ data: { fact: 'GAME_KICKOFF', kind: 'FILL', note: 'Held', enteredAt: new Date(), sportEventRoundMatchGameId: game.id }, select: { id: true } });
      return { event, entryOf, slot, override };
    };
    const reloaded = await chosenOn();
    const neighbour = await chosenOn();
    const choiceOf = (slotId: string) => getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: slotId }, select: { tiebreakerGameId: true, tiebreakerGameChosenByUserId: true } });
    const neighbourChoice = await choiceOf(neighbour.slot.id);

    await repos().matches.replaceBracket(reloaded.event.id, feedWrite(fourTeamBracket(reloaded.entryOf)), [], { kept: [], droppedOverrideIds: [reloaded.override.id], droppedTiebreakerSlotIds: [reloaded.slot.id] });

    await expect(choiceOf(reloaded.slot.id)).resolves.toEqual({ tiebreakerGameId: null, tiebreakerGameChosenByUserId: null });
    await expect(getPrisma().adminOverride.count({ where: { id: reloaded.override.id } })).resolves.toBe(0);
    await expect(choiceOf(neighbour.slot.id)).resolves.toEqual(neighbourChoice);
    await expect(getPrisma().adminOverride.count({ where: { id: neighbour.override.id } })).resolves.toBe(1);
  });

  it('replaceBracket [leaves-others] (writeKeptMatch): writes a kept match\'s teams and where they play in place, keeping its row, and leaves another event\'s match alone (#3500)', async () => {
    const loaded = async () => {
      const { event, entryOf } = await createBracketEvent();
      const bracket = fourTeamBracket(entryOf);
      await repos().matches.replaceBracket(event.id, feedWrite(bracket));
      const [match] = await repos().matches.findResultsBySportEvent(event.id);
      return { event, bracket, match, game: expectDefined(match.games.at(0), 'its Game 1') };
    };
    const [mine, neighbour] = [await loaded(), await loaded()];
    const [first, ...rest] = mine.bracket;
    const swapped = { ...first, id: mine.match.id, sides: [
      { ...first.sides[0], sportEventParticipantId: first.sides[1].sportEventParticipantId },
      { ...first.sides[1], sportEventParticipantId: first.sides[0].sportEventParticipantId },
    ] as typeof first.sides };

    await repos().matches.replaceBracket(mine.event.id, feedWrite([swapped, ...rest]), [], { kept: [{ id: mine.match.id, gameOneId: mine.game.id, keepsKickoff: false }], droppedOverrideIds: [], droppedTiebreakerSlotIds: [] });

    const [kept] = await repos().matches.findResultsBySportEvent(mine.event.id);
    expect(kept).toMatchObject({ id: mine.match.id, games: [{ id: mine.game.id }] });
    expect(kept.sides.map((side) => side.sportEventParticipantId)).toEqual([first.sides[1].sportEventParticipantId, first.sides[0].sportEventParticipantId]);
    expect((await repos().matches.findResultsBySportEvent(neighbour.event.id))[0]).toEqual(neighbour.match);
  });

  it('deletes the bracket with its event', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));

    await repos().events.delete(event.id, []);

    await expect(getPrisma().sportEventRoundMatch.count({ where: { sportEventId: event.id } })).resolves.toBe(0);
    await expect(getPrisma().sportEventRoundMatchSide.count({ where: { sportEventId: event.id } })).resolves.toBe(0);
  });
});

describe('A feed\'s bracket write (#3265)', () => {
  /** A bracket's matches as a feed writes them: each Game 1 holding the id given, the final's none. */
  const fedBracket = (entryOf: (name: string) => { id: string }, ids: readonly [string, string]) => fourTeamBracket(entryOf)
    .map((match, index) => ({ ...match, gameOneExternalId: ids[index] ?? null }));
  /** The provider id each of the event's Game 1s holds, by match number. */
  const gameOneIds = async (sportEventId: string) => {
    const [matches, games] = await Promise.all([repos().matches.findResultsBySportEvent(sportEventId), repos().games.findBySportEvent(sportEventId, ProviderCode.BALLDONTLIE)]);
    return matches.map((match) => [match.matchNumber, games.find((each) => each.game.sportEventRoundMatchId === match.id && each.game.gameNumber === 1)?.externalId ?? null]);
  };

  it('writes each Game 1 holding its feed game\'s provider id with its match, on a load and on an add, and a reload frees only the event\'s own ids, leaving another event\'s alone', async () => {
    const { event, entryOf } = await createBracketEvent();
    const other = await createBracketEvent();
    await repos().matches.replaceBracket(other.event.id, { providerCode: ProviderCode.BALLDONTLIE, matches: fedBracket(other.entryOf, ['other-1', 'other-2']) });

    await repos().matches.replaceBracket(event.id, { providerCode: ProviderCode.BALLDONTLIE, matches: fedBracket(entryOf, ['g-1', 'g-2']) });
    expect(await gameOneIds(event.id)).toEqual([[1, 'g-1'], [2, 'g-2'], [3, null]]);
    // Loaded again with the same ids: the event's old Games, and their ids, went first.
    await repos().matches.replaceBracket(event.id, { providerCode: ProviderCode.BALLDONTLIE, matches: fedBracket(entryOf, ['g-1', 'g-2']) });
    expect(await gameOneIds(event.id)).toEqual([[1, 'g-1'], [2, 'g-2'], [3, null]]);
    await repos().matches.addMatches(event.id, { providerCode: ProviderCode.BALLDONTLIE, matches: [{ ...fourTeamBracket(entryOf)[0], id: randomUUID(), matchNumber: 4, advancesToMatchId: null, advancesToSideNumber: null, gameOneExternalId: 'g-4' }] });

    // Round 1's added match reads before round 2's final.
    expect(await gameOneIds(event.id)).toEqual([[1, 'g-1'], [2, 'g-2'], [4, 'g-4'], [3, null]]);
    expect(await gameOneIds(other.event.id)).toEqual([[1, 'other-1'], [2, 'other-2'], [3, null]]);
  });
});

describe('PrismaSportEventRoundMatchRepository.applyResults', () => {
  it('sets the side a result fills at the time it is handed, and keeps it when the same team fills the side again', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first, , final] = await repos().matches.findResultsBySportEvent(event.id);
    const [announced, later] = [new Date('2027-03-16T00:00:00.000Z'), new Date('2027-03-20T00:00:00.000Z')];

    await repos().matches.applyResults({ results: [resultOf(first, { outcomes: SIDE_ONE_WINS, scores: [80, 70] })], sideFills: [{ id: final.id, sideNumber: 2, sportEventParticipantId: entryOf('Vermont').id, teamSetAt: announced }], standings: [] });
    await repos().matches.applyResults({ results: [resultOf(first, { outcomes: SIDE_ONE_WINS, scores: [81, 70] })], sideFills: [{ id: final.id, sideNumber: 2, sportEventParticipantId: entryOf('Vermont').id, teamSetAt: later }], standings: [] });

    const [, , filled] = await repos().matches.findResultsBySportEvent(event.id);
    expect(filled.sides.map((side) => side.teamSetAt)).toEqual([null, announced]);
  });

  it('completes the match, fills the next match\'s side and writes every standing in one transaction, then rewrites them', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first, , final] = await repos().matches.findResultsBySportEvent(event.id);
    const asOf = new Date('2027-03-19T04:00:00.000Z');

    await repos().matches.applyResults({
      results: [resultOf(first, { outcomes: SIDE_ONE_WINS, scores: [80, 70] })],
      sideFills: [{ id: final.id, sideNumber: 2, sportEventParticipantId: entryOf('Vermont').id, teamSetAt: null }],
      standings: [
        { sportEventParticipantId: entryOf('Vermont').id, position: 1, displayPosition: '1', status: 'ACTIVE', asOf },
        { sportEventParticipantId: entryOf('Duke').id, position: 4, displayPosition: '4', status: 'ELIMINATED', asOf },
      ],
    });
    await repos().matches.applyResults({
      results: [resultOf(first, { outcomes: SIDE_ONE_WINS, scores: [81, 70] })],
      sideFills: [],
      standings: [{ sportEventParticipantId: entryOf('Duke').id, position: 3, displayPosition: 'T3', status: 'ELIMINATED', asOf }],
    });

    const [completed, , filled] = await repos().matches.findResultsBySportEvent(event.id);
    expect([completed.status, matchCompletedAt(completed)]).toEqual([MatchStatus.COMPLETED, RECORDED_AT]);
    expect(completed.sides.map((side) => side.outcome)).toEqual(SIDE_ONE_WINS);
    expect(gameOneOf(completed)).toMatchObject({ status: MatchStatus.COMPLETED, completedAt: RECORDED_AT });
    expect([gameScoreOf(gameOneOf(completed), 1), gameScoreOf(gameOneOf(completed), 2)]).toEqual([81, 70]);
    expect(sideParticipantId(filled, 2)).toBe(entryOf('Vermont').id);
    const standings = await getPrisma().sportEventParticipantStanding.findMany({ where: { sportEventParticipant: { sportEventId: event.id } } });
    expect(Object.fromEntries(standings.map((row) => [row.sportEventParticipantId, [row.displayPosition, row.status]]))).toEqual({
      [entryOf('Duke').id]: ['T3', 'ELIMINATED'],
      [entryOf('Vermont').id]: ['1', 'ACTIVE'],
    });
  });

  it('fills side 1 of the next match when the winner advances to side 1', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [, second, final] = await repos().matches.findResultsBySportEvent(event.id);

    await repos().matches.applyResults({
      results: [resultOf(second, { outcomes: SIDE_TWO_WINS, scores: [70, 75] })],
      sideFills: [{ id: final.id, sideNumber: 1, sportEventParticipantId: entryOf('Houston').id, teamSetAt: null }],
      standings: [],
    });

    const filled = expectDefined(await matchById(final.id));
    expect([sideParticipantId(filled, 1), sideParticipantId(filled, 2)]).toEqual([entryOf('Houston').id, null]);
  });

  it('stores where each semifinal\'s loser goes, and fills the final and the third-place match from one result in one write (#2353)', async () => {
    const { event, entryOf } = await createBracketEvent();
    const [first, second, final] = fourTeamBracket(entryOf);
    const thirdPlaceId = randomUUID();
    await repos().matches.replaceBracket(event.id, feedWrite([
      { ...first, loserAdvancesToMatchId: thirdPlaceId, loserAdvancesToSideNumber: 1 },
      { ...second, loserAdvancesToMatchId: thirdPlaceId, loserAdvancesToSideNumber: 2 },
      final,
      { ...final, id: thirdPlaceId, matchNumber: 4 },
    ]));
    const loaded = await repos().matches.findResultsBySportEvent(event.id);
    expect(loaded.map((match) => [match.matchNumber, match.loserAdvancesToMatchId, match.loserAdvancesToSideNumber])).toEqual([
      [1, thirdPlaceId, 1], [2, thirdPlaceId, 2], [3, null, null], [4, null, null],
    ]);

    await repos().matches.applyResults({
      results: [resultOf(expectDefined(loaded[0]), { outcomes: SIDE_ONE_WINS, scores: [80, 70] })],
      sideFills: [
        { id: final.id, sideNumber: 2, sportEventParticipantId: entryOf('Vermont').id, teamSetAt: null },
        { id: thirdPlaceId, sideNumber: 1, sportEventParticipantId: entryOf('Duke').id, teamSetAt: null },
      ],
      standings: [],
    });

    const thirdPlace = expectDefined(await matchById(thirdPlaceId));
    expect([sideParticipantId(thirdPlace, 1), sideParticipantId(thirdPlace, 2)]).toEqual([entryOf('Duke').id, null]);
    expect(sideParticipantId(expectDefined(await matchById(final.id)), 2)).toBe(entryOf('Vermont').id);
  });

  it('stores a level game\'s shoot-out apart from its score, and clears it with the result (#791)', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);

    await repos().matches.applyResults({ results: [resultOf(first, { outcomes: SIDE_TWO_WINS, scores: [1, 1], shootout: [3, 4] })], sideFills: [], standings: [] });
    const settled = gameOneOf(expectDefined(await matchById(first.id)));
    await repos().matches.applyResults({ results: [clearedResultOf(first)], sideFills: [], standings: [] });
    const cleared = expectDefined(await matchById(first.id));

    expect([gameScoreOf(settled, 1), gameScoreOf(settled, 2), shootoutScoreOf(settled, 1), shootoutScoreOf(settled, 2)]).toEqual([1, 1, 3, 4]);
    expect([shootoutScoreOf(gameOneOf(cleared), 1), shootoutScoreOf(gameOneOf(cleared), 2)]).toEqual([null, null]);
    expect(cleared.sides.map((side) => side.outcome)).toEqual([MatchSideOutcome.PENDING, MatchSideOutcome.PENDING]);
    expect(gameOneOf(cleared)).toMatchObject({ status: MatchStatus.SCHEDULED, completedAt: null });
  });

  it('stores how a match ended, and a walkover with no score, and puts it back to played when cleared (#704)', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);

    await repos().matches.applyResults({ results: [resultOf(first, { outcomes: SIDE_TWO_WINS, scores: [null, null], ending: MatchEnding.WALKOVER })], sideFills: [], standings: [] });
    const walkover = expectDefined(await matchById(first.id));
    await repos().matches.applyResults({ results: [clearedResultOf(first)], sideFills: [], standings: [] });
    const cleared = expectDefined(await matchById(first.id));

    expect(walkover).toMatchObject({ status: MatchStatus.COMPLETED, ending: MatchEnding.WALKOVER });
    expect(walkover.sides.map((side) => side.outcome)).toEqual(SIDE_TWO_WINS);
    expect(gameScoreOf(gameOneOf(walkover), 2)).toBeNull();
    expect(cleared).toMatchObject({ status: MatchStatus.SCHEDULED, ending: MatchEnding.PLAYED });
    expect(matchCompletedAt(cleared)).toBeNull();
  });

  it('leaves a series\' Games as they are when its result is written, the result naming no Game 1 score', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);

    await repos().matches.applyResults({ results: [resultOf(first, { outcomes: SIDE_ONE_WINS, scores: null })], sideFills: [], standings: [] });

    const decided = expectDefined(await matchById(first.id));
    expect(decided.status).toBe(MatchStatus.COMPLETED);
    expect(decided.games).toEqual(first.games);
  });

  it('writes a match\'s live status on a match with no result, and leaves a match that has one as it is', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first, second] = await repos().matches.findResultsBySportEvent(event.id);
    await repos().matches.applyResults({ results: [resultOf(second, { outcomes: SIDE_TWO_WINS, scores: [70, 75] })], sideFills: [], standings: [] });

    await repos().matches.applyStatuses([
      { id: first.id, status: MatchStatus.IN_PROGRESS },
      { id: second.id, status: MatchStatus.IN_PROGRESS },
    ]);

    const [live, decided] = await repos().matches.findResultsBySportEvent(event.id);
    expect(live.status).toBe(MatchStatus.IN_PROGRESS);
    expect(live.sides.map((side) => side.outcome)).toEqual([MatchSideOutcome.PENDING, MatchSideOutcome.PENDING]);
    expect(decided.status).toBe(MatchStatus.COMPLETED);
    expect([gameScoreOf(gameOneOf(decided), 1), gameScoreOf(gameOneOf(decided), 2)]).toEqual([70, 75]);
  });

  it('writes the live statuses of every match in one statement per status, however many matches a sync found live', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first, second, final] = await repos().matches.findResultsBySportEvent(event.id);

    const { statements: oneMatch } = await recordStatements(() => repos().matches.applyStatuses([{ id: first.id, status: MatchStatus.IN_PROGRESS }]));
    const { statements: threeMatches } = await recordStatements(() => repos().matches.applyStatuses([
      { id: first.id, status: MatchStatus.SCHEDULED },
      { id: second.id, status: MatchStatus.SCHEDULED },
      { id: final.id, status: MatchStatus.SCHEDULED },
    ]));
    const { statements: twoStatuses } = await recordStatements(() => repos().matches.applyStatuses([
      { id: first.id, status: MatchStatus.IN_PROGRESS },
      { id: second.id, status: MatchStatus.POSTPONED },
      { id: final.id, status: MatchStatus.IN_PROGRESS },
    ]));

    expect(statementsOn(oneMatch, StatementVerb.UPDATE, 'sport_event_round_matches')).toHaveLength(1);
    expect(statementsOn(threeMatches, StatementVerb.UPDATE, 'sport_event_round_matches')).toHaveLength(1);
    expect(statementsOn(twoStatuses, StatementVerb.UPDATE, 'sport_event_round_matches')).toHaveLength(2);
    expect((await repos().matches.findResultsBySportEvent(event.id)).map((match) => match.status))
      .toEqual([MatchStatus.IN_PROGRESS, MatchStatus.POSTPONED, MatchStatus.IN_PROGRESS]);
  });

  it('writes nothing when one part of the result is refused by the database', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);

    await expect(repos().matches.applyResults({
      results: [resultOf(first, { outcomes: SIDE_TWO_WINS, scores: [70, 80] })],
      sideFills: [{ id: first.id, sideNumber: 1, sportEventParticipantId: entryOf('Duke').id, teamSetAt: null }],
      standings: [],
    })).rejects.toThrow();

    const unchanged = expectDefined(await matchById(first.id));
    expect(unchanged).toEqual(first);
  });
});

/**
 * One bracket or field write, on a fresh event: `write` makes it carrying the given jobs, and
 * `state` reads what it changes, so a rolled-back write leaves `state` as it was.
 */
type JobCarryingWrite = (context: Awaited<ReturnType<typeof createBracketEvent>>) => Promise<{
  write: (jobs: ReturnType<typeof eventLiveStandingsJob>[]) => Promise<unknown>;
  state: () => Promise<unknown>;
}>;

const loadedBracket = async (context: Awaited<ReturnType<typeof createBracketEvent>>) => {
  await repos().matches.replaceBracket(context.event.id, feedWrite(fourTeamBracket(context.entryOf)));
  return repos().matches.findResultsBySportEvent(context.event.id);
};
const matchRows = (sportEventId: string) => getPrisma().sportEventRoundMatch.findMany({ where: { sportEventId }, orderBy: { matchNumber: 'asc' }, include: { sides: { orderBy: { sideNumber: 'asc' } } } });
const fieldRows = (sportEventId: string) => getPrisma().sportEventParticipant.findMany({ where: { sportEventId }, orderBy: { id: 'asc' } });

const JOB_CARRYING_WRITES: ReadonlyArray<[string, JobCarryingWrite]> = [
  ['a bracket load', async (context) => ({
    write: (jobs) => repos().matches.replaceBracket(context.event.id, feedWrite(fourTeamBracket(context.entryOf)), jobs),
    state: () => matchRows(context.event.id),
  })],
  ['a match edit', async (context) => {
    const [first] = await loadedBracket(context);
    return { write: (jobs) => repos().matches.edit(expectDefined(first).id, { spread: -3.5 }, jobs), state: () => matchRows(context.event.id) };
  }],
  ['a round\'s matchups placed', async (context) => {
    const [, , final] = await loadedBracket(context);
    return {
      write: (jobs) => repos().matches.placeSides([{ id: expectDefined(final).id, sides: [{ sideNumber: 1, sportEventParticipantId: context.entryOf('Texas').id }, { sideNumber: 2, sportEventParticipantId: context.entryOf('Duke').id }] }], new Date(), jobs),
      state: () => matchRows(context.event.id),
    };
  }],
  ['teams added to the field', async (context) => {
    const team = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: context.sportLeague.id, name: `Added ${randomUUID()}`, participantType: 'TEAM' } });
    return { write: (jobs) => repos().field.createMany(context.event.id, [{ participantId: team.id }], jobs), state: () => fieldRows(context.event.id) };
  }],
  ['a grid save', async (context) => ({
    write: (jobs) => repos().field.updateMany({ enterableFacts: ADMIN_FIELD_FACTS, entries: [{ id: context.entryOf('Duke').id, updates: { ranking: 7 } }] }, jobs),
    state: () => fieldRows(context.event.id),
  })],
  ['a field row removed', async (context) => ({
    write: (jobs) => repos().field.delete(context.entryOf('Texas').id, jobs),
    state: () => fieldRows(context.event.id),
  })],
];

describe('Bracket and field writes carry the event\'s leaderboard rebuild (#1466)', () => {
  const rebuildJobs = (sportEventId: string) => getPrisma().backgroundJob.findMany({
    where: { type: BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS, dedupeKey: eventLiveStandingsJob(sportEventId, TEST_JOB_START).dedupeKey },
    select: { type: true },
  });

  it.each(JOB_CARRYING_WRITES)('commits the live standings job with %s', async (_write, prepare) => {
    const context = await createBracketEvent();
    const { write } = await prepare(context);

    await write([eventLiveStandingsJob(context.event.id, TEST_JOB_START)]);

    await expect(rebuildJobs(context.event.id)).resolves.toEqual([{ type: BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS }]);
  });

  it.each(JOB_CARRYING_WRITES)('rolls back %s when its live standings job cannot be written, leaving what it would change as it was', async (_write, prepare) => {
    const context = await createBracketEvent();
    const { write, state } = await prepare(context);
    const before = await state();

    await expect(withBackgroundJobsFailing(BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS, () => write([eventLiveStandingsJob(context.event.id, TEST_JOB_START)]))).rejects.toThrow();

    await expect(state()).resolves.toEqual(before);
    await expect(rebuildJobs(context.event.id)).resolves.toEqual([]);
  });
});

describe('sport_event_round_matches and match side database checks', () => {
  /** Inserts one match of the event directly, as only a defect in the service could. */
  async function insertMatch(event: { id: string }, values: Record<string, unknown> = {}) {
    const round = await getPrisma().sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, roundNumber: 1 } });
    return matchRowForTableChecks(getPrisma(), { sportEventId: event.id, sportEventRoundId: round.id, matchNumber: 1, ...values });
  }

  /** Inserts one side of a match directly. */
  function insertSide(match: { id: string; sportEventId: string }, values: { sideNumber: number } & Record<string, unknown>) {
    return matchSideForTableChecks(getPrisma(), { sportEventId: match.sportEventId, sportEventRoundMatchId: match.id, ...values });
  }

  it('refuses one team on both sides of a match', async () => {
    const { event, entryOf } = await createBracketEvent();
    const match = await insertMatch(event);
    await insertSide(match, { sideNumber: 1, sportEventParticipantId: entryOf('Duke').id });

    await expect(insertSide(match, { sideNumber: 2, sportEventParticipantId: entryOf('Duke').id })).rejects.toThrow(/Unique constraint/);
  });

  it('refuses a side number below 1, and a second side with the same number', async () => {
    const { event } = await createBracketEvent();
    const match = await insertMatch(event);
    await insertSide(match, { sideNumber: 1 });

    // A FIELD match numbers its sides 1 to n (#2008), so 3 is a side number; 0 is not.
    await expect(insertSide(match, { sideNumber: 0 })).rejects.toThrow(/sport_event_round_match_sides_side_number_check/);
    await expect(insertSide(match, { sideNumber: 1 })).rejects.toThrow(/Unique constraint/);
  });

  it('refuses a spread on side 2 and one not in half points, and takes one in half points on side 1 (#720)', async () => {
    const { event } = await createBracketEvent();
    const match = await insertMatch(event);

    await expect(insertSide(match, { sideNumber: 2, spread: 3.5 })).rejects.toThrow(/sport_event_round_match_sides_spread_side_one_check/);
    await expect(insertSide(match, { sideNumber: 1, spread: 3.2 })).rejects.toThrow(/sport_event_round_match_sides_spread_half_points_check/);
    await expect(insertSide(match, { sideNumber: 1, spread: -6.5 })).resolves.toMatchObject({ sideNumber: 1 });
  });

  it('refuses a side naming a team from another event\'s field', async () => {
    const { event } = await createBracketEvent();
    const other = await createBracketEvent();
    const match = await insertMatch(event);

    await expect(insertSide(match, { sideNumber: 1, sportEventParticipantId: other.entryOf('Duke').id })).rejects.toThrow(/sport_event_round_match_sides_participant_fkey/);
  });

  it('refuses a side number to advance to without the match, a match to advance to without the side, and a side number other than 1 or 2', async () => {
    const { event } = await createBracketEvent();
    const next = await insertMatch(event, { matchNumber: 2 });

    await expect(insertMatch(event, { advancesToSideNumber: 1 })).rejects.toThrow(/sport_event_round_matches_advances_to_side_number_check/);
    await expect(insertMatch(event, { advancesToMatchId: next.id })).rejects.toThrow(/sport_event_round_matches_advances_to_side_number_check/);
    await expect(insertMatch(event, { advancesToMatchId: next.id, advancesToSideNumber: 3 })).rejects.toThrow(/sport_event_round_matches_advances_to_side_number_check/);
  });

  it('refuses a match that advances into itself', async () => {
    const { event } = await createBracketEvent();
    const match = await insertMatch(event);

    await expect(matchAdvancingIntoItself(getPrisma(), match.id))
      .rejects.toThrow(/sport_event_round_matches_advances_elsewhere/);
  });

  it('refuses a loser\'s side without its match, its match without the side, a side other than 1 or 2, and a match sending its loser into itself', async () => {
    const { event } = await createBracketEvent();
    const thirdPlace = await insertMatch(event, { matchNumber: 2 });

    await expect(insertMatch(event, { loserAdvancesToSideNumber: 1 })).rejects.toThrow(/sport_event_round_matches_loser_advances_to_side_number_check/);
    await expect(insertMatch(event, { loserAdvancesToMatchId: thirdPlace.id })).rejects.toThrow(/sport_event_round_matches_loser_advances_to_side_number_check/);
    await expect(insertMatch(event, { loserAdvancesToMatchId: thirdPlace.id, loserAdvancesToSideNumber: 3 })).rejects.toThrow(/sport_event_round_matches_loser_advances_to_side_number_check/);
    await expect(matchSendingItsLoserIntoItself(getPrisma(), thirdPlace.id))
      .rejects.toThrow(/sport_event_round_matches_loser_advances_elsewhere/);
  });

  it('refuses two semifinals sending their losers to one side, and a loser sent to another event\'s match', async () => {
    const { event } = await createBracketEvent();
    const other = await createBracketEvent();
    const thirdPlace = await insertMatch(event, { matchNumber: 3 });
    const elsewhere = await insertMatch(other.event, { matchNumber: 3 });
    await insertMatch(event, { matchNumber: 1, loserAdvancesToMatchId: thirdPlace.id, loserAdvancesToSideNumber: 1 });

    await expect(insertMatch(event, { matchNumber: 2, loserAdvancesToMatchId: thirdPlace.id, loserAdvancesToSideNumber: 1 })).rejects.toThrow(/Unique constraint/);
    await expect(insertMatch(event, { matchNumber: 2, loserAdvancesToMatchId: elsewhere.id, loserAdvancesToSideNumber: 2 })).rejects.toThrow(/sport_event_round_matches_loser_advances_to_fkey/);
  });

  it('refuses a match number below 1, and a negative Game score', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);

    await expect(insertMatch(event, { matchNumber: 0 })).rejects.toThrow(/sport_event_round_matches_match_number_positive/);
    await expect(getPrisma().sportEventRoundMatchGameSideResult.updateMany({ where: { sportEventRoundMatchGameId: gameOneOf(first).id }, data: { score: -1 } }))
      .rejects.toThrow(/sport_event_round_match_game_side_results_score_check/);
  });

  it('refuses a shoot-out numbered other than 1, and takes one numbered 1 (#791)', async () => {
    const { event, entryOf } = await createBracketEvent();
    await repos().matches.replaceBracket(event.id, feedWrite(fourTeamBracket(entryOf)));
    const [first] = await repos().matches.findResultsBySportEvent(event.id);
    const sideResult = await getPrisma().sportEventRoundMatchGameSideResult.findFirstOrThrow({ where: { sportEventRoundMatchGameId: gameOneOf(first).id } });
    const insert = (periodNumber: number) => getPrisma().sportEventRoundMatchGameSideResultPeriodScore.create({
      data: { sportEventRoundMatchGameSideResultId: sideResult.id, kind: PeriodKind.SHOOTOUT, periodNumber, score: 4 },
    });

    await expect(insert(2)).rejects.toThrow(/sport_event_round_match_game_side_result_period_scores_check/);
    await expect(insert(1)).resolves.toMatchObject({ kind: PeriodKind.SHOOTOUT });
  });

  it('refuses an early ending on a match that is not COMPLETED, and takes a retirement on a COMPLETED one (#704)', async () => {
    const { event } = await createBracketEvent();

    await expect(insertMatch(event, { ending: MatchEnding.RETIREMENT })).rejects.toThrow(/sport_event_round_matches_ending_check/);
    await expect(insertMatch(event, { ending: MatchEnding.RETIREMENT, status: MatchStatus.COMPLETED }))
      .resolves.toMatchObject({ ending: MatchEnding.RETIREMENT });
  });

  it('refuses a match number used twice in one round, and two matches advancing to one side', async () => {
    const { event } = await createBracketEvent();
    const final = await insertMatch(event, { matchNumber: 3 });
    await insertMatch(event, { matchNumber: 1, advancesToMatchId: final.id, advancesToSideNumber: 2 });

    await expect(insertMatch(event, { matchNumber: 1 })).rejects.toThrow(/Unique constraint/);
    await expect(insertMatch(event, { matchNumber: 2, advancesToMatchId: final.id, advancesToSideNumber: 2 }))
      .rejects.toThrow(/Unique constraint/);
  });

  it('refuses to remove a field row a match side names, so a bracket never loses a team silently', async () => {
    const { event, entryOf } = await createBracketEvent();
    const match = await insertMatch(event);
    await insertSide(match, { sideNumber: 2, sportEventParticipantId: entryOf('Duke').id });

    await expect(repos().field.delete(entryOf('Duke').id)).rejects.toThrow(/Foreign key constraint/);
    await expect(repos().field.findById(entryOf('Duke').id)).resolves.not.toBeNull();
  });
});
