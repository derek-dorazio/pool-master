/**
 * The third-place match (#2353): a semifinal's loser goes to it as its winner goes to the final,
 * in the same result write and under the same correction lock, and its own result neither crowns
 * a champion nor carries anyone further. The Prisma adapter and the database checks are covered in
 * sport-event-matches.integration.
 */
import { feedLoad, loadBracketOver } from '../../support/feed-bracket-load';
import { recordFinal } from '../../support/match-rows';
import { calledVia, viaAdmin, viaJobHandler } from '../../support/in-memory-background-jobs';
import { NO_SETTLED_SLOTS } from '../../support/no-settled-slots';
import { expect } from '@jest/globals';
import { HomeAway, MatchSideOutcome, ParticipantStandingStatus, SlotKind, Sport, SportEventStatus, type SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import { SportEventBracketService, type BracketMatchInput } from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import { findBracketProblems } from '../../../packages/core-api/src/modules/events/bracket-problems';
import { bracketStandings, MatchResultService } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/match-result-service';
import { testDomainEvents } from '../../support/domain-events';
import { expectDefined } from '../../support/expect-defined';
import { InMemorySportEvents, NO_BRACKET_SEATS, UNCONTENDED_EVENT_ROWS, NO_HELD_MATCHES, UTC_BRACKET_LOCK_RULE, NO_PICKS_ON_EVENT } from '../../support/in-memory-sport-events';
import { recordingDerivations } from '../../support/event-derivations';
import { FED_FACTS } from '../../support/fed-facts';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { slotKindDefinitions } from '../../support/slot-kind-definitions';

const AS_OF = new Date('2030-07-18T20:00:00.000Z');
// The semifinals are round 1, the third-place match round 2, the final round 3.
const SEMIFINALS = 1;
const THIRD_PLACE = 2;
const FINAL = 3;

function sides(one: string | null, two: string | null): BracketMatchInput['sides'] {
  return [
    { sideNumber: 1, sportEventParticipantId: one, homeAway: HomeAway.NONE },
    { sideNumber: 2, sportEventParticipantId: two, homeAway: HomeAway.NONE },
  ];
}

/** Two semifinals: winners to the final, losers to the third-place match, semifinal n's to side n. */
function knockout(teams: { a: string; b: string; c: string; d: string }): BracketMatchInput[] {
  return [
    { roundNumber: SEMIFINALS, matchNumber: 1, sides: sides(teams.a, teams.b), isNeutralSite: true, scheduledDate: null, advancesTo: { roundNumber: FINAL, matchNumber: 1, sideNumber: 1 }, loserAdvancesTo: { roundNumber: THIRD_PLACE, matchNumber: 1, sideNumber: 1 } },
    { roundNumber: SEMIFINALS, matchNumber: 2, sides: sides(teams.c, teams.d), isNeutralSite: true, scheduledDate: null, advancesTo: { roundNumber: FINAL, matchNumber: 1, sideNumber: 2 }, loserAdvancesTo: { roundNumber: THIRD_PLACE, matchNumber: 1, sideNumber: 2 } },
    { roundNumber: THIRD_PLACE, matchNumber: 1, sides: sides(null, null), isNeutralSite: true, scheduledDate: null, advancesTo: null },
    { roundNumber: FINAL, matchNumber: 1, sides: sides(null, null), isNeutralSite: true, scheduledDate: null, advancesTo: null },
  ];
}

async function setup() {
  const store = new InMemorySportEvents();
  const sportRow = store.addSport(Sport.SOCCER);
  const event = store.addEvent({ sport: Sport.SOCCER, status: SportEventStatus.DRAFT });
  const slotIds = store.addRoundSlots(event.id, [{ slotKind: SlotKind.SEMIFINAL }, { slotKind: SlotKind.THIRD_PLACE }, { slotKind: SlotKind.FINAL }]);
  await store.addRounds(event.id, [
    { roundNumber: SEMIFINALS, scheduledDate: new Date('2030-07-14T19:00:00.000Z') },
    { roundNumber: THIRD_PLACE, scheduledDate: new Date('2030-07-18T19:00:00.000Z') },
    { roundNumber: FINAL, scheduledDate: new Date('2030-07-19T19:00:00.000Z') },
  ], (roundNumber) => expectDefined(slotIds[roundNumber - 1], `round ${String(roundNumber)}'s slot`));
  const [a, b, c, d] = ['Spain', 'France', 'Brazil', 'Japan'].map((name, index) => {
    const team = store.addParticipant(sportRow.id, name, { participantType: 'TEAM' });
    return store.addToField(event.id, team.id, { seedNumber: index + 1 }).id;
  });
  let sequence = 0;
  const brackets = calledVia(new SportEventBracketService({ years: OPEN_CHAMPIONSHIP_YEARS, derivations: recordingDerivations(), now: () => new Date(), ...NO_BRACKET_SEATS, ...UNCONTENDED_EVENT_ROWS, ...NO_HELD_MATCHES, ...UTC_BRACKET_LOCK_RULE,
    domainEvents: testDomainEvents(),
    sportEvents: store.sportEventRepo(),
    rounds: store.roundRepo(),
    field: store.fieldRepo(),
    matches: store.matchRepo(),
    ...store.gameReaders(),
    contests: { recheckRemindersOnEvent: async () => undefined },
    ...NO_PICKS_ON_EVENT,
    newId: () => {
      sequence += 1;
      return `match-${String(sequence)}`;
    },
  }), viaAdmin());
  await loadBracketOver(brackets, store.eventGames(), event.id, feedLoad(knockout({ a, b, c, d })));
  const loaded = await store.matchRepo().findResultsBySportEvent(event.id);
  event.status = SportEventStatus.IN_PROGRESS;
  const results = calledVia(new MatchResultService({ ...UNCONTENDED_EVENT_ROWS, ...NO_SETTLED_SLOTS, slotKinds: slotKindDefinitions, derivations: recordingDerivations(), domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), now: () => AS_OF }), viaAdmin(), { recordResults: viaJobHandler });
  const win = (roundNumber: number, matchNumber: number, winnerSideNumber: number) => recordFinal(results, event.id, { roundNumber, matchNumber }, {
    winnerSideNumber,
    sides: [{ sideNumber: 1, score: winnerSideNumber === 1 ? 2 : 1 }, { sideNumber: 2, score: winnerSideNumber === 2 ? 2 : 1 }],
  }, FED_FACTS);
  return { store, event, loaded, win, teams: { a, b, c, d } };
}

function at(matches: readonly SportEventRoundMatchResults[], roundNumber: number): SportEventRoundMatchResults {
  return expectDefined(matches.find((match) => match.roundNumber === roundNumber && match.matchNumber === 1), `round ${String(roundNumber)}'s match 1`);
}

function teamsOf(match: SportEventRoundMatchResults): (string | null)[] {
  return match.sides.map((side) => side.sportEventParticipantId);
}

describe('the third-place match', () => {
  it('is stored with each semifinal naming the third-place match and the side its loser fills', async () => {
    const { loaded } = await setup();

    const thirdPlace = at(loaded, THIRD_PLACE);
    expect(loaded.filter((match) => match.roundNumber === SEMIFINALS).map((match) => [match.loserAdvancesToMatchId, match.loserAdvancesToSideNumber]))
      .toEqual([[thirdPlace.id, 1], [thirdPlace.id, 2]]);
    expect([thirdPlace.loserAdvancesToMatchId, at(loaded, FINAL).loserAdvancesToMatchId]).toEqual([null, null]);
  });

  it('is no second final: a bracket whose third-place match sends its winner nowhere has no problems', () => {
    const problems = findBracketProblems(knockout({ a: 'a', b: 'b', c: 'c', d: 'd' }), {
      roundNumbers: new Set([SEMIFINALS, THIRD_PLACE, FINAL]), finalRoundNumbers: new Set([FINAL]), fieldIds: new Set(['a', 'b', 'c', 'd']),
    });

    expect(problems).toEqual([]);
  });

  it('refuses a bracket whose two semifinals send their losers to the same side', () => {
    const [first, second, ...rest] = knockout({ a: 'a', b: 'b', c: 'c', d: 'd' });
    const problems = findBracketProblems([first, { ...second, loserAdvancesTo: { roundNumber: THIRD_PLACE, matchNumber: 1, sideNumber: 1 } }, ...rest], {
      roundNumbers: new Set([SEMIFINALS, THIRD_PLACE, FINAL]), finalRoundNumbers: new Set([FINAL]), fieldIds: new Set(['a', 'b', 'c', 'd']),
    });

    expect(problems).toEqual(['two matches advance to round 2 match 1 side 1']);
  });

  it('takes a semifinal\'s loser on that semifinal\'s side in the same write that sends its winner to the final', async () => {
    const { win, teams } = await setup();

    const after = await win(SEMIFINALS, 1, 2);

    expect(teamsOf(at(after, FINAL))).toEqual([teams.b, null]);
    expect(teamsOf(at(after, THIRD_PLACE))).toEqual([teams.a, null]);
  });

  it('sets the loser\'s side of the third-place match at the later of its semifinal\'s two sides\' times, as the winner\'s side of the final, never the time of the result', async () => {
    const { win, store, event } = await setup();
    const semifinal = at(store.matchRows.filter((match) => match.sportEventId === event.id), SEMIFINALS);
    const [earlier, later] = [new Date('2030-07-01T17:00:00Z'), new Date('2030-07-02T17:00:00Z')];
    semifinal.sides = semifinal.sides.map((side) => ({ ...side, teamSetAt: side.sideNumber === 1 ? earlier : later }));

    const after = await win(SEMIFINALS, 1, 2);

    expect(at(after, FINAL).sides.map((side) => side.teamSetAt)).toEqual([later, null]);
    expect(at(after, THIRD_PLACE).sides.map((side) => side.teamSetAt)).toEqual([later, null]);
    const stored = store.matchRows.filter((match) => match.sportEventId === event.id);
    expect(at(stored, THIRD_PLACE).sides.map((side) => side.teamSetAt)).toEqual([later, null]);
  });

  it('swaps the loser along with the winner when a semifinal\'s result is corrected before the next matches start', async () => {
    const { win, teams, store, event } = await setup();
    await win(SEMIFINALS, 1, 2);

    const after = await win(SEMIFINALS, 1, 1);

    expect(teamsOf(at(after, FINAL))).toEqual([teams.a, null]);
    expect(teamsOf(at(after, THIRD_PLACE))).toEqual([teams.b, null]);
    const stored = store.matchRows.filter((match) => match.sportEventId === event.id);
    expect(teamsOf(at(stored, THIRD_PLACE))).toEqual([teams.b, null]);
  });

  it('refuses (409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED) changing a semifinal\'s winner once the third-place match has a result, naming the loser', async () => {
    const { win } = await setup();
    await win(SEMIFINALS, 1, 2);
    await win(SEMIFINALS, 2, 1);
    await win(THIRD_PLACE, 1, 1);

    await expect(win(SEMIFINALS, 1, 1)).rejects.toMatchObject({ code: 'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED', statusCode: 409, message: expect.stringContaining('loser already played') });
  });

  it('crowns no champion and carries its winner no further: the third-place winner ranks with the other semifinal loser, below both finalists', async () => {
    const { win, teams } = await setup();
    await win(SEMIFINALS, 1, 2);
    await win(SEMIFINALS, 2, 1);
    const after = await win(THIRD_PLACE, 1, 1);
    expect(at(after, THIRD_PLACE).sides.map((side) => side.outcome)).toEqual([MatchSideOutcome.WON, MatchSideOutcome.LOST]);

    const standings = new Map(bracketStandings(after, AS_OF, 3, slotKindDefinitions.allDefinitions()).map((row) => [row.sportEventParticipantId, row]));

    expect([teams.a, teams.d].map((team) => expectDefined(standings.get(team), team).status)).toEqual([ParticipantStandingStatus.ELIMINATED, ParticipantStandingStatus.ELIMINATED]);
    expect(expectDefined(standings.get(teams.a), 'the third-place winner').position).toBe(expectDefined(standings.get(teams.d), 'the third-place loser').position);
    expect([teams.b, teams.c].map((team) => expectDefined(standings.get(team), team).status)).toEqual([ParticipantStandingStatus.ACTIVE, ParticipantStandingStatus.ACTIVE]);
    expect(expectDefined(standings.get(teams.b), 'a finalist').position ?? Infinity).toBeLessThan(expectDefined(standings.get(teams.a), 'the third-place winner').position ?? 0);
  });
});
