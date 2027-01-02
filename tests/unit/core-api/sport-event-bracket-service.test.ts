import { addRoundMatchesOver, feedLoad, loadBracketOver } from '../../support/feed-bracket-load';
import { randomUUID } from 'node:crypto';
import { calledVia, viaAdmin, adminStart } from '../../support/in-memory-background-jobs';
import { bracketInput, homeAwayOf, MatchSide, sideNumberOfMatchSide, sideOneSpread, type HomeAwayBracketInput, withHomeAway } from '../../support/match-sides';
import { ADMIN_SOURCE } from '../../support/fed-facts';
import { testDomainEvents } from '../../support/domain-events';
import { expect, jest } from '@jest/globals';
import type { ContestRepository } from '@poolmaster/shared/db';
import { type BracketSeat, BackgroundJobType, BracketBlockerKind, HomeAway, ProviderCode, ProviderSyncStart, isAtPlace, matchSpread, PeriodKind, MatchStatus, SlotKind, SlotPairing, Sport, SportEventStatus, SportEventParticipantStatus, StartPrecision } from '@poolmaster/shared/domain';
import { findBracketProblems } from '../../../packages/core-api/src/modules/events/bracket-problems';
import {
  SportEventBracketService,
  type BracketMatchInput,
  type FeedBracketLoad,
} from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import { expectDefined } from '../../support/expect-defined';
import { InMemorySportEvents, NO_BRACKET_SEATS, UNCONTENDED_EVENT_ROWS, NO_HELD_MATCHES, UTC_BRACKET_LOCK_RULE, NO_PICKS_ON_EVENT } from '../../support/in-memory-sport-events';
import { eventLiveStandingsJob } from '../../support/live-standings-jobs';
import { eventPagesClearJob } from '../../support/event-pages-jobs';
import { eventLocksRefreshJob, remindersRecheckJob, slotDatesRefreshJob, slotTiebreakersRefreshJob } from '../../support/slot-tiebreaker-jobs';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { recordingDerivations } from '../../support/event-derivations';
import { testEventResults } from '../../support/event-results';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { ofKind, slotKindDefinitions } from '../../support/slot-kind-definitions';

// A bracket's rules against an in-memory store: what loading refuses, what a match edit may
// change before and after release, what release still needs, and the First Four's play-in places.
// The Prisma adapter and the database checks are covered in sport-event-matches.integration.

const NOW = new Date('2027-03-01T12:00:00.000Z');
const TEAMS = ['Duke', 'Vermont', 'Houston', 'Texas'] as const;

function setup({ sport = Sport.BASKETBALL, status = SportEventStatus.DRAFT, picks = NO_PICKS_ON_EVENT, pairing = SlotPairing.FIXED, firstSlotKind = SlotKind.SEMIFINAL, syncProviderCode }: {
  sport?: Sport;
  /** The provider every sync kind of the event's league reads (#3278 reads its scores provider); a synced event's id is a uuid, as a sync job's payload needs. */
  syncProviderCode?: ProviderCode;
  status?: SportEventStatus;
  picks?: typeof NO_PICKS_ON_EVENT;
  /** How the semifinals' slot pairs its winners in the final: RESEEDED places them by seed (#2006, #1926). */
  pairing?: SlotPairing;
  /** The kind of round 1's slot: a WEEK makes it a round of games (#3265). */
  firstSlotKind?: SlotKind;
} = {}) {
  const store = new InMemorySportEvents();
  const sportRow = store.addSport(sport);
  const sportLeague = store.addSportLeague(sportRow.id, 'NCAA Men\'s Basketball');
  const event = store.addEvent({ sportLeagueId: sportLeague.id, sport, status, ...(syncProviderCode === undefined ? {} : { syncProviderCode, id: randomUUID() }) });
  // The semifinals and the final, each round in a slot of its own (#2006).
  const [semifinal, final] = store.addRoundSlots(event.id, [{ slotKind: firstSlotKind, pairing }, { slotKind: SlotKind.FINAL, pairing: SlotPairing.FIXED }]);
  void store.addRounds(event.id, [
    { roundNumber: 1, scheduledDate: new Date('2027-03-18T16:00:00.000Z') },
    { roundNumber: 2, scheduledDate: new Date('2027-03-20T16:00:00.000Z') },
  ], (roundNumber) => expectDefined(roundNumber === 1 ? semifinal : final, `round ${String(roundNumber)}'s slot`));
  const [duke, vermont, houston, texas] = TEAMS.map((name, index) => {
    const team = store.addParticipant(sportRow.id, name, { participantType: 'TEAM' });
    return store.addToField(event.id, team.id, { seedNumber: index + 1 });
  });
  let sequence = 0;
  const reminderRechecks = jest.fn<ContestRepository['recheckRemindersOnEvent']>().mockResolvedValue(undefined);
  const domainEvents = new RecordingDomainEvents();
  // The bracket's result changes reach the results step (#3113), which writes their jobs to the store.
  const derivations = recordingDerivations(undefined, { results: testEventResults(domainEvents, store.sportEventRepo()) });
  const service = calledVia(new SportEventBracketService({ years: OPEN_CHAMPIONSHIP_YEARS, derivations, ...NO_BRACKET_SEATS, ...UNCONTENDED_EVENT_ROWS, ...NO_HELD_MATCHES, ...UTC_BRACKET_LOCK_RULE,
    sportEvents: store.sportEventRepo(),
    rounds: store.roundRepo(),
    field: store.fieldRepo(),
    matches: store.matchRepo(),
    ...store.gameReaders(),
    contests: { recheckRemindersOnEvent: reminderRechecks },
    ...picks,
    domainEvents,
    now: () => NOW,
    newId: () => {
      sequence += 1;
      return `match-${sequence}`;
    },
  }), viaAdmin());
  return { store, service, event, sportRow, sportLeague, duke, vermont, houston, texas, reminderRechecks, domainEvents, derivations };
}

/** A bracket written home and away, on its sides as the service takes it: away on side 1, home on side 2. */
function onSides(matches: readonly HomeAwayBracketInput[]): BracketMatchInput[] {
  return matches.map(bracketInput);
}

/** Two semifinals feeding a final: the smallest whole bracket. */
function fourTeamBracket(ids: { duke: string; vermont: string; houston: string; texas: string }): HomeAwayBracketInput[] {
  return [
    ({ matchNumber: 1, roundNumber: 1, homeSportEventParticipantId: ids.duke, awaySportEventParticipantId: ids.vermont, isNeutralSite: true, scheduledDate: null, advancesTo: { roundNumber: 2, matchNumber: 1, side: MatchSide.HOME } }),
    ({ matchNumber: 2, roundNumber: 1, homeSportEventParticipantId: ids.houston, awaySportEventParticipantId: ids.texas, isNeutralSite: true, scheduledDate: null, advancesTo: { roundNumber: 2, matchNumber: 1, side: MatchSide.AWAY } }),
    // Each round numbers its matches from 1 (#2161): the final is round 2's match 1.
    ({ matchNumber: 1, roundNumber: 2, homeSportEventParticipantId: null, awaySportEventParticipantId: null, isNeutralSite: true, scheduledDate: null, advancesTo: null }),
  ];
}

/** The stored match at a place, as a caller of the match writes holds it: a read's copy, so a later write leaves it as it was. */
function storedMatch(context: ReturnType<typeof setup>, place: { roundNumber: number; matchNumber: number }) {
  return { ...expectDefined(context.store.matchRows.find((match) => isAtPlace(match, place)), `round ${String(place.roundNumber)} match ${String(place.matchNumber)}`) };
}

/** The picks side for an event whose named games have picks (#720). */
function picksOn(...pickedMatchIds: string[]): typeof NO_PICKS_ON_EVENT {
  return { predictions: { hasAnyOnMatch: async (sportEventRoundMatchId) => pickedMatchIds.includes(sportEventRoundMatchId) } };
}

/** A match's spread from the home side, side 2: side 1 holds its opposite. */
function homeSpreadOf(match: Parameters<typeof matchSpread>[0]): number | null {
  const spread = matchSpread(match);
  return spread === null ? null : 0 - spread;
}

function bracketOf(context: ReturnType<typeof setup>): HomeAwayBracketInput[] {
  return fourTeamBracket({ duke: context.duke.id, vermont: context.vermont.id, houston: context.houston.id, texas: context.texas.id });
}

describe('SportEventBracketService.loadBracket', () => {
  it('stores every match with the next match and side its winner moves on to', async () => {
    const context = setup();

    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    const matches = context.store.matchRows;

    expect(matches.map((match) => [match.matchNumber, match.roundNumber, match.advancesToMatchId, homeAwayOf(match).advancesToSide])).toEqual([
      [1, 1, 'match-3', MatchSide.HOME],
      [2, 1, 'match-3', MatchSide.AWAY],
      [1, 2, null, null],
    ]);
    expect(matches.every((match) => match.status === MatchStatus.SCHEDULED)).toBe(true);
  });

  it('loads a bracket played in one slot with no FINAL kind (a tennis Slam), its final where its links end, and refuses one whose links end twice', async () => {
    const context = setup();
    // Both rounds in the event's one TOURNAMENT slot, as a Slam's seven are.
    const [slam] = context.store.addRoundSlots(context.event.id, [{ slotKind: SlotKind.TOURNAMENT }]);
    for (const round of context.store.roundRows) round.slot = { ...round.slot, seasonSlotId: expectDefined(slam, 'the Slam slot'), ...ofKind(SlotKind.TOURNAMENT) };

    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    expect(context.store.matchRows).toHaveLength(3);
    const twoEnds = bracketOf(context).map((match) => (match.matchNumber === 2 ? { ...match, advancesTo: null } : match));
    await expect(loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(twoEnds)))).rejects.toMatchObject({ code: 'BRACKET_INVALID' });
  });

  it('sets each side\'s team at the time its seat says, else at the load, and an empty side at none (10h.2d)', async () => {
    const context = setup();
    const announced = new Date('2027-03-16T00:00:00.000Z');
    const [first, ...rest] = onSides(bracketOf(context));
    const before = Date.now();

    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad([{ ...first, sides: first.sides.map((side) => ({ ...side, teamSetAt: announced })) }, ...rest]));
    const matches = context.store.matchRows;

    const [seated, loaded, final] = matches;
    expect(seated.sides.map((side) => side.teamSetAt)).toEqual([announced, announced]);
    expect(loaded.sides.every((side) => (side.teamSetAt?.getTime() ?? 0) >= before)).toBe(true);
    expect(final.sides.map((side) => side.teamSetAt)).toEqual([null, null]);
  });

  it('replaces the bracket already loaded rather than adding to it', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));

    const [semifinal] = bracketOf(context);
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides([{ ...semifinal, advancesTo: null }])));
    const matches = context.store.matchRows;

    expect(matches.map((match) => match.matchNumber)).toEqual([1]);
  });

  it('refuses (422 BRACKET_INVALID) a bracket with problems and leaves the stored one alone', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    const [first, second, final] = bracketOf(context);

    await expect(loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides([first, { ...second, matchNumber: 1 }, final]))))
      .rejects.toMatchObject({ code: 'BRACKET_INVALID' });
    expect(context.store.matchRows).toHaveLength(3);
  });

  it('refuses (409 SPORT_EVENT_BRACKET_LOCKED) once the event is released', async () => {
    const context = setup({ status: SportEventStatus.SCHEDULED });

    await expect(loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context)))))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_BRACKET_LOCKED' });
  });

  it('refuses (422 SPORT_EVENT_NOT_BRACKET) an event whose sport is not played as a bracket', async () => {
    const context = setup({ sport: Sport.GOLF });

    await expect(loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context)))))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_BRACKET' });
    await expect(context.service.listSchedule(context.event.id))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_BRACKET' });
  });

  it('refuses (404 EVENT_NOT_FOUND) an event that does not exist', async () => {
    const { service } = setup();

    await expect(service.listSchedule('no-such-event')).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' });
  });

  it('answers one Game\'s result by its id, and refuses (404 BRACKET_MATCH_NOT_FOUND) a Game that is not the event\'s', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    const [match] = await context.service.listSchedule(context.event.id);
    const gameId = expectDefined(match.games[0]).id;
    const other = context.store.addEvent({ ...context.event, id: 'another-event' });

    const found = await context.service.getGameResult(context.event.id, gameId);

    expect([found.id, found.gameNumber]).toEqual([gameId, 1]);
    await expect(context.service.getGameResult(context.event.id, 'no-such-game')).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
    await expect(context.service.getGameResult(other.id, gameId)).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
  });
});

describe('findBracketProblems', () => {
  const ids = { duke: 'duke', vermont: 'vermont', houston: 'houston', texas: 'texas' };
  // Round 2 is played in the event's FINAL slot (#2006).
  const context = { roundNumbers: new Set([1, 2]), finalRoundNumbers: new Set([2]), fieldIds: new Set(Object.values(ids)) };
  const [first, second, final] = fourTeamBracket(ids);

  it('finds nothing wrong with a whole bracket, or with one whose later sides wait on their teams', () => {
    expect(findBracketProblems(onSides([first, second, final]), context)).toEqual([]);
    expect(findBracketProblems(onSides([{ ...first, homeSportEventParticipantId: null }, second, final]), context)).toEqual([]);
  });

  it('accepts a play-in game whose loser fills a side of another game of its own round, as the NBA\'s seventh-place loser plays the nine-ten winner', () => {
    const playIn = [
      { ...first, advancesTo: null, loserAdvancesTo: { roundNumber: 1, matchNumber: 3, side: MatchSide.HOME } },
      { ...second, advancesTo: { roundNumber: 1, matchNumber: 3, side: MatchSide.AWAY } },
      { ...first, matchNumber: 3, homeSportEventParticipantId: null, awaySportEventParticipantId: null, advancesTo: null },
    ];

    expect(findBracketProblems(onSides(playIn), { ...context, finalRoundNumbers: null })).toEqual([]);
  });

  it('refuses games of one round that feed each other round in a circle, naming each game the circle returns to', () => {
    const circle = [
      { ...first, homeSportEventParticipantId: null, advancesTo: { roundNumber: 1, matchNumber: 2, side: MatchSide.HOME } },
      { ...second, homeSportEventParticipantId: null, advancesTo: { roundNumber: 1, matchNumber: 1, side: MatchSide.HOME } },
    ];

    expect(findBracketProblems(onSides(circle), { ...context, finalRoundNumbers: null })).toEqual([
      'round 1 match 1 is fed, through its own round, by its own result',
      'round 1 match 2 is fed, through its own round, by its own result',
    ]);
  });

  it('accepts a bye: a team placed straight into a later round on a side no match fills', () => {
    const byeFinal = { ...final, awaySportEventParticipantId: ids.texas };
    const problems = findBracketProblems(onSides([first, byeFinal]), { ...context, fieldIds: context.fieldIds });

    expect(problems).toEqual([]);
  });

  it('accepts games none of which link anywhere, as a week of NFL games is, even in a league that reseeds', () => {
    const week = [{ ...first, advancesTo: null }, { ...second, advancesTo: null }];

    expect(findBracketProblems(onSides(week), context)).toEqual([]);
    expect(findBracketProblems(onSides(week), { ...context, reseeds: true })).toEqual([]);
  });

  it('still asks unlinked games over several rounds, a reseeded bracket, for one final in its FINAL slot\'s round', () => {
    const twoFinals = [{ ...first, advancesTo: null }, { ...second, advancesTo: null, roundNumber: 2 }, { ...final, advancesTo: null }];

    expect(findBracketProblems(onSides(twoFinals), { ...context, reseeds: true })).toEqual(['a bracket has one final, the one match of its FINAL slot\'s round, but this one has 2']);
  });

  it('lets a group matchday\'s winners advance nowhere in a tournament\'s bracket, its knockout still asked for one final, and still refuses one outside a group round (#2241)', () => {
    // Round 1 is a group matchday (a team plays on after a loss); round 2 the final.
    const groupThenFinal = [{ ...first, advancesTo: null }, { ...second, advancesTo: null }, { ...final, homeSportEventParticipantId: ids.duke, awaySportEventParticipantId: ids.texas }];

    expect(findBracketProblems(onSides(groupThenFinal), { ...context, nonKnockoutRounds: new Set([1]) })).toEqual([]);
    expect(findBracketProblems(onSides(groupThenFinal), context)).toContain('round 1 match 1\'s winner advances nowhere, but it is not the final');
  });

  it('lets a team play several games of a round of games, and two teams meet twice in it, and still refuses one team on both sides of a game (#3265)', () => {
    const week = [{ ...first, advancesTo: null }, { ...second, advancesTo: null, homeSportEventParticipantId: ids.duke }, { ...first, matchNumber: 3, advancesTo: null }];
    const roundOfGames = { ...context, nonKnockoutRounds: new Set([1]) };

    expect(findBracketProblems(onSides(week), roundOfGames)).toEqual([]);
    expect(findBracketProblems(onSides([...week, { ...first, matchNumber: 4, advancesTo: null, awaySportEventParticipantId: ids.duke }]), roundOfGames))
      .toEqual(['round 1 match 4 side 2 names the same field row as round 1 match 4 side 1']);
  });

  it('leaves the final and unplaced winners alone when the event\'s slots are not known yet (a data file before its load)', () => {
    const unplaced = [first, { ...second, advancesTo: null }, final];

    expect(findBracketProblems(onSides(unplaced), { ...context, finalRoundNumbers: null })).toEqual([]);
  });

  it('still checks the sides of games that link nowhere', () => {
    const week = [{ ...first, advancesTo: null }, { ...second, advancesTo: null, homeSportEventParticipantId: ids.duke }];

    expect(findBracketProblems(onSides(week), context)).toEqual(['round 1 match 2 side 2 names the same field row as round 1 match 1 side 2']);
  });

  it.each([
    ['a match number used twice within one round', [first, { ...second, matchNumber: 1 }, final], 'round 1 match 1 is used more than once'],
    ['a round the event does not have', [first, second, { ...final, roundNumber: 3 }], 'round 3 match 1 is in a round the event does not have'],
    ['a side naming a field row the event lacks', [{ ...first, homeSportEventParticipantId: 'stranger' }, second, final], 'round 1 match 1 side 2 names stranger, which is not on the event\'s field'],
    ['a team named twice', [first, { ...second, homeSportEventParticipantId: ids.duke }, final], 'round 1 match 2 side 2 names the same field row as round 1 match 1 side 2'],
    ['the two sides naming one team', [{ ...first, awaySportEventParticipantId: ids.duke }, second, final], 'round 1 match 1 side 2 names the same field row as round 1 match 1 side 1'],
    ['a winner advancing to a match the bracket lacks', [first, { ...second, advancesTo: { roundNumber: 2, matchNumber: 9, side: MatchSide.AWAY } }, final], 'round 1 match 2 advances to round 2 match 9, which the bracket does not have'],
    ['a winner advancing to a match in an earlier round', [first, second, { ...final, advancesTo: { roundNumber: 1, matchNumber: 2, side: MatchSide.HOME } }], 'round 2 match 1 advances to round 1 match 2, which is in an earlier round'],
    ['two winners advancing to one side', [first, { ...second, advancesTo: { roundNumber: 2, matchNumber: 1, side: MatchSide.HOME } }, final], 'two matches advance to round 2 match 1 side 2'],
    ['a fed side that also names a team', [first, second, { ...final, homeSportEventParticipantId: ids.duke }], 'round 2 match 1 side 2 names a team, but round 1 match 1\'s winner fills it'],
    ['no final', [first, second, { ...final, advancesTo: { roundNumber: 1, matchNumber: 1, side: MatchSide.HOME } }], 'a bracket has one final, the one match of its FINAL slot\'s round, but this one has 0'],
    ['a winner placed nowhere outside the final\'s round', [first, { ...second, advancesTo: null }, final], 'round 1 match 2\'s winner advances nowhere, but it is not the final'],
  ])('reports %s', (_name, matches, problem) => {
    expect(findBracketProblems(onSides(matches), context)).toContain(problem);
  });

  it('reports a match whose sides say they play at home or away at a neutral site, or a home game without one home side and one away side', () => {
    const [semifinal, otherSemifinal, theFinal] = onSides([first, second, final]);
    const homeAtNeutralSite = { ...semifinal, sides: semifinal.sides.map((side) => ({ ...side, homeAway: side.sideNumber === 2 ? HomeAway.HOME : HomeAway.NONE })) };
    const twoHomeSides = { ...otherSemifinal, isNeutralSite: false, sides: otherSemifinal.sides.map((side) => ({ ...side, homeAway: HomeAway.HOME })) };

    expect(findBracketProblems([homeAtNeutralSite, twoHomeSides, theFinal], context)).toEqual([
      'round 1 match 1 is at a neutral site, so neither side is home or away',
      'round 1 match 2 needs one home side and one away side',
    ]);
  });

  it('takes no game outside the FINAL slot\'s round for the final, even the only one whose winner goes nowhere', () => {
    const matches = [{ ...first, advancesTo: null }, { ...final, advancesTo: { roundNumber: 2, matchNumber: 9, side: MatchSide.HOME } }];

    expect(findBracketProblems(onSides(matches), context)).toEqual(expect.arrayContaining([
      'a bracket has one final, the one match of its FINAL slot\'s round, but this one has 0',
      'round 1 match 1\'s winner advances nowhere, but it is not the final',
    ]));
  });
});

describe('SportEventBracketService.updateMatch', () => {
  it('moves a match\'s time and where its sides play after release, which keeps its sides', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    context.store.events[0].status = SportEventStatus.SCHEDULED;
    const tipOff = new Date('2027-03-18T19:10:00.000Z');

    await context.service.updateMatch(storedMatch(context, { roundNumber: 1, matchNumber: 1 }), {
      kickoff: { scheduled: { at: tipOff, precision: StartPrecision.DATE_TIME }, source: ADMIN_SOURCE },
      gameOneHomeAway: [{ sideNumber: 1, homeAway: HomeAway.HOME }, { sideNumber: 2, homeAway: HomeAway.AWAY }],
    });

    const match = storedMatch(context, { roundNumber: 1, matchNumber: 1 });
    expect([match.scheduledDate, match.games[0]?.sides.map((side) => side.homeAway)]).toEqual([tipOff, [HomeAway.HOME, HomeAway.AWAY]]);
    expect(match.sides.map((side) => side.sportEventParticipantId)).toEqual([context.vermont.id, context.duke.id]);
  });

  it('has the reminder sweep look again at the event\'s contests when a game\'s time moves, but not when the time stays (#1170)', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    context.store.events[0].status = SportEventStatus.SCHEDULED;
    const tipOff = new Date('2027-03-18T19:10:00.000Z');

    await context.service.updateMatch(storedMatch(context, { roundNumber: 1, matchNumber: 1 }), { gameOneHomeAway: [{ sideNumber: 1, homeAway: HomeAway.HOME }, { sideNumber: 2, homeAway: HomeAway.AWAY }] });
    await context.service.updateMatch(storedMatch(context, { roundNumber: 1, matchNumber: 1 }), { kickoff: { scheduled: { at: tipOff, precision: StartPrecision.DATE_TIME }, source: ADMIN_SOURCE } });
    await context.service.updateMatch(storedMatch(context, { roundNumber: 1, matchNumber: 1 }), { kickoff: { scheduled: { at: tipOff, precision: StartPrecision.DATE_TIME }, source: ADMIN_SOURCE } });

    expect(context.reminderRechecks.mock.calls).toEqual([[context.event.id, NOW]]);
  });

  // #720, #3673: a game's spread, entered through its own route on any event and read from the home side by pools scored against the spread.
  it('sets and clears a game\'s spread before release', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));

    expect(homeSpreadOf(await context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(-3.5)))).toBe(-3.5);
    expect(homeSpreadOf(await context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(null)))).toBe(null);
  });

  it('changes a game\'s spread after release while no entry has picked the game', async () => {
    const context = setup({ picks: picksOn() });
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    context.store.events[0].status = SportEventStatus.SCHEDULED;

    expect(homeSpreadOf(await context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(7)))).toBe(7);
  });

  it('refuses (409 MATCH_SPREAD_REQUIRED) clearing a game\'s spread after release, even with no picks, keeping the spread', async () => {
    const context = setup({ picks: picksOn() });
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    await context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(-3));
    context.store.events[0].status = SportEventStatus.SCHEDULED;

    await expect(context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(null)))
      .rejects.toMatchObject({ code: 'MATCH_SPREAD_REQUIRED' });
    expect(homeAwayOf(expectDefined(context.store.matchRows.find((row) => isAtPlace(row, { roundNumber: 1, matchNumber: 1 })))).homeSpread).toBe(-3);
  });

  it('refuses (409 MATCH_SPREAD_LOCKED) a spread change after release on a game with picks, keeping the spread, while a match edit still moves its time', async () => {
    const context = setup({ picks: picksOn('match-1') });
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    await context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(-3));
    context.store.events[0].status = SportEventStatus.SCHEDULED;

    await expect(context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(-4)))
      .rejects.toMatchObject({ code: 'MATCH_SPREAD_LOCKED' });
    const tipOff = new Date('2027-03-18T19:10:00.000Z');
    await context.service.updateMatch(storedMatch(context, { roundNumber: 1, matchNumber: 1 }), { kickoff: { scheduled: { at: tipOff, precision: StartPrecision.DATE_TIME }, source: ADMIN_SOURCE } });
    const moved = storedMatch(context, { roundNumber: 1, matchNumber: 1 });
    expect([homeAwayOf(moved).homeSpread, moved.scheduledDate]).toEqual([-3, tipOff]);
  });

  it('moves the event\'s results version for a changed spread, under the event\'s lock taken first, and moves nothing for the same spread sent again', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    const lock = jest.spyOn(UNCONTENDED_EVENT_ROWS.eventRows, 'lockForWrite');
    const versionOf = () => context.store.resultsVersions.get(context.event.id) ?? 0;
    const before = versionOf();

    await context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(-3));
    const changed = versionOf();
    await context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(-3));
    const locked = lock.mock.calls.map(([ids]) => ids);
    lock.mockRestore();

    expect([changed - before, versionOf()]).toEqual([1, changed]);
    expect(locked).toContainEqual([context.event.id]);
  });

  it('clears the event pages with a changed spread, which an against-the-spread offer needs, and queues no clear for the same spread sent again (#3896)', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    // The load's own clear left out: one waiting holds the key, so each write's clear is seen alone.
    const clears = () => context.store.backgroundJobs.filter((job) => job.type === BackgroundJobType.CLEAR_EVENT_PAGES).length;
    context.store.backgroundJobs.length = 0;
    const before = clears();

    await context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(-3));
    const changed = clears();
    await context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(-3));

    expect([changed - before, clears()]).toEqual([1, changed]);
  });

  it('refuses (404 BRACKET_MATCH_NOT_FOUND) a spread on a match number the bracket lacks', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));

    await expect(context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 9 }, -3))
      .rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
  });

  it('keeps a game\'s spread when the same spread is sent again on a picked, released game', async () => {
    const context = setup({ picks: picksOn('match-1') });
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    await context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(-3));
    context.store.events[0].status = SportEventStatus.SCHEDULED;

    expect(homeSpreadOf(await context.service.setSpread(context.event.id, { roundNumber: 1, matchNumber: 1 }, sideOneSpread(-3)))).toBe(-3);
  });

  it('writes the spread the feed states on a match the load holds, once: the same spread stated again writes nothing', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    const versionOf = () => context.store.resultsVersions.get(context.event.id) ?? 0;
    const before = versionOf();

    await context.service.carrySpread(storedMatch(context, { roundNumber: 1, matchNumber: 1 }), -3.5);
    const written = versionOf();
    await context.service.carrySpread(storedMatch(context, { roundNumber: 1, matchNumber: 1 }), -3.5);

    expect(matchSpread(storedMatch(context, { roundNumber: 1, matchNumber: 1 }))).toBe(-3.5);
    expect([written - before, versionOf()]).toEqual([1, written]);
  });
});

describe('SportEventBracketService.releaseBlockers', () => {
  it('has nothing to say about an event whose sport plays no bracket', async () => {
    const context = setup({ sport: Sport.GOLF });

    await expect(context.service.releaseBlockers(context.event)).resolves.toEqual([]);
  });

  it('blocks release until the bracket is loaded', async () => {
    const context = setup();

    await expect(context.service.releaseBlockers(context.event)).resolves.toEqual([{ kind: BracketBlockerKind.NOT_LOADED }]);
  });

  it('lets a whole bracket release: every side named or filled by an earlier winner, and every active team in it', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));

    await expect(context.service.releaseBlockers(context.event)).resolves.toEqual([]);
  });

  it('counts a bracket place no team fills and no earlier match feeds, and an active team left out of a seated bracket', async () => {
    const context = setup();
    // A seated bracket states every place before play, so every active team must hold one.
    context.store.emptySeatCounts.set(context.event.id, 0);
    const [first, second, final] = bracketOf(context);
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides([first, { ...second, awaySportEventParticipantId: null }, final])));

    await expect(context.service.releaseBlockers(context.event)).resolves.toEqual([
      { kind: BracketBlockerKind.EMPTY_PLACES, count: 1 },
      { kind: BracketBlockerKind.TEAMS_NOT_PLACED, count: 1 },
    ]);
  });

  it('lets a fed draw release with an active team on no match yet, as a team that enters a later round is in the field until the feed sends its games', async () => {
    const context = setup();
    // Only the first round's game is sent so far; two of the four teams enter the next round, whose games come later.
    const [first] = bracketOf(context);
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides([{ ...first, advancesTo: null }])));

    await expect(context.service.releaseBlockers(context.event)).resolves.toEqual([]);
  });

  it('lets a bracket release whose play-in game is fed by another game\'s loser, as the NBA\'s seventh-place loser plays the nine-ten winner', async () => {
    const context = setup();
    const [first, second, final] = bracketOf(context);
    const [sevenEight, nineTen, lastChance, championship] = onSides([
      first,
      { ...second, advancesTo: { roundNumber: 1, matchNumber: 3, side: MatchSide.AWAY } },
      { ...first, matchNumber: 3, homeSportEventParticipantId: null, awaySportEventParticipantId: null, advancesTo: { roundNumber: 2, matchNumber: 1, side: MatchSide.AWAY } },
      final,
    ]);
    const loserSide = sideNumberOfMatchSide(MatchSide.HOME);
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad([{ ...sevenEight, loserAdvancesTo: { roundNumber: 1, matchNumber: 3, sideNumber: loserSide } }, nineTen, lastChance, championship]));

    await expect(context.service.releaseBlockers(context.event)).resolves.toEqual([]);
  });

  it('counts a withdrawn team still in the bracket, and does not ask for a withdrawn team left out of it', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    expectDefined(context.store.field.find((entry) => entry.id === context.texas.id)).status = SportEventParticipantStatus.WITHDRAWN;

    await expect(context.service.releaseBlockers(context.event)).resolves.toEqual([{ kind: BracketBlockerKind.WITHDRAWN_TEAMS_PLACED, count: 1 }]);
  });
});

describe('SportEventBracketService.releaseBlockers (reseeded bracket)', () => {
  /**
   * One NFL-style conference whose bracket reseeds twice: seeds 1 and 2 on byes into the
   * Divisional round, 3 v 6 and 4 v 5 on Wild Card weekend, then a Conference Championship. No
   * Wild Card or Divisional game links anywhere: both later rounds are placed by seed.
   */
  async function conferenceSetup(divisional: (seed: (number: number) => string) => Array<[string | null, string | null]>, seedCount = 6, byeSeeds: readonly number[] = []) {
    const store = new InMemorySportEvents();
    const sportRow = store.addSport(Sport.FOOTBALL);
    const sportLeague = store.addSportLeague(sportRow.id, 'NFL');
    const event = store.addEvent({ sportLeagueId: sportLeague.id, sport: Sport.FOOTBALL, status: SportEventStatus.DRAFT });
    // Each round in a slot of its own (#2006), every slot pairing its winners by reseeding, as the NFL's
    // reference data marks them, so the Divisional round and conference championships are reseeded (#1926).
    const slots = store.addRoundSlots(event.id, [
      { slotKind: SlotKind.QUARTERFINAL, name: 'Wild Card', pairing: SlotPairing.RESEEDED },
      { slotKind: SlotKind.SEMIFINAL, name: 'Divisional', pairing: SlotPairing.RESEEDED },
      { slotKind: SlotKind.FINAL, name: 'Conference Championship', pairing: SlotPairing.RESEEDED },
    ]);
    await store.addRounds(event.id, [1, 2, 3].map((roundNumber) => ({
      roundNumber, scheduledDate: new Date(Date.UTC(2027, 0, 7 * roundNumber)),
    })), (roundNumber) => expectDefined(slots[roundNumber - 1], `round ${String(roundNumber)}'s slot`));
    const seeds = Array.from({ length: seedCount }, (_, index) => index + 1).map((seedNumber) => {
      const team = store.addParticipant(sportRow.id, `Seed ${seedNumber}`, { participantType: 'TEAM' });
      return store.addToField(event.id, team.id, { seedNumber });
    });
    const seed = (number: number): string => expectDefined(seeds[number - 1]).id;
    // The conference is the competition's seed group, which a gap names.
    store.eventSeedGroups.set(event.id, [{ id: 'AFC', code: 'AFC', name: 'AFC' }]);
    // A bye's seat is on the Divisional slot with no match of its own: it waits out that round's reseeding.
    const divisionalSlotId = expectDefined(slots[1]);
    const byes = byeSeeds.map((seedNumber): BracketSeat => ({
      seatId: `seat-${String(seedNumber)}`, slotId: divisionalSlotId, seedGroupId: 'AFC', seed: seedNumber, matchNumber: null, startingSideNumber: null, participantId: expectDefined(seeds[seedNumber - 1]).participantId, teamSetAt: null,
    }));
    const seats = {
      findSlotSeats: async (slotIds: readonly string[]) => byes.filter((seat) => slotIds.includes(seat.slotId)),
    };
    const service = calledVia(new SportEventBracketService({ years: OPEN_CHAMPIONSHIP_YEARS, derivations: recordingDerivations(), now: () => new Date(), seats, slotKinds: slotKindDefinitions, ...UNCONTENDED_EVENT_ROWS, ...NO_HELD_MATCHES, ...UTC_BRACKET_LOCK_RULE, domainEvents: testDomainEvents(),
      sportEvents: store.sportEventRepo(),
      rounds: store.roundRepo(),
      field: store.fieldRepo(),
      matches: store.matchRepo(),
      ...store.gameReaders(),
      contests: { recheckRemindersOnEvent: async () => undefined },
      ...NO_PICKS_ON_EVENT,
    }), viaAdmin());
    const game = (matchNumber: number, roundNumber: number, home: string | null, away: string | null): HomeAwayBracketInput => (({
      matchNumber, roundNumber, homeSportEventParticipantId: home, awaySportEventParticipantId: away,
      isNeutralSite: false, scheduledDate: null, advancesTo: null, seedGroupId: 'AFC',
    }));
    const [first, second] = divisional(seed);
    await loadBracketOver(service, store.eventGames(), event.id, feedLoad(onSides([
      game(1, 1, seed(3), seed(6)),
      game(2, 1, seed(4), seed(5)),
      game(3, 2, ...expectDefined(first)),
      game(4, 2, ...expectDefined(second)),
      game(5, 3, null, null),
    ])));
    return { store, service, event, seed };
  }

  it('lets a reseeded bracket release when each reseeded round has one open place per winner still to come, a round after a reseeded round included', async () => {
    const context = await conferenceSetup((seed) => [[seed(1), null], [seed(2), null]]);

    await expect(context.service.releaseBlockers(context.event)).resolves.toEqual([]);
  });

  it('lets a reseeded bracket release with no bye team on a match, when the seats of its slots say which teams enter the round on a bye (#2749)', async () => {
    const context = await conferenceSetup(() => [[null, null], [null, null]], 6, [1, 2]);

    await expect(context.service.releaseBlockers(context.event)).resolves.toEqual([]);
  });

  it('blocks release, naming the round and conference, when a reseeded round leaves a bye team\'s place empty and the field leaves the team out too', async () => {
    const context = await conferenceSetup((seed) => [[null, null], [seed(2), null]]);
    context.store.field = context.store.field.filter((entry) => entry.id !== context.seed(1));

    await expect(context.service.releaseBlockers(context.event)).resolves.toEqual([{
      kind: BracketBlockerKind.RESEED_OPEN_PLACES,
      round: { roundNumber: 2, slot: expect.objectContaining({ name: 'Divisional' }) },
      previousRound: { roundNumber: 1, slot: expect.objectContaining({ name: 'Wild Card' }) },
      seedGroupName: 'AFC',
      openPlaces: 3,
      winnersToCome: 2,
    }]);
  });

  it('blocks release, naming the round and conference, when a reseeded round names a team too many and leaves too few places for the winners to come', async () => {
    const context = await conferenceSetup((seed) => [[seed(1), seed(7)], [seed(2), null]], 7);

    await expect(context.service.releaseBlockers(context.event)).resolves.toEqual([{
      kind: BracketBlockerKind.RESEED_OPEN_PLACES,
      round: { roundNumber: 2, slot: expect.objectContaining({ name: 'Divisional' }) },
      previousRound: { roundNumber: 1, slot: expect.objectContaining({ name: 'Wild Card' }) },
      seedGroupName: 'AFC',
      openPlaces: 1,
      winnersToCome: 2,
    }]);
  });
});

describe('SportEventBracketService round matchups (reseeded bracket)', () => {
  /**
   * A released bracket whose league reseeds: two unlinked semifinals, so the final's sides wait to
   * be placed by seed. `reseeds: false` reads the event's slots as fixed after the load, as a
   * bracket whose rounds are linked is; `release: false` leaves the event a draft.
   */
  async function reseededSetup({ reseeds = true, release = true, bracket }: { reseeds?: boolean; release?: boolean; bracket?: (context: ReturnType<typeof setup>) => HomeAwayBracketInput[] } = {}) {
    const context = setup({ pairing: SlotPairing.RESEEDED });
    const unlinked = bracketOf(context).map((match) => ({ ...match, advancesTo: null }));
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracket ? bracket(context) : unlinked)));
    if (!reseeds) {
      for (const round of context.store.roundRows) round.slot = { ...round.slot, pairing: SlotPairing.FIXED };
    }
    if (release) context.event.status = SportEventStatus.SCHEDULED;
    return context;
  }

  /** Every match of the round won by its home side. */
  function finishRound(context: ReturnType<typeof setup>, roundNumber: number): void {
    for (const match of context.store.matchRows.filter((row) => row.roundNumber === roundNumber)) {
      Object.assign(match, withHomeAway(match, { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME }));
    }
  }

  it('proposes the best seed left hosting the worst once the round before is finished, and places it', async () => {
    const context = await reseededSetup();
    finishRound(context, 1);

    const proposal = await context.service.proposeRoundMatchups(context.event.id, 2);
    // The better seed hosts, on side 2 (#2184).
    expect(proposal).toEqual([{ matchNumber: 1, sides: [{ sideNumber: 1, sportEventParticipantId: context.houston.id }, { sideNumber: 2, sportEventParticipantId: context.duke.id }] }]);

    await context.service.setRoundMatchups(context.event.id, 2, proposal);
    expect(homeAwayOf(storedMatch(context, { roundNumber: 2, matchNumber: 1 }))).toMatchObject({
      homeSportEventParticipantId: context.duke.id,
      awaySportEventParticipantId: context.houston.id,
    });
  });

  it('refuses (422 BRACKET_NOT_RESEEDED) both proposing and setting a round when the league\'s bracket does not reseed', async () => {
    const context = await reseededSetup({ reseeds: false });
    finishRound(context, 1);

    await expect(context.service.proposeRoundMatchups(context.event.id, 2)).rejects.toMatchObject({ code: 'BRACKET_NOT_RESEEDED' });
    await expect(context.service.setRoundMatchups(context.event.id, 2, []))
      .rejects.toMatchObject({ code: 'BRACKET_NOT_RESEEDED' });
  });

  it('refuses (409 SPORT_EVENT_NOT_RELEASED) a draft event, whose pairings are set through the bracket itself', async () => {
    const context = await reseededSetup({ release: false });

    await expect(context.service.proposeRoundMatchups(context.event.id, 2)).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_RELEASED' });
    await expect(context.service.setRoundMatchups(context.event.id, 2, []))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_RELEASED' });
  });

  it('refuses (422 BRACKET_NOT_RESEEDED) the first round, which no round before feeds, though its own slot reseeds the round after it', async () => {
    const context = await reseededSetup();

    await expect(context.service.proposeRoundMatchups(context.event.id, 1)).rejects.toMatchObject({ code: 'BRACKET_NOT_RESEEDED' });
  });

  it('refuses (409 BRACKET_ROUND_NOT_FINISHED) while a match of the round before has no result', async () => {
    const context = await reseededSetup();

    await expect(context.service.proposeRoundMatchups(context.event.id, 2)).rejects.toMatchObject({ code: 'BRACKET_ROUND_NOT_FINISHED' });
  });

  it('proposes a round open for placing to the feed\'s placement, and answers none while the round before waits on a result or once a quarter score says the round has started', async () => {
    const waiting = await reseededSetup();
    const open = await reseededSetup();
    finishRound(open, 1);
    const started = await reseededSetup();
    finishRound(started, 1);
    const final = expectDefined(started.store.matchRows.find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 })));
    // A quarter score says the game has started though its status still reads SCHEDULED (#772).
    final.games = final.games.map((game) => ({ ...game, sideResults: game.sideResults.map((result) => ({ ...result, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }] })) }));

    await expect(waiting.service.proposeOpenRound(waiting.event.id, 2)).resolves.toBeNull();
    await expect(open.service.proposeOpenRound(open.event.id, 2)).resolves.toEqual(await open.service.proposeRoundMatchups(open.event.id, 2));
    await expect(started.service.proposeOpenRound(started.event.id, 2)).resolves.toBeNull();
  });

  it('refuses (422 BRACKET_INVALID) a proposal when more teams are left than the round has places', async () => {
    // Houston and Texas are byes into the final, so the semifinal's winner makes three teams for
    // its two places.
    const context = await reseededSetup({
      bracket: (ids) => [
        ({ matchNumber: 1, roundNumber: 1, homeSportEventParticipantId: ids.duke.id, awaySportEventParticipantId: ids.vermont.id, isNeutralSite: true, scheduledDate: null, advancesTo: null }),
        ({ matchNumber: 1, roundNumber: 2, homeSportEventParticipantId: ids.houston.id, awaySportEventParticipantId: ids.texas.id, isNeutralSite: true, scheduledDate: null, advancesTo: null }),
      ],
    });
    finishRound(context, 1);

    await expect(context.service.proposeRoundMatchups(context.event.id, 2)).rejects.toMatchObject({ code: 'BRACKET_INVALID' });
  });

  it('refuses (422 BRACKET_INVALID) setting a team that is not left in the round, and leaves the round unplaced', async () => {
    const context = await reseededSetup();
    finishRound(context, 1);

    await expect(context.service.setRoundMatchups(context.event.id, 2, [
      { matchNumber: 1, sides: [{ sideNumber: 1, sportEventParticipantId: context.vermont.id }, { sideNumber: 2, sportEventParticipantId: context.duke.id }] },
    ])).rejects.toMatchObject({ code: 'BRACKET_INVALID' });
    expect(homeAwayOf(expectDefined(context.store.matchRows.find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 }))))).toMatchObject({
      homeSportEventParticipantId: null,
      awaySportEventParticipantId: null,
    });
  });
});

describe('SportEventBracketService — leaderboard rebuild (#1466)', () => {
  /** What the store kept and the rebuilds woke for, from `from` on: one action's writes. */
  function since(context: ReturnType<typeof setup>, from: { jobs: number; woken: number }) {
    return { jobs: context.store.backgroundJobs.slice(from.jobs), woken: context.domainEvents.changedSportEventIds.slice(from.woken) };
  }
  const mark = (context: ReturnType<typeof setup>) => ({ jobs: context.store.backgroundJobs.length, woken: context.domainEvents.changedSportEventIds.length });
  /**
   * A write of the event's games also runs its slots' tiebreaker rule again (#2048) and dates its
   * slots from their Games (#2689); the results step then gives the event a new results version
   * with its board rebuild (#3113). The event pages are cleared too, as their offers count the games (#3896).
   */
  const gamesWritten = (sportEventId: string) => ({ jobs: [remindersRecheckJob(sportEventId, adminStart()), eventPagesClearJob(adminStart()), slotDatesRefreshJob(sportEventId, adminStart()), eventLocksRefreshJob(sportEventId, adminStart()), slotTiebreakersRefreshJob(sportEventId, adminStart()), eventLiveStandingsJob(sportEventId, adminStart())], woken: [sportEventId] });

  it('writes the event\'s rebuild and tiebreaker jobs with a loaded bracket and with a match edit, waking the runner after each', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));
    expect(since(context, { jobs: 0, woken: 0 })).toEqual(gamesWritten(context.event.id));

    const before = mark(context);
    await context.service.updateMatch(storedMatch(context, { roundNumber: 1, matchNumber: 1 }), { gameOneHomeAway: [{ sideNumber: 1, homeAway: HomeAway.HOME }, { sideNumber: 2, homeAway: HomeAway.AWAY }] });
    expect(since(context, before)).toEqual(gamesWritten(context.event.id));
  });

  it('writes the rebuild and tiebreaker jobs with a reseeded round\'s matchups', async () => {
    const context = setup({ pairing: SlotPairing.RESEEDED });
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context).map((match) => ({ ...match, advancesTo: null })))));
    context.event.status = SportEventStatus.SCHEDULED;
    for (const match of context.store.matchRows.filter((row) => row.roundNumber === 1)) {
      Object.assign(match, withHomeAway(match, { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME }));
    }
    const proposal = await context.service.proposeRoundMatchups(context.event.id, 2);
    const before = mark(context);

    await context.service.setRoundMatchups(context.event.id, 2, proposal);

    expect(since(context, before)).toEqual(gamesWritten(context.event.id));
  });

  it('hands out no rebuild for a bracket refused before anything is written', async () => {
    const context = setup();
    const [first, second, final] = bracketOf(context);

    await expect(loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides([first, { ...second, matchNumber: 1 }, final])))).rejects.toBeDefined();

    expect(context.store.backgroundJobs).toEqual([]);
    expect(context.domainEvents.handedOutSportEventIds).toEqual([]);
  });
});

describe('SportEventBracketService.addRoundMatches (#2241)', () => {
  const game = (matchNumber: number, home: string, away: string, advancesTo: HomeAwayBracketInput['advancesTo'] = null): BracketMatchInput =>
    bracketInput({ matchNumber, roundNumber: 1, homeSportEventParticipantId: home, awaySportEventParticipantId: away, isNeutralSite: true, scheduledDate: null, advancesTo });

  it('adds a later game to a round of games already written, numbered after it, keeping the stored game as it was', async () => {
    const context = setup({ status: SportEventStatus.SCHEDULED });
    await addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, feedLoad([game(1, context.duke.id, context.vermont.id)]));
    const [first] = context.store.matchRows;

    await addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, feedLoad([game(2, context.houston.id, context.texas.id)]));

    expect(context.store.matchRows.map((match) => [match.id, match.matchNumber, homeAwayOf(match).homeSportEventParticipantId])).toEqual([
      [first.id, 1, context.duke.id],
      [expect.any(String), 2, context.houston.id],
    ]);
  });

  it('refuses (422 BRACKET_INVALID) a game in a stored game\'s place, one naming a team that already plays the round, and one sending its winner on into a round of games, adding none', async () => {
    const context = setup({ status: SportEventStatus.SCHEDULED });
    await addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, feedLoad([game(1, context.duke.id, context.vermont.id)]));

    await expect(addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, feedLoad([game(1, context.houston.id, context.texas.id)])))
      .rejects.toMatchObject({ code: 'BRACKET_INVALID', message: expect.stringContaining('already holds a match') });
    await expect(addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, feedLoad([game(2, context.duke.id, context.texas.id)])))
      .rejects.toMatchObject({ code: 'BRACKET_INVALID', message: expect.stringContaining('names a team that already plays in round 1') });
    await expect(addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, feedLoad([game(2, context.houston.id, context.texas.id, { roundNumber: 2, matchNumber: 1, side: MatchSide.HOME })])))
      .rejects.toMatchObject({ code: 'BRACKET_INVALID', message: expect.stringContaining('round 1 is a round of games') });
    expect(context.store.matchRows).toHaveLength(1);
  });

  it('adds a second game for a team that already plays in a round of games, and still refuses one team on both sides of a game (#3265)', async () => {
    const context = setup({ status: SportEventStatus.SCHEDULED, firstSlotKind: SlotKind.WEEK });
    await addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, feedLoad([game(1, context.duke.id, context.vermont.id)]));

    await addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, feedLoad([game(2, context.duke.id, context.texas.id), game(3, context.vermont.id, context.duke.id)]));

    expect(context.store.matchRows.map((match) => [match.matchNumber, homeAwayOf(match).homeSportEventParticipantId, homeAwayOf(match).awaySportEventParticipantId])).toEqual([
      [1, context.duke.id, context.vermont.id], [2, context.duke.id, context.texas.id], [3, context.vermont.id, context.duke.id],
    ]);
    await expect(addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, feedLoad([game(4, context.duke.id, context.duke.id)])))
      .rejects.toMatchObject({ code: 'BRACKET_INVALID', message: expect.stringContaining('round 1 match 4 side 2 names the same field row as round 1 match 4 side 1') });
  });

  it('refuses (422 BRACKET_INVALID) a game in a round holding a bracket\'s linked matches', async () => {
    const context = setup();
    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, feedLoad(onSides(bracketOf(context))));

    await expect(addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, feedLoad([game(3, context.duke.id, context.texas.id)])))
      .rejects.toMatchObject({ code: 'BRACKET_INVALID', message: expect.stringContaining('round 1 already holds a bracket\'s matches') });
  });
});

describe('SportEventBracketService: Games a feed places past their scores window (#3278)', () => {
  const TEN_DAYS_AGO = new Date(NOW.getTime() - 10 * 24 * 60 * 60 * 1000);
  const game = (matchNumber: number, home: string, away: string, scheduledDate: Date | null, scheduledDatePrecision: StartPrecision = StartPrecision.DATE_TIME): BracketMatchInput =>
    ({ ...bracketInput({ matchNumber, roundNumber: 1, homeSportEventParticipantId: home, awaySportEventParticipantId: away, isNeutralSite: true, scheduledDate, advancesTo: null }), scheduledDatePrecision });
  const fed = (matches: readonly BracketMatchInput[]): FeedBracketLoad => ({ providerCode: ProviderCode.BALLDONTLIE, matches: matches.map((match, index) => ({ ...match, gameOneExternalId: `feed-${String(index + 1)}` })) });
  const placedLate = (context: ReturnType<typeof setup>) => context.domainEvents.committed.filter((event) => event.type === DomainEventType.GAMES_PLACED_PAST_SCORES_WINDOW);

  it('says the feed placed Games past their scores window, with its scores provider\'s sync start, when a feed\'s load writes a game whose kickoff is behind the window', async () => {
    const context = setup({ status: SportEventStatus.SCHEDULED, firstSlotKind: SlotKind.WEEK, syncProviderCode: ProviderCode.BALLDONTLIE });

    await addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, fed([game(1, context.duke.id, context.vermont.id, TEN_DAYS_AGO), game(2, context.houston.id, context.texas.id, NOW)]));

    expect(placedLate(context)).toEqual([{ type: DomainEventType.GAMES_PLACED_PAST_SCORES_WINDOW, sportEventId: context.event.id, scoresSyncStart: ProviderSyncStart.SCHEDULED }]);
  });

  it('says nothing for a feed\'s games still within the window: a timed kickoff under four hours ago, or a day-only kickoff on today, whose day has not ended', async () => {
    const context = setup({ status: SportEventStatus.SCHEDULED, firstSlotKind: SlotKind.WEEK, syncProviderCode: ProviderCode.BALLDONTLIE });

    await addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, fed([
      game(1, context.duke.id, context.vermont.id, new Date('2027-03-01T08:30:00.000Z')),
      game(2, context.houston.id, context.texas.id, new Date('2027-03-01T00:00:00.000Z'), StartPrecision.DATE),
    ]));

    expect(placedLate(context)).toEqual([]);
  });

  it('says so for a timed kickoff just over four hours ago, the window\'s edge', async () => {
    const context = setup({ status: SportEventStatus.SCHEDULED, firstSlotKind: SlotKind.WEEK, syncProviderCode: ProviderCode.BALLDONTLIE });

    await addRoundMatchesOver(context.service, context.store.eventGames(), context.event.id, fed([game(1, context.duke.id, context.vermont.id, new Date('2027-03-01T07:59:00.000Z'))]));

    expect(placedLate(context)).toHaveLength(1);
  });

  it('says nothing for a feed\'s load on an event no provider reads the scores of', async () => {
    const unsynced = setup({ status: SportEventStatus.SCHEDULED, firstSlotKind: SlotKind.WEEK });

    await addRoundMatchesOver(unsynced.service, unsynced.store.eventGames(), unsynced.event.id, fed([game(1, unsynced.duke.id, unsynced.vermont.id, TEN_DAYS_AGO)]));

    expect(placedLate(unsynced)).toEqual([]);
  });


  it('says nothing for a draft bracket a feed reloads after its start, which takes no scores until it is released', async () => {
    const context = setup({ syncProviderCode: ProviderCode.BALLDONTLIE });
    const bracket = onSides(bracketOf(context)).map((match) => ({ ...match, scheduledDate: TEN_DAYS_AGO }));

    await loadBracketOver(context.service, context.store.eventGames(), context.event.id, fed(bracket));

    expect(context.store.matchRows).toHaveLength(3);
    expect(placedLate(context)).toEqual([]);
  });
});
