/**
 * `[leaves-others]` tests of the event play writes that pick rows by a filter
 * (rules/testing-rules.md §9C *A filtered write leaves other rows alone*): each seeds a second
 * event like the first, writes to the first, and asserts every stored row of the second is as it was.
 */
import { FED_FACTS, FEED_SOURCE } from '../../support/fed-facts';
import { randomUUID } from 'node:crypto';
import type { SportEventRoundMatchWrite } from '@poolmaster/shared/db';
import { GameSideStatus, HomeAway, MatchEnding, MatchSideOutcome, MatchStatus, ParticipantStandingStatus, PeriodKind, ProviderCode, Sport, StartPrecision } from '@poolmaster/shared/domain';
import { asJobUnit, asWriteRoute, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { afterSportEventsWorlds, at, NOW, postgresSportEvents, type SeededLeague, type SportEventsWorld } from '../contracts/sport-events-world';
import { eventRows } from '../leaves-others';
import { feedWrite } from '../../support/feed-bracket-load';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await afterSportEventsWorlds();
  await teardownIntegrationTests();
});

const side = (sideNumber: number, sportEventParticipantId: string | null) => ({ sideNumber, sportEventParticipantId, homeAway: sideNumber === 1 ? HomeAway.HOME : HomeAway.AWAY });

function matchWrite(roundNumber: number, matchNumber: number, teams: readonly [string | null, string | null], extra: Partial<SportEventRoundMatchWrite> = {}): SportEventRoundMatchWrite {
  return {
    id: randomUUID(), roundNumber, matchNumber, sides: [side(1, teams[0]), side(2, teams[1])], isNeutralSite: false,
    scheduledDate: at(roundNumber * 7), scheduledDatePrecision: StartPrecision.DATE_TIME, advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null,
    ...extra,
  };
}

/** A football event with a loaded four-team bracket: two semifinals feeding a final. */
async function bracketEvent(w: SportEventsWorld, league: SeededLeague) {
  const event = await w.event(league, { startsAt: at(7) });
  await w.roundsOn(event, 2);
  const rows = new Map<string, string>();
  for (const name of ['A', 'B', 'C', 'D']) rows.set(name, await w.enter(event, await w.participant(league.id, `${name} ${randomUUID().slice(0, 4)}`)));
  const rowOf = (name: string) => rows.get(name) ?? '';
  const final = matchWrite(2, 1, [null, null]);
  const semiOne = matchWrite(1, 1, [rowOf('A'), rowOf('B')], { advancesToMatchId: final.id, advancesToSideNumber: 1 });
  const semiTwo = matchWrite(1, 2, [rowOf('C'), rowOf('D')], { advancesToMatchId: final.id, advancesToSideNumber: 2 });
  await asWriteRoute(() => w.matches.replaceBracket(event, feedWrite([final, semiOne, semiTwo])));
  const gameOf = async (matchId: string) => {
    const match = (await w.matches.findResultsBySportEvent(event)).find((each) => each.id === matchId);
    if (!match) throw new Error(`No match ${matchId}`);
    return match.games[0];
  };
  return { event, rowOf, final: final.id, semiOne: semiOne.id, semiTwo: semiTwo.id, gameOf };
}

/** Two bracket events of one league: the write goes to `mine`, and `other` must keep every row. */
async function twoBrackets() {
  const w = await postgresSportEvents();
  // Synced, so its Games' provider ids have a mapping to be written at.
  const league = await w.sportLeague({ sport: Sport.FOOTBALL, autoReleaseDays: 7 });
  const mine = await bracketEvent(w, league);
  const other = await bracketEvent(w, league);
  return { w, mine, other, before: await eventRows(other.event) };
}

async function fieldEvent(w: SportEventsWorld, league: SeededLeague) {
  const event = await w.event(league, { startsAt: at(7) });
  await w.roundsOn(event, 2);
  const amy = await w.enter(event, await w.participant(league.id, `Amy ${randomUUID().slice(0, 4)}`));
  return { event, amy };
}

const fieldSide = (sportEventParticipantId: string, score: number) => ({
  sportEventParticipantId, score, scoreToPar: score - 72, periodsCompleted: 18, position: 1, startPosition: null, status: GameSideStatus.FINISHED,
});

describe('PrismaSportEventRoundMatchRepository.replaceBracket', () => {
  it('[leaves-others] replaces only its own event\'s head-to-head matches', async () => {
    const { w, mine, other, before } = await twoBrackets();
    await asWriteRoute(() => w.matches.replaceBracket(mine.event, feedWrite([matchWrite(1, 1, [mine.rowOf('A'), mine.rowOf('D')])])));
    expect((await w.matches.findResultsBySportEvent(mine.event)).length).toBe(1);
    expect(await eventRows(other.event)).toEqual(before);
  });
});

describe('PrismaSportEventRoundMatchRepository.applyStatuses', () => {
  it('[leaves-others] moves only the matches named, leaving the other event\'s and a finished one of its own', async () => {
    const { w, mine, other, before } = await twoBrackets();
    await w.matches.applyResults({
      results: [{ id: mine.semiTwo, status: MatchStatus.COMPLETED, ending: MatchEnding.PLAYED, completedAt: at(7.2), outcomes: [], gameOne: null }],
      sideFills: [], standings: [],
    });
    await w.matches.applyStatuses([{ id: mine.semiOne, status: MatchStatus.IN_PROGRESS }, { id: mine.semiTwo, status: MatchStatus.IN_PROGRESS }]);
    const statuses = new Map((await w.matches.findResultsBySportEvent(mine.event)).map((match) => [match.id, match.status]));
    expect([statuses.get(mine.semiOne), statuses.get(mine.semiTwo), statuses.get(mine.final)]).toEqual([MatchStatus.IN_PROGRESS, MatchStatus.COMPLETED, MatchStatus.SCHEDULED]);
    expect(await eventRows(other.event)).toEqual(before);
  });
});

describe('PrismaSportEventRoundMatchRepository.placeSides', () => {
  it('[leaves-others] places the teams of its own matches through sideTeamUpdates, leaving the other event\'s sides', async () => {
    const { w, mine, other, before } = await twoBrackets();
    await w.matches.placeSides([{ id: mine.final, sides: [{ sideNumber: 1, sportEventParticipantId: mine.rowOf('A') }, { sideNumber: 2, sportEventParticipantId: mine.rowOf('C') }] }], new Date());
    const final = (await w.matches.findResultsBySportEvent(mine.event)).find((match) => match.id === mine.final);
    expect(final?.sides.map((each) => each.sportEventParticipantId)).toEqual([mine.rowOf('A'), mine.rowOf('C')]);
    expect(await eventRows(other.event)).toEqual(before);
  });
});

describe('PrismaSportEventRoundMatchRepository.applyResults', () => {
  it('[leaves-others] writes its own match\'s result, scores (writeSideScores), next side and standings (rewriteStandings), leaving the other event\'s rows', async () => {
    const { w, mine, other, before } = await twoBrackets();
    const game = await mine.gameOf(mine.semiOne);
    await w.matches.applyResults({
      results: [{
        id: mine.semiOne, status: MatchStatus.COMPLETED, ending: MatchEnding.PLAYED, completedAt: at(7.2),
        outcomes: [{ sideNumber: 1, outcome: MatchSideOutcome.WON }, { sideNumber: 2, outcome: MatchSideOutcome.LOST }],
        gameOne: { gameId: game.id, scores: [{ sideNumber: 1, score: 2, shootoutScore: 4 }, { sideNumber: 2, score: 2, shootoutScore: 3 }], enterableFacts: FED_FACTS },
      }],
      sideFills: [{ id: mine.final, sideNumber: 1, sportEventParticipantId: mine.rowOf('A'), teamSetAt: at(7.2) }],
      standings: [{ sportEventParticipantId: mine.rowOf('B'), position: 3, displayPosition: 'T3', status: ParticipantStandingStatus.ELIMINATED, asOf: at(7.2) }],
    });
    expect((await mine.gameOf(mine.semiOne)).sideResults.map((each) => each.score)).toEqual([2, 2]);
    expect(await eventRows(other.event)).toEqual(before);
  });
});

describe('PrismaSportEventRoundMatchRepository.saveGamePeriodScores', () => {
  it('[leaves-others] replaces its own Game\'s periods through writePeriodScores, leaving the other event\'s periods', async () => {
    const { w, mine, other } = await twoBrackets();
    const period = (periodNumber: number, score: number) => ({ kind: PeriodKind.REGULAR, periodNumber, score });
    const otherGame = await other.gameOf(other.semiOne);
    await w.matches.saveGamePeriodScores({ source: FEED_SOURCE, sportEventRoundMatchId: other.semiOne, gameId: otherGame.id, sides: [{ sideNumber: 1, periodScores: [period(1, 3)] }, { sideNumber: 2, periodScores: [period(1, 0)] }] });
    const before = await eventRows(other.event);
    const game = await mine.gameOf(mine.semiOne);
    await w.matches.saveGamePeriodScores({ source: FEED_SOURCE, sportEventRoundMatchId: mine.semiOne, gameId: game.id, sides: [{ sideNumber: 1, periodScores: [period(1, 1)] }, { sideNumber: 2, periodScores: [period(1, 2)] }] });
    await w.matches.saveGamePeriodScores({ source: FEED_SOURCE, sportEventRoundMatchId: mine.semiOne, gameId: game.id, sides: [{ sideNumber: 1, periodScores: [period(1, 0)] }, { sideNumber: 2, periodScores: [period(1, 2)] }] });
    expect((await mine.gameOf(mine.semiOne)).sideResults.map((each) => each.periodScores.map((each2) => each2.score))).toEqual([[0], [2]]);
    expect(before.periods.length).toBe(2);
    expect(await eventRows(other.event)).toEqual(before);
  });
});

describe('PrismaSportEventRoundMatchGameRepository.applySync', () => {
  it('[leaves-others] writes its own event\'s Games, ids, moves and scores, leaving the other event\'s', async () => {
    const { w, mine, other, before } = await twoBrackets();
    const one = await mine.gameOf(mine.semiOne);
    const two = await mine.gameOf(mine.semiTwo);
    await w.games.applySync({ enterableFacts: FED_FACTS,
      sportEventId: mine.event, providerCode: ProviderCode.BALLDONTLIE, created: [], moved: [], rescheduled: [{ id: one.id, scheduledDate: at(8), scheduledDatePrecision: StartPrecision.DATE_TIME}], periods: [],
      mapped: [{ sportEventRoundMatchGameId: one.id, externalId: `S-${randomUUID().slice(0, 6)}` }],
      scores: [{ id: two.id, sportEventRoundMatchId: mine.semiTwo, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [{ sideNumber: 1, score: 7, shootoutScore: null, homeAway: HomeAway.HOME }, { sideNumber: 2, score: 3, shootoutScore: null, homeAway: HomeAway.AWAY }] }],
    });
    expect((await mine.gameOf(mine.semiTwo)).sideResults.map((each) => each.score)).toEqual([7, 3]);
    expect(await eventRows(other.event)).toEqual(before);
  });
});

describe('PrismaSportEventRoundMatchGameRepository.recordProviderNotification', () => {
  it('[leaves-others] stamps only the Games named, leaving the other event\'s Games', async () => {
    const { w, mine, other, before } = await twoBrackets();
    const game = await mine.gameOf(mine.semiOne);
    await asJobUnit(() => w.games.recordProviderNotification([game.id], NOW));
    const games = (await w.matches.findResultsBySportEvent(mine.event)).flatMap((match) => match.games);
    expect(games.map((each) => [each.id === game.id, each.lastProviderNotificationAt])).toEqual(expect.arrayContaining([[true, NOW], [false, null]]));
    expect(await eventRows(other.event)).toEqual(before);
  });
});

describe('PrismaFieldGameRepository.applyResults', () => {
  it('[leaves-others] writes its own event\'s rounds (writeSideResults), cancels its own unfinished ones and leaves the other event\'s rows', async () => {
    const w = await postgresSportEvents();
    const league = await w.sportLeague();
    const mine = await fieldEvent(w, league);
    const other = await fieldEvent(w, league);
    await w.fieldGames.applyResults(other.event, { standingsBefore: await w.fieldGames.findStandings(other.event), writtenAt: new Date(), games: [{ roundNumber: 1, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [fieldSide(other.amy, 35)] }], standings: [] });
    const before = await eventRows(other.event);
    await w.fieldGames.applyResults(mine.event, { standingsBefore: await w.fieldGames.findStandings(mine.event), writtenAt: new Date(), games: [{ roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5), sides: [fieldSide(mine.amy, 70)] }], standings: [] });
    await w.fieldGames.applyResults(mine.event, { standingsBefore: await w.fieldGames.findStandings(mine.event), writtenAt: new Date(), games: [{ roundNumber: 2, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [fieldSide(mine.amy, 35)] }], standings: [], cancelUnfinished: true, feedFinalAt: at(9) });
    expect((await w.fieldGames.findResults(mine.event)).map((row) => [row.roundNumber, row.gameStatus])).toEqual([[1, MatchStatus.COMPLETED], [2, MatchStatus.CANCELLED]]);
    expect(await eventRows(other.event)).toEqual(before);
  });
});
