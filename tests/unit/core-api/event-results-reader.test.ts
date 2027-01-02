/** An event's results as a root admin reads and corrects them (#3284): which values a Game and its sides hold, where each came from, and whether it takes an entry. */
import { expect } from '@jest/globals';
import type { EnteredStandingAdminOverride, FieldRoundResults, FieldRoundSide } from '@poolmaster/shared/db';
import {
  AdminOverrideFact, AdminOverrideKind, GameSideStatus, MatchFormat, MatchStatus,
  ScoringFamily, SlotKind, SportEventStatus, StartPrecision, type SportEventRoundMatchResults,
} from '@poolmaster/shared/domain';
import { EventResultsReader, type EventResultsReaderDeps } from '../../../packages/core-api/src/modules/events/event-results-reader';
import { toEventResultsResponse } from '../../../packages/core-api/src/mappers/event-results.mapper';
import { buildSportEvent } from '../../factories';
import { expectDefined } from '../../support/expect-defined';
import { legacyMatch, type HomeAwayFields } from '../../support/match-sides';
import { roundSlot } from '../../support/round-slots';
import { scoringFamilyDefinitions } from '../../support/scoring-family-definitions';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';
import { slotKindDefinitions } from '../../support/slot-kind-definitions';

const EVENT = 'event-1';
const KICKOFF = new Date('2027-09-12T17:00:00.000Z');
const ENTERED_AT = new Date('2027-09-13T09:00:00.000Z');

interface World {
  status?: SportEventStatus;
  family?: ScoringFamily;
  slotKind?: SlotKind;
  match?: SportEventRoundMatchResults | null;
  /** The event's matches by round and where each winner goes; one game of a week alone unless given. */
  links?: { roundNumber: number; advancesToMatchId: string | null }[];
  round?: FieldRoundResults | null;
  standing?: EnteredStandingAdminOverride[];
  yearClosed?: boolean;
}

function readerOver({ status = SportEventStatus.IN_PROGRESS, family = ScoringFamily.HEAD_TO_HEAD, slotKind = SlotKind.WEEK, match = null, links = [{ roundNumber: 1, advancesToMatchId: null }], round = null, standing = [], yearClosed = false }: World) {
  const deps: EventResultsReaderDeps = {
    sportEvents: {
      findPlay: async () => ({ ...buildSportEvent({ id: EVENT, status, scoringFamily: family }), venue: null, location: null, format: null, endDate: null, endDatePrecision: null, slotDefinitions: [{ id: 'slot', slotKind, matchFormat: MatchFormat.HEAD_TO_HEAD }] }),
      findScoringFamily: async (id) => ({ id, scoringFamily: family }),
    },
    slotKinds: slotKindDefinitions,
    years: { isFrozen: async () => yearClosed },
    matches: { findMatchLinks: async () => links },
    rounds: { findIdByNumber: async (_event, roundNumber) => (roundNumber === 1 ? 'round-1' : null) },
    gameResults: { matchResults: async () => match },
    fieldGames: { findRoundResults: async () => round },
    fieldRows: { findCompetitorNames: async (ids) => new Map(ids.map((id) => [id, `The ${id}`])) },
    overrides: { standingOverridesOfResults: async () => standing },
    scoringFamilies: scoringFamilyDefinitions,
  };
  return new EventResultsReader(deps);
}

/** A single game between two teams, its feed kickoff timed, in a week unless `over` says. */
const gameMatch = (status: MatchStatus, over: HomeAwayFields & Partial<SportEventRoundMatchResults> = {}) => legacyMatch({
  id: 'match-1', sportEventId: EVENT, slot: roundSlot(SlotKind.WEEK), status, scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME,
  homeSportEventParticipantId: 'home', awaySportEventParticipantId: 'away', ...over,
});

/** A correction a root admin entered of a fact of the event's Game, or of its side 1. */
const correctionOf = (fact: AdminOverrideFact, gameId: string, subjectId: string): EnteredStandingAdminOverride => ({
  ...standingOverrideOn(gameId, { id: 'override-1', ...factAt(fact, { sportEventId: EVENT, gameId, sideNumber: 1 }), kind: AdminOverrideKind.CORRECTION, subjectId, note: 'From the box score', enteredAt: ENTERED_AT }),
  enteredBy: { id: 'admin', firstName: 'Ada', lastName: 'Min', username: 'ada', email: 'ada@example.com' },
});

/** Each fact of the match's one Game, or of a side of it, with its source and refusal. */
async function matchValues(world: World) {
  const game = expectDefined((await readerOver(world).matchResults(EVENT, 'match-1'))[0]);
  const shown = (values: typeof game.values): Partial<Record<AdminOverrideFact, [string | null, string | null]>> => Object.fromEntries(values.map(({ fact, source, entryRefusal }) => [fact, [source, entryRefusal]]));
  return { game: shown(game.values), side: shown(expectDefined(game.sides[0]).values), sides: game.sides };
}

describe('EventResultsReader.matchResults', () => {
  it('names the away team first as a schedule does, gives every side the same facts, and calls a value the feed\'s, none where there is no value', async () => {
    const { game, side, sides } = await matchValues({ match: gameMatch(MatchStatus.IN_PROGRESS) });

    expect(sides.map((each) => each.name)).toEqual(['The away', 'The home']);
    expect(new Set(sides.map((each) => each.values.map(({ fact }) => fact).join())).size).toBe(1);
    expect(game.GAME_KICKOFF).toEqual(['FEED', 'GAME_KICKOFF_FED']);
    expect(side.GAME_SIDE_SCORE).toEqual([null, null]);
  });

  it('leaves out the score by period of a game whose slot keeps none, and the name of a side with no team yet', async () => {
    const { side, sides } = await matchValues({ match: gameMatch(MatchStatus.SCHEDULED, { slot: roundSlot(SlotKind.WEEK, { periods: null }), homeSportEventParticipantId: null, awaySportEventParticipantId: null }) });

    expect(Object.keys(side)).toEqual(['GAME_SIDE_SCORE']);
    expect(sides.map(({ sportEventParticipantId, name }) => [sportEventParticipantId, name])).toEqual([[null, null], [null, null]]);
  });

  it('shows the admin as the source of a value a correction stands on, with who entered it and why, and of no other', async () => {
    const match = gameMatch(MatchStatus.IN_PROGRESS);
    const gameId = expectDefined(match.games[0]).id;
    const standing = [correctionOf(AdminOverrideFact.GAME_SIDE_SCORE, gameId, 'side-result-1')];
    const answer = toEventResultsResponse(await readerOver({ match, standing }).matchResults(EVENT, 'match-1'));

    const scores = expectDefined(answer.games[0]).sides.map(({ sideNumber, values }) => [sideNumber, expectDefined(values.find((value) => value.fact === 'GAME_SIDE_SCORE'))] as const);
    expect(new Map(scores).get(1)).toMatchObject({ source: 'ADMIN', adminOverride: { id: 'override-1', subjectId: 'side-result-1', note: 'From the box score', enteredBy: { id: 'admin' }, enteredAt: ENTERED_AT.toISOString() } });
    expect(new Map(scores).get(2)).toMatchObject({ source: null, adminOverride: null });
  });

  it('takes a kickoff the feed never timed, and one the admin entered', async () => {
    const match = gameMatch(MatchStatus.SCHEDULED, { scheduledDate: null, scheduledDatePrecision: null });
    expect((await matchValues({ match })).game.GAME_KICKOFF).toEqual([null, null]);
    const entered = gameMatch(MatchStatus.SCHEDULED);
    const gameId = expectDefined(entered.games[0]).id;
    const fill = { ...correctionOf(AdminOverrideFact.GAME_KICKOFF, gameId, gameId), kind: AdminOverrideKind.FILL };
    expect((await matchValues({ match: entered, standing: [fill] })).game.GAME_KICKOFF).toEqual(['ADMIN', null]);
  });

  it.each([
    ['a week\'s game not yet played can be', {}, MatchStatus.SCHEDULED, null],
    ['one already called off holds the only status there is to enter', {}, MatchStatus.CANCELLED, 'ADMIN_OVERRIDE_SAME_AS_FEED'],
    ['one with a result cannot', {}, MatchStatus.COMPLETED, 'MATCH_ALREADY_PLAYED'],
    ['one of a draft is edited freely', { status: SportEventStatus.DRAFT }, MatchStatus.SCHEDULED, 'SPORT_EVENT_NOT_RELEASED'],
    ['one of a cancelled event cannot', { status: SportEventStatus.CANCELLED }, MatchStatus.SCHEDULED, 'SPORT_EVENT_TAKES_NO_SCORES'],
    ['one of a linked bracket cannot', { links: [{ roundNumber: 1, advancesToMatchId: 'final' }] }, MatchStatus.SCHEDULED, 'MATCH_IN_BRACKET'],
    ['one of a reseeded bracket, which links no game, cannot', { links: [{ roundNumber: 1, advancesToMatchId: null }, { roundNumber: 2, advancesToMatchId: null }] }, MatchStatus.SCHEDULED, 'MATCH_IN_BRACKET'],
  ])('says whether a game can be called off: %s', async (_title, world, status, refusal) => {
    expect((await matchValues({ ...world, match: gameMatch(status) })).game.GAME_STATUS).toEqual(['FEED', refusal]);
  });

  it('takes no status by hand on a Game of a series, and no score on a cancelled event', async () => {
    const match = gameMatch(MatchStatus.IN_PROGRESS, { slot: roundSlot(SlotKind.WEEK, { seriesGames: 7 }) });
    expect((await matchValues({ match })).game.GAME_STATUS).toEqual(['FEED', 'GAME_STATUS_INVALID']);
    expect(new Set(Object.values((await matchValues({ match, status: SportEventStatus.CANCELLED })).side).map(([, refusal]) => refusal))).toEqual(new Set(['SPORT_EVENT_TAKES_NO_SCORES']));
  });

  it('takes no entry of any value once the championship year is closed', async () => {
    const { game, side } = await matchValues({ match: gameMatch(MatchStatus.IN_PROGRESS), yearClosed: true });
    expect(new Set([...Object.values(game), ...Object.values(side)].map(([, refusal]) => refusal))).toEqual(new Set(['CHAMPIONSHIP_YEAR_CLOSED']));
  });

  it('refuses a match that is not the event\'s', async () => {
    await expect(readerOver({ match: gameMatch(MatchStatus.SCHEDULED, { sportEventId: 'event-2' }) }).matchResults(EVENT, 'match-1')).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
    await expect(readerOver({}).matchResults(EVENT, 'match-1')).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
  });
});

describe('EventResultsReader.roundResults', () => {
  const side = (sideNumber: number, name: string, over: Partial<FieldRoundSide> = {}): FieldRoundSide => ({ sideNumber, sportEventParticipantId: `row-${name}`, name, score: null, scoreToPar: null, periodsCompleted: null, position: null, status: null, ...over });
  const round = (sides: FieldRoundSide[]): FieldRoundResults => ({ sportEventId: EVENT, roundNumber: 1, gameId: 'game-1', status: MatchStatus.IN_PROGRESS, sides });

  it('orders a field by place, then score to par, then name, those with neither last', async () => {
    const sides = [side(1, 'Zoe'), side(2, 'Amy'), side(3, 'Over', { score: 74, scoreToPar: 2 }), side(4, 'Under', { score: 68, scoreToPar: -4 }), side(5, 'Second', { position: 2 }), side(6, 'First', { position: 1 }), side(7, 'Amy')];
    const [game] = await readerOver({ family: ScoringFamily.STROKE_PLAY, round: round(sides) }).roundResults(EVENT, 1);

    expect(expectDefined(game).sides.map((each) => each.sideNumber)).toEqual([6, 5, 4, 3, 2, 7, 1]);
  });

  it.each([
    ['a stroke play event a round', ScoringFamily.STROKE_PLAY, { score: 68, scoreToPar: -4, periodsCompleted: 18, status: GameSideStatus.FINISHED }, 'STROKE_PLAY_ROUND'],
    ['a race a result', ScoringFamily.FINISH_POSITION, { position: 1, status: GameSideStatus.FINISHED }, 'RACE_RESULT'],
  ])('holds the one fact its scoring family keeps of a competitor: %s', async (_title, family, result, fact) => {
    const [game] = await readerOver({ family, round: round([side(1, 'First', result)]) }).roundResults(EVENT, 1);

    expect(expectDefined(expectDefined(game).sides[0]).values).toMatchObject([{ fact, source: 'FEED', adminOverride: null, entryRefusal: null }]);
    expect(expectDefined(game).values).toMatchObject([{ fact: 'GAME_STATUS', entryRefusal: 'SPORT_EVENT_NOT_BRACKET' }]);
  });

  it('answers no Game before the round is played', async () => {
    await expect(readerOver({ family: ScoringFamily.STROKE_PLAY }).roundResults(EVENT, 1)).resolves.toEqual([]);
  });
});
