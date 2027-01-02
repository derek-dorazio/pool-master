import { feedLoad, loadBracketOver } from '../../support/feed-bracket-load';
import { recordFinal } from '../../support/match-rows';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { testDomainEvents } from '../../support/domain-events';
import { ADMIN_SOURCE, FED_FACTS } from '../../support/fed-facts';
import { expect, jest } from '@jest/globals';
import { AdminOverrideFact, CodedError, JobStartedAs, MatchFormat, ProviderCode, StartPrecision, BackgroundJobSubjectKind, BackgroundJobType, ProviderSyncFindingKind, ProviderSyncFindingSeverity, SeasonSlotStatus, isAtPlace, matchCompletedAt, matchPlaceOf, type MatchPlace, MatchEnding, PeriodUnit, type SlotPeriods, MatchSideOutcome, SlotKind, MatchStatus, SeriesFormat, ParticipantStandingStatus, PeriodKind, Sport, SportEventStatus, type BackgroundJobRequest, type GamePeriodScore, type JobStart } from '@poolmaster/shared/domain';
import { SportEventBracketService } from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import { MatchResultService, type MatchResultServiceDeps, describeScoreProblem, gameStandings, sideFinalChangeOf, sidePeriodScoresChangeOf } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/match-result-service';
import { adminResultsRefusalOf, sideScoreRefusalOf } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/admin-result-refusals';
import { bracketInput, homeAwayOf, homeAwayResult, legacyMatch, MatchSide, placeTeam, type HomeAwayResultRequest } from '../../support/match-sides';
import { InMemorySportEvents, NO_BRACKET_SEATS, UNCONTENDED_EVENT_ROWS, NO_HELD_MATCHES, UTC_BRACKET_LOCK_RULE, NO_PICKS_ON_EVENT } from '../../support/in-memory-sport-events';
import { expectDefined } from '../../support/expect-defined';
import { eventLiveStandingsJob } from '../../support/live-standings-jobs';
import { eventContestsActivationJob, remindersRecheckJob } from '../../support/slot-tiebreaker-jobs';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { DomainEventType, type DomainEvents } from '../../../packages/core-api/src/modules/domain-events';
import { testEventResults, type TestEventResults } from '../../support/event-results';
import { adminStart, calledVia, inMemoryBackgroundJobs, SYSTEM_START, testCurrentJobStart, viaAdmin, viaJobHandler, type TestEntryPoints } from '../../support/in-memory-background-jobs';
import { bracketRoundSlots, reseedingBracketRoundSlots } from '../../support/round-slots';
import { NO_SETTLED_SLOTS } from '../../support/no-settled-slots';
import { recordingDerivations } from '../../support/event-derivations';
import { SettledSlotCorrections } from '../../../packages/core-api/src/modules/scoring-families/settled-slot-corrections';
import type { MatchResultApply } from '@poolmaster/shared/db';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { ofKind, slotKindDefinitions } from '../../support/slot-kind-definitions';

// The admin's match results against an in-memory store (#699): what a result saves (the winner,
// the next match's side, every team's standing), what it refuses, and the correction lock. The
// Prisma adapter's transaction is covered in sport-event-matches.integration.

const AS_OF = new Date('2027-03-19T04:00:00.000Z');

/**
 * The result service named by home and away, as these tests and the API still are (#2046 part b
 * moves the API to sides): home is side 2. It answers each match as the API reads it.
 */
/**
 * How the app calls the result service (#3414): the feed's game score writer records a result in
 * its sync job; a root admin cancels and enters a side's line through the admin routes.
 */
const RESULT_ENTRIES: TestEntryPoints<MatchResultService> = {
  recordResults: viaJobHandler,
  enterGameStatus: viaAdmin(),
  writeGameStatus: viaAdmin(),
  writeFedGameStatuses: viaJobHandler,
  callOffRound: viaAdmin(),
  saveSideLine: viaAdmin(),
  saveSideFinal: viaAdmin(),
  saveSidePeriodScores: viaAdmin(),
};
/** What the jobs of a fed result record, and those of a root admin's entry. */
const FED = SYSTEM_START;
const ADMIN = adminStart();

/** A bracket loads in the provider game slate's sync job. */
const BRACKET_ENTRIES: TestEntryPoints<SportEventBracketService> = { loadBracket: viaJobHandler };

/**
 * A test's result service: the event's lock never contended, and the feed's results raised by the
 * real results step (#3113) over the test's own domain events, so what they record is what follows.
 */
type ResultServiceDeps = Omit<MatchResultServiceDeps, 'domainEvents' | 'eventRows' | 'derivations' | 'slotKinds'> & {
  domainEvents: MatchResultServiceDeps['domainEvents'] & Pick<DomainEvents, 'collectResults'>;
  /** The results step a test reads; one over the test's domain events when it reads none. */
  eventResults?: TestEventResults;
  /** The admin writes' derivations; recording ones over the same results step when a test reads none. */
  derivations?: MatchResultServiceDeps['derivations'];
};
const resultService = ({ eventResults, derivations, ...deps }: ResultServiceDeps) => {
  const results = eventResults ?? testEventResults(deps.domainEvents);
  return calledVia(new MatchResultService({ ...UNCONTENDED_EVENT_ROWS, derivations: derivations ?? recordingDerivations(undefined, { results }), slotKinds: slotKindDefinitions, ...deps }), RESULT_ENTRIES);
};
type BracketServiceDeps = ConstructorParameters<typeof SportEventBracketService>[0];
const bracketService = (deps: Omit<BracketServiceDeps, 'derivations' | 'slotKinds'> & Partial<Pick<BracketServiceDeps, 'derivations'>>) => calledVia(new SportEventBracketService({ derivations: recordingDerivations(), slotKinds: slotKindDefinitions, ...deps }), BRACKET_ENTRIES);

/** A Game score write no test of a match's result makes: a side's final in a decided single game goes through its result. */
const NO_GAME_SCORE_WRITES: MatchResultServiceDeps['games'] = {
  applySync: () => Promise.reject(new Error('This test writes no Game score apart from a result.')),
  // Asked only for an event a provider fields; these tests' events have none.
  findBySportEvent: () => Promise.reject(new Error('This test\'s event has no field provider to link a Game at.')),
};

class HomeAwayResults {
  private readonly service: MatchResultService;
  private readonly matches: MatchResultServiceDeps['matches'];

  constructor(deps: Omit<ResultServiceDeps, 'settledSlots' | 'games'> & Partial<Pick<ResultServiceDeps, 'settledSlots' | 'games'>>) {
    this.service = resultService({ ...NO_SETTLED_SLOTS, games: NO_GAME_SCORE_WRITES, ...deps });
    this.matches = deps.matches;
  }

  async recordResult(sportEventId: string, place: MatchPlace, result: HomeAwayResultRequest) {
    return (await recordFinal(this.service, sportEventId, place, homeAwayResult(result), FED_FACTS)).map(homeAwayOf);
  }

  /** What the feed's result reports writing, for the score publisher's derivation (#3913). */
  async resultWrote(sportEventId: string, place: MatchPlace, result: HomeAwayResultRequest) {
    return (await this.service.recordResults(sportEventId, [{ place, resultOn: () => ({ input: homeAwayResult(result), facts: FED_FACTS }) }])).wrote;
  }

  /** A root admin's status of the match's Game 1 (#3284): cancelled unless another is named. */
  async enterGameStatus(sportEventId: string, place: MatchPlace, status: MatchStatus = MatchStatus.CANCELLED) {
    const gameId = await this.gameOneOf(sportEventId, place);
    await this.service.enterGameStatus(sportEventId, gameId, status);
    return this.gamesOf(sportEventId);
  }

  /** The status a removal of the root admin's status writes back, past the entry's own gates. */
  async writeGameStatus(sportEventId: string, place: MatchPlace, status: MatchStatus) {
    await this.service.writeGameStatus(sportEventId, await this.gameOneOf(sportEventId, place), status);
    return this.gamesOf(sportEventId);
  }

  /** The feed's status of the match's Game 1 as the score sync writes it (#3748). */
  async writeFedGameStatus(sportEventId: string, place: MatchPlace, status: MatchStatus) {
    const outcome = expectDefined((await this.service.writeFedGameStatuses(sportEventId, [{ gameId: await this.gameOneOf(sportEventId, place), status }], FED_FACTS)).at(0));
    if ('refused' in outcome) throw outcome.refused;
    const { after, ...moved } = outcome.written;
    return { after: after.map(homeAwayOf), ...moved };
  }

  /** The feed's statuses of several matches' Games 1 in one batch, each answered written or refused. */
  async writeFedGameStatuses(sportEventId: string, moves: readonly { place: MatchPlace; status: MatchStatus }[]) {
    const asked = await Promise.all(moves.map(async ({ place, status }) => ({ gameId: await this.gameOneOf(sportEventId, place), status })));
    return (await this.service.writeFedGameStatuses(sportEventId, asked, FED_FACTS)).map((outcome) => ('refused' in outcome ? outcome.refused.code : outcome.written.wrote.length > 0));
  }

  /** A round as a root admin's call-off reads it (#3700), and the call-off itself. */
  async roundToCallOff(sportEventId: string, roundNumber: number) {
    return this.service.roundToCallOff(sportEventId, roundNumber);
  }

  async callOffRound(sportEventId: string, roundNumber: number) {
    return this.service.callOffRound(sportEventId, roundNumber);
  }

  /** The event's games as a write left them. */
  private async gamesOf(sportEventId: string) {
    return (await this.matches.findResultsBySportEvent(sportEventId)).map(homeAwayOf);
  }

  private async gameOneOf(sportEventId: string, place: MatchPlace): Promise<string> {
    const match = expectDefined((await this.matches.findResultsBySportEvent(sportEventId)).find((each) => isAtPlace(each, place)));
    return expectDefined(match.games.find((game) => game.gameNumber === 1)).id;
  }

  /** One side's line in the match's Game 1 (#3284): `periods` its own points in each period of regulation, in order. */
  async saveSideLine(sportEventId: string, place: MatchPlace, side: MatchSide, line: { periods?: readonly number[]; final?: { score: number; shootoutScore?: number | null } }) {
    const match = expectDefined((await this.matches.findResultsBySportEvent(sportEventId)).find((each) => isAtPlace(each, place)));
    const gameId = expectDefined(match.games.find((game) => game.gameNumber === 1)).id;
    await this.service.saveSideLine(sportEventId, gameId, side === MatchSide.HOME ? 2 : 1, {
      ...(line.periods !== undefined && { periodScores: line.periods.map((score, index) => ({ kind: PeriodKind.REGULAR, periodNumber: index + 1, score })) }),
      ...(line.final !== undefined && { final: { score: line.final.score, shootoutScore: line.final.shootoutScore ?? null } }),
    }, ADMIN_SOURCE);
    return this.gamesOf(sportEventId);
  }
}

/** The job a decided game's write carries to settle its squares contests, as the handler map builds it. */
/** The job settling the squares contests on a match's Game 1, the Game a single game's result decides (#2019). */
function settleGameJob(sportEventId: string, sportEventRoundMatchId: string, start: JobStart): BackgroundJobRequest {
  const sportEventRoundMatchGameId = `${sportEventRoundMatchId}-g1`;
  return {
    type: BackgroundJobType.SETTLE_GAME_CONTESTS,
    payload: { sportEventId, sportEventRoundMatchGameId, completedAt: AS_OF.toISOString() },
    sportEventId,
    runAt: undefined,
    dedupeKey: `SETTLE_GAME_CONTESTS:${sportEventRoundMatchGameId}`,
    start,
    startedAs: JobStartedAs.FOLLOW_UP,
    subject: { kind: BackgroundJobSubjectKind.GAME, id: sportEventRoundMatchGameId },
  };
}

/** The app's handler map over a watched queue: what a write described, and the wake once it committed. */
function gameSettlement() {
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart });
  const queued = jest.spyOn(queue, 'queued');
  const domainEvents = new RecordingDomainEvents({ queue });
  // The results step over the same events (#3113): a result's rebuild is written with its new results version.
  const eventResults = testEventResults(domainEvents);
  const decided = (sportEventId: string, sportEventRoundMatchId: string) => domainEvents.collected.filter((event) => event.type === DomainEventType.GAME_DECIDED
    && event.sportEventId === sportEventId && event.sportEventRoundMatchId === sportEventRoundMatchId && event.decidedAt.getTime() === AS_OF.getTime());
  return { domainEvents, eventResults, queued, decided };
}

/** Game 1's period write for the week's first game: each quarter's own points, home and away. */
/** One side's periods of play in the first game's Game 1, as a side's line writes them: its own points in each period, in order. */
function sidePeriods(sideNumber: number, points: readonly number[]) {
  return { sportEventRoundMatchId: 'game-1', gameId: 'game-1-g1', sides: [{ sideNumber, periodScores: points.map((score, index) => ({ kind: PeriodKind.REGULAR, periodNumber: index + 1, score })) }] };
}


const FOUR_QUARTERS: SlotPeriods = { unit: PeriodUnit.QUARTER, count: 4 };

async function setup({ sport = Sport.BASKETBALL, status = SportEventStatus.IN_PROGRESS, periods = FOUR_QUARTERS }: { sport?: Sport; status?: SportEventStatus; periods?: SlotPeriods | null } = {}) {
  const store = new InMemorySportEvents();
  const sportRow = store.addSport(sport);
  const event = store.addEvent({ sport, status: SportEventStatus.DRAFT });
  await store.addRounds(event.id, [
    { roundNumber: 1, scheduledDate: new Date('2027-03-18T16:00:00.000Z') },
    { roundNumber: 2, scheduledDate: new Date('2027-03-20T16:00:00.000Z') },
  ]);
  // A game's periods are its slot's (#2047).
  for (const round of store.roundRows) round.slot = { ...round.slot, periods };
  const [duke, vermont, houston, texas] = ['Duke', 'Vermont', 'Houston', 'Texas'].map((name, index) => {
    const team = store.addParticipant(sportRow.id, name, { participantType: 'TEAM' });
    return store.addToField(event.id, team.id, { seedNumber: index + 1 });
  });
  let sequence = 0;
  const brackets = bracketService({ years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), ...NO_BRACKET_SEATS, ...UNCONTENDED_EVENT_ROWS, ...NO_HELD_MATCHES, ...UTC_BRACKET_LOCK_RULE, domainEvents: testDomainEvents(),
    sportEvents: store.sportEventRepo(),
    rounds: store.roundRepo(),
    field: store.fieldRepo(),
    matches: store.matchRepo(),
    ...store.gameReaders(),
    contests: { recheckRemindersOnEvent: async () => undefined },
    ...NO_PICKS_ON_EVENT,
    newId: () => {
      sequence += 1;
      return `match-${sequence}`;
    },
  });
  if (sport === Sport.BASKETBALL || sport === Sport.FOOTBALL || sport === Sport.SOCCER) {
    await loadBracketOver(brackets, store.eventGames(), event.id, feedLoad([
      bracketInput({ matchNumber: 1, roundNumber: 1, homeSportEventParticipantId: duke.id, awaySportEventParticipantId: vermont.id, isNeutralSite: true, scheduledDate: null, advancesTo: { roundNumber: 2, matchNumber: 1, side: MatchSide.HOME } }),
      bracketInput({ matchNumber: 2, roundNumber: 1, homeSportEventParticipantId: houston.id, awaySportEventParticipantId: texas.id, isNeutralSite: true, scheduledDate: null, advancesTo: { roundNumber: 2, matchNumber: 1, side: MatchSide.AWAY } }),
      // Each round numbers its matches from 1 (#2161): the final is round 2's match 1.
      bracketInput({ matchNumber: 1, roundNumber: 2, homeSportEventParticipantId: null, awaySportEventParticipantId: null, isNeutralSite: true, scheduledDate: null, advancesTo: null }),
    ]));
  }
  event.status = status;
  // The bracket's loading carried a live standings job of its own; each test asserts only the jobs its writes carry.
  store.backgroundJobs.length = 0;
  const service = new HomeAwayResults({ domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), now: () => AS_OF });
  const standingOf = (rowId: string) => store.standingRows.find((row) => row.sportEventParticipantId === rowId);
  return { store, service, event, duke, vermont, houston, texas, standingOf };
}

/** A released week of two games that form no bracket, as an NFL regular-season week is. */
async function week() {
  const store = new InMemorySportEvents();
  const sportRow = store.addSport(Sport.FOOTBALL);
  const event = store.addEvent({ sport: Sport.FOOTBALL, status: SportEventStatus.DRAFT });
  await store.addRounds(event.id, [{ roundNumber: 1, scheduledDate: new Date('2027-09-12T17:00:00.000Z') }]);
  // A regular-season week's games can end level (#792), and are played in four quarters: its slot says so (#2046, #2047).
  for (const round of store.roundRows) round.slot = { ...round.slot, canEndTied: true, periods: FOUR_QUARTERS };
  const [bills, jets, chiefs, raiders] = ['Bills', 'Jets', 'Chiefs', 'Raiders'].map((name) =>
    store.addToField(event.id, store.addParticipant(sportRow.id, name, { participantType: 'TEAM' }).id));
  let sequence = 0;
  const brackets = bracketService({ years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), ...NO_BRACKET_SEATS, ...UNCONTENDED_EVENT_ROWS, ...NO_HELD_MATCHES, ...UTC_BRACKET_LOCK_RULE, domainEvents: testDomainEvents(),
    sportEvents: store.sportEventRepo(),
    rounds: store.roundRepo(),
    field: store.fieldRepo(),
    matches: store.matchRepo(),
    ...store.gameReaders(),
    contests: { recheckRemindersOnEvent: async () => undefined },
    ...NO_PICKS_ON_EVENT,
    newId: () => {
      sequence += 1;
      return `game-${sequence}`;
    },
  });
  await loadBracketOver(brackets, store.eventGames(), event.id, feedLoad([
    bracketInput({ matchNumber: 1, roundNumber: 1, homeSportEventParticipantId: bills.id, awaySportEventParticipantId: jets.id, isNeutralSite: false, scheduledDate: null, advancesTo: null }),
    bracketInput({ matchNumber: 2, roundNumber: 1, homeSportEventParticipantId: chiefs.id, awaySportEventParticipantId: raiders.id, isNeutralSite: false, scheduledDate: null, advancesTo: null }),
  ]));
  event.status = SportEventStatus.SCHEDULED;
  // The games' loading carried a live standings job of its own; each test asserts only the jobs its writes carry.
  store.backgroundJobs.length = 0;
  const service = new HomeAwayResults({ domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), now: () => AS_OF });
  const standingOf = (rowId: string) => store.standingRows.find((row) => row.sportEventParticipantId === rowId);
  return { store, service, event, bills, jets, chiefs, raiders, standingOf };
}

const homeWins = { winnerSide: MatchSide.HOME, homeScore: 80, awayScore: 70 };
const awayWins = { winnerSide: MatchSide.AWAY, homeScore: 70, awayScore: 80 };

describe('MatchResultService past its correction window: the feed\'s result refused (#3278), a root admin\'s entry taken (#3798)', () => {
  it('refuses (409 SPORT_EVENT_TAKES_NO_SCORES) the feed\'s result on an event that takes no scores now: a cancelled one, or one completed past its window', async () => {
    const cancelled = await setup({ status: SportEventStatus.CANCELLED });
    const completed = await setup({ status: SportEventStatus.COMPLETED });

    await expect(cancelled.service.recordResult(cancelled.event.id, { roundNumber: 1, matchNumber: 1 }, homeWins)).rejects.toMatchObject({ code: 'SPORT_EVENT_TAKES_NO_SCORES' });
    await expect(completed.service.recordResult(completed.event.id, { roundNumber: 1, matchNumber: 1 }, homeWins)).rejects.toMatchObject({ code: 'SPORT_EVENT_TAKES_NO_SCORES' });
  });

  it('refuses (409 SPORT_EVENT_TAKES_NO_SCORES) a root admin\'s side line on a cancelled event (#3798)', async () => {
    const { service, event } = await setup({ sport: Sport.FOOTBALL, status: SportEventStatus.CANCELLED });

    await expect(service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7] })).rejects.toMatchObject({ code: 'SPORT_EVENT_TAKES_NO_SCORES' });
  });

  it('takes a root admin\'s side line on an event completed past its correction window, which bounds only the feed (#3798)', async () => {
    const { service, event } = await setup({ sport: Sport.FOOTBALL, status: SportEventStatus.COMPLETED });

    await expect(service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7] })).resolves.toBeDefined();
  });

  it('writes the feed\'s correction on an event completed within its correction window', async () => {
    const { service, event } = await setup({ status: SportEventStatus.COMPLETED });
    Object.assign(event, { endDate: AS_OF, endDatePrecision: StartPrecision.DATE_TIME, endsBy: AS_OF, syncCorrectionHours: 48 });

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME });
  });
});

describe('a side\'s score on a decided game: the code the results read answers is the one the write refuses with (#3284)', () => {
  const place = { roundNumber: 1, matchNumber: 1 };
  const walkover = { winnerSide: MatchSide.HOME, homeScore: null, awayScore: null, ending: MatchEnding.WALKOVER };
  const unscoredRetirement = { winnerSide: MatchSide.HOME, homeScore: null, awayScore: null, ending: MatchEnding.RETIREMENT };
  const { SCHEDULED, DRAFT } = SportEventStatus;

  it.each([
    ['a walkover takes no final and no periods', walkover, SCHEDULED, 'MATCH_RESULT_INVALID', 'MATCH_PERIOD_INVALID'],
    ['one whose other side has no score takes no final alone, and its periods', unscoredRetirement, SCHEDULED, 'MATCH_RESULT_INVALID', null],
    ['one in a draft week takes no final, and its periods', homeWins, DRAFT, 'SPORT_EVENT_NOT_RELEASED', null],
    ['one in a released event with both scores takes both', homeWins, SCHEDULED, null, null],
  ])('%s', async (_title, result, status, finalRefusal, periodsRefusal) => {
    const { service, event, store } = await week();
    event.slotDefinitions = event.slotDefinitions.map((definition) => ({ ...definition, ...ofKind(SlotKind.WEEK) }));
    await service.recordResult(event.id, place, result);
    event.status = status;
    const match = expectDefined((await store.matchRepo().findResultsBySportEvent(event.id)).find((each) => isAtPlace(each, place)));
    const read = (fact: typeof AdminOverrideFact.GAME_SIDE_SCORE | typeof AdminOverrideFact.GAME_PERIOD_SCORES) => adminResultsRefusalOf(event) ?? sideScoreRefusalOf(event, match, expectDefined(match.games[0]), 2, fact);
    const write = async (line: Parameters<typeof service.saveSideLine>[3]): Promise<string | null> => {
      try {
        await service.saveSideLine(event.id, place, MatchSide.HOME, line);
        return null;
      } catch (error) {
        if (error instanceof CodedError) return String(error.code);
        throw error;
      }
    };

    expect([read(AdminOverrideFact.GAME_SIDE_SCORE), read(AdminOverrideFact.GAME_PERIOD_SCORES)]).toEqual([finalRefusal, periodsRefusal]);
    expect([await write({ final: { score: 90 } }), await write({ periods: [7] })]).toEqual([finalRefusal, periodsRefusal]);
  });
});

describe('MatchResultService.recordResult', () => {
  it('completes the match with its winner and scores and puts the winner on its side of the next match', async () => {
    const { service, event, vermont } = await setup();

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, awayWins);

    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 70, awayScore: 80 });
    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 }))).toMatchObject({ homeSportEventParticipantId: vermont.id, awaySportEventParticipantId: null });
  });

  it('reports a later side filled for a result that sends its winner on, none for the same result again, and none for a final that sends nobody on (#3913)', async () => {
    const { service, event } = await setup();
    const semifinal = { roundNumber: 1, matchNumber: 1 };

    const first = await service.resultWrote(event.id, semifinal, awayWins);
    const again = await service.resultWrote(event.id, semifinal, awayWins);
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 2 }, awayWins);
    const final = await service.resultWrote(event.id, { roundNumber: 2, matchNumber: 1 }, awayWins);

    expect([first, again, final]).toEqual([
      [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED, EventWrite.SIDES_CHANGED],
      [],
      [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED],
    ]);
  });

  it('sets the winner\'s side of the next match at the later of its match\'s two sides\' times, never the time of the result, so a past season loaded today keeps its bracket\'s time', async () => {
    const { store, service, event } = await setup();
    const first = store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }));
    if (first === undefined) throw new Error('Expected the first semifinal');
    const [earlier, later] = [new Date('2025-12-07T17:00:00Z'), new Date('2025-12-08T17:00:00Z')];
    first.sides = first.sides.map((side) => ({ ...side, teamSetAt: side.sideNumber === 1 ? earlier : later }));

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, awayWins);

    const final = bracket.find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 }));
    expect(final?.sides.map((side) => side.teamSetAt)).toEqual([null, later]);
    expect(store.matchRows.find((match) => match.id === final?.id)?.sides.map((side) => side.teamSetAt)).toEqual([null, later]);
  });

  it('raises RESULT_CHANGED_AFTER_SETTLEMENT for the match\'s slot when a score is corrected on a final match whose slot has completed, and stores the correction', async () => {
    const { store, event } = await setup();
    const first = expectDefined(store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 })), 'match 1');
    let slotStatus: SeasonSlotStatus = SeasonSlotStatus.IN_PROGRESS;
    const raised: unknown[] = [];
    const service = new HomeAwayResults({
      domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), now: () => AS_OF,
      settledSlots: new SettledSlotCorrections({
        contests: { findSquaresOnGames: () => Promise.resolve([]) },
        slots: { findSlots: () => Promise.resolve([{ sportEventId: event.id, seasonSlotId: first.slot.seasonSlotId, sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: event.sportLeagueId, status: slotStatus, isTestData: false, feedFinal: false, matchStatuses: [MatchStatus.COMPLETED] }]) },
        findings: { raise: (raises) => { raised.push(...raises); return Promise.resolve(); } },
      }),
    });
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, awayWins);
    expect(raised).toEqual([]);
    slotStatus = SeasonSlotStatus.COMPLETED;

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { ...awayWins, awayScore: 81 });

    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ winnerSide: MatchSide.AWAY, awayScore: 81 });
    expect(raised).toEqual([{
      kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: event.sportLeagueId,
      sportEventId: event.id,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      seasonSlotId: first.slot.seasonSlotId,
    }]);
  });

  it('raises nothing when a final match\'s result is saved again unchanged, or corrected while its slot is still being played', async () => {
    const { store, event } = await setup();
    const first = expectDefined(store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 })), 'match 1');
    let slotStatus: SeasonSlotStatus = SeasonSlotStatus.IN_PROGRESS;
    const raised: unknown[] = [];
    const service = new HomeAwayResults({
      domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), now: () => AS_OF,
      settledSlots: new SettledSlotCorrections({
        contests: { findSquaresOnGames: () => Promise.resolve([]) },
        slots: { findSlots: () => Promise.resolve([{ sportEventId: event.id, seasonSlotId: first.slot.seasonSlotId, sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: event.sportLeagueId, status: slotStatus, isTestData: false, feedFinal: false, matchStatuses: [MatchStatus.COMPLETED] }]) },
        findings: { raise: (raises) => { raised.push(...raises); return Promise.resolve(); } },
      }),
    });
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, awayWins);
    slotStatus = SeasonSlotStatus.COMPLETED;

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, awayWins);
    slotStatus = SeasonSlotStatus.IN_PROGRESS;
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { ...awayWins, awayScore: 81 });

    expect(raised).toEqual([]);
  });

  it('records when the result came in, and moves it with a correction (#1889)', async () => {
    const { store, event } = await setup();
    const completedAtOf = async () => matchCompletedAt(expectDefined((await store.matchRepo().findResultsBySportEvent(event.id)).find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 })), 'match 1'));
    const corrected = new Date(AS_OF.getTime() + 60_000);
    let now = AS_OF;
    const service = new HomeAwayResults({ domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), now: () => now });

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, awayWins);
    const recorded = await completedAtOf();
    now = corrected;
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { ...awayWins, awayScore: 81 });

    expect([recorded, await completedAtOf()]).toEqual([AS_OF, corrected]);
  });

  it('gives a cancelled game no completion time (#1889)', async () => {
    const { service, event } = await week();

    const cancelled = await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 });

    expect(cancelled.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ status: MatchStatus.CANCELLED, completedAt: null });
  });

  it('derives the event once in the same unit of work after an admin corrects a final or cancels a game, and not after the feed\'s result, which the score publisher derives once per batch (#3111)', async () => {
    const { store, event } = await week();
    const derivations = recordingDerivations();
    const service = new HomeAwayResults({ domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), now: () => AS_OF, derivations });

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);
    expect(derivations.derived).toEqual([]);

    await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.AWAY, { final: { score: 90 } });
    await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 2 });
    expect(derivations.derived).toEqual([event.id, event.id]);
  });

  it('derives nothing for a side\'s line it refuses (#3111)', async () => {
    const { store, event } = await week();
    const derivations = recordingDerivations();
    const service = new HomeAwayResults({ domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), now: () => AS_OF, derivations });

    await expect(service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { final: { score: 3 } })).rejects.toMatchObject({ code: 'GAME_NOT_UNDER_WAY' });
    expect(derivations.derived).toEqual([]);
  });

  it('answers with the bracket as it wrote it, reading the bracket once and not again after the write (#1355)', async () => {
    const { store, event, vermont } = await setup();
    const matches = store.matchRepo();
    const findBySportEvent = jest.spyOn(matches, 'findResultsBySportEvent');
    const service = new HomeAwayResults({ domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches, now: () => AS_OF });

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, awayWins);

    expect(findBySportEvent).toHaveBeenCalledTimes(1);
    expect(bracket).toEqual((await store.matchRepo().findResultsBySportEvent(event.id)).map(homeAwayOf));
    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 }))?.homeSportEventParticipantId).toBe(vermont.id);
  });

  it('takes no contest live with a result, inside the write or by a job: contests go live at their locks, for a scheduled event as for one under way (#3078)', async () => {
    for (const status of [SportEventStatus.IN_PROGRESS, SportEventStatus.SCHEDULED]) {
      const { store, event } = await setup({ status });
      const matches = store.matchRepo();
      const applyResult = jest.spyOn(matches, 'applyResults');
      const service = new HomeAwayResults({ sportEvents: store.sportEventRepo(), matches, domainEvents: testDomainEvents(), now: () => AS_OF });

      await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

      expect(applyResult).toHaveBeenCalledWith(expect.objectContaining({ jobs: expect.not.arrayContaining([eventContestsActivationJob(event.id, FED)]) }));
    }
  });

  it('writes the job settling the squares contests on the game with its result, whatever the event\'s status, and wakes the runner only once it is written', async () => {
    const { store, event } = await setup({ status: SportEventStatus.SCHEDULED });
    const settlement = gameSettlement();
    const matches = store.matchRepo();
    const applyResult = jest.spyOn(matches, 'applyResults');
    const service = new HomeAwayResults({
      sportEvents: store.sportEventRepo(),
      matches,
      domainEvents: settlement.domainEvents,
      eventResults: settlement.eventResults,
      now: () => AS_OF,
    });

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    expect(applyResult).toHaveBeenCalledWith(expect.objectContaining({ jobs: [settleGameJob(event.id, 'match-1', FED)] }));
    // The match decided is the feed's batch's to raise, with the event's new results version (#3113).
    expect(settlement.decided(event.id, 'match-1')).toHaveLength(0);
    expect(settlement.eventResults.jobs).toEqual([]);
    expect(settlement.queued).toHaveBeenCalledTimes(1);
    expect(applyResult.mock.invocationCallOrder[0]).toBeLessThan(expectDefined(settlement.queued.mock.invocationCallOrder[0]));
  });

  it('wakes no runner when the result cannot be written', async () => {
    const { store, event } = await setup();
    const settlement = gameSettlement();
    const matches = store.matchRepo();
    jest.spyOn(matches, 'applyResults').mockRejectedValue(new Error('connection lost'));
    const service = new HomeAwayResults({
      sportEvents: store.sportEventRepo(),
      matches,
      domainEvents: settlement.domainEvents,
      eventResults: settlement.eventResults,
      now: () => AS_OF,
    });

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins)).rejects.toThrow('connection lost');

    expect(settlement.queued).not.toHaveBeenCalled();
  });

  it('accepts a result with no scores', async () => {
    const { service, event } = await setup();

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: null, awayScore: null });

    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ status: MatchStatus.COMPLETED, homeScore: null, awayScore: null });
  });

  it('rewrites the standings: the winner ahead, the teams still to play tied behind it, the loser eliminated last, each at the latest round it has a match in', async () => {
    const context = await setup();

    await context.service.recordResult(context.event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    expect(context.standingOf(context.duke.id)).toMatchObject({ position: 1, displayPosition: '1', status: ParticipantStandingStatus.ACTIVE, asOf: AS_OF });
    expect(context.standingOf(context.houston.id)).toMatchObject({ position: 2, displayPosition: 'T2', status: ParticipantStandingStatus.ACTIVE });
    expect(context.standingOf(context.vermont.id)).toMatchObject({ position: 4, displayPosition: '4', status: ParticipantStandingStatus.ELIMINATED });
  });

  it('ranks the champion first, the runner-up second and the teams out in the first round tied below them', async () => {
    const context = await setup();
    await context.service.recordResult(context.event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);
    await context.service.recordResult(context.event.id, { roundNumber: 1, matchNumber: 2 }, awayWins);

    await context.service.recordResult(context.event.id, { roundNumber: 2, matchNumber: 1 }, awayWins);

    expect(context.standingOf(context.texas.id)).toMatchObject({ position: 1, displayPosition: '1', status: ParticipantStandingStatus.COMPLETE });
    expect(context.standingOf(context.duke.id)).toMatchObject({ position: 2, displayPosition: '2', status: ParticipantStandingStatus.ELIMINATED });
    expect(context.standingOf(context.vermont.id)).toMatchObject({ position: 3, displayPosition: 'T3' });
    expect(context.standingOf(context.houston.id)).toMatchObject({ position: 3, displayPosition: 'T3' });
  });

  it('changes a winner while the next match has no result, moving the new winner into its place', async () => {
    const { service, event, vermont } = await setup();
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, awayWins);

    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 }))?.homeSportEventParticipantId).toBe(vermont.id);
  });

  it('refuses (409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED) a new winner once the next match has a result, but still fixes the scores', async () => {
    const { service, event } = await setup();
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 2 }, homeWins);
    await service.recordResult(event.id, { roundNumber: 2, matchNumber: 1 }, homeWins);

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, awayWins))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED' });
    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 81, awayScore: 70 });
    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))?.homeScore).toBe(81);
  });

  it.each([
    ['one score without the other', { winnerSide: MatchSide.HOME, homeScore: 80, awayScore: null }],
    ['the winner scoring less', { winnerSide: MatchSide.HOME, homeScore: 60, awayScore: 70 }],
    ['a winner on level scores', { winnerSide: MatchSide.AWAY, homeScore: 70, awayScore: 70 }],
    ['a tie in a bracket match, which always has a winner', { winnerSide: null, homeScore: 70, awayScore: 70 }],
  ])('refuses (422 MATCH_RESULT_INVALID) %s and saves nothing', async (_label, input) => {
    const { service, event, store } = await setup();

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, input)).rejects.toMatchObject({ code: 'MATCH_RESULT_INVALID' });
    expect(store.matchRows.every((match) => match.status === MatchStatus.SCHEDULED)).toBe(true);
    expect(store.standingRows).toEqual([]);
  });

  it('saves a level result in a tournament\'s group matchday, a round of games that can end level and plays no knockout round, though the event\'s knockout rounds form a bracket (#2241)', async () => {
    const { service, event, store } = await setup({ sport: Sport.SOCCER, periods: null });
    // Round 1 is a group matchday: a WEEK slot whose games can end level.
    for (const match of store.matchRows.filter((each) => each.roundNumber === 1)) {
      match.slot = { ...match.slot, ...ofKind(SlotKind.WEEK), weekNumber: 1, canEndTied: true };
    }

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: null, homeScore: 1, awayScore: 1 });

    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ status: MatchStatus.COMPLETED, homeScore: 1, awayScore: 1 });
  });

  it('refuses (409 MATCH_SIDES_NOT_SET) a match still waiting for a team', async () => {
    const { service, event } = await setup();

    await expect(service.recordResult(event.id, { roundNumber: 2, matchNumber: 1 }, homeWins)).rejects.toMatchObject({ code: 'MATCH_SIDES_NOT_SET' });
  });

  it('refuses (404 BRACKET_MATCH_NOT_FOUND) a match number the bracket does not have', async () => {
    const { service, event } = await setup();

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 9 }, homeWins)).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
  });

  it('refuses (409 SPORT_EVENT_NOT_RELEASED) a draft bracket, whose pairings can still change', async () => {
    const { service, event } = await setup({ status: SportEventStatus.DRAFT });

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins)).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_RELEASED' });
  });

  it('writes the feed\'s result on a draft week of games, whose pairings are the feed\'s own games (#3278)', async () => {
    const { service, event } = await week();
    event.status = SportEventStatus.DRAFT;
    event.slotDefinitions = event.slotDefinitions.map((definition) => ({ ...definition, ...ofKind(SlotKind.WEEK) }));

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 80, awayScore: 70 });
  });

  it('refuses (422 SPORT_EVENT_NOT_BRACKET) an event whose sport is not played as a bracket, and 404 EVENT_NOT_FOUND an unknown event', async () => {
    const { service, event } = await setup({ sport: Sport.GOLF });

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins)).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_BRACKET' });
    await expect(service.recordResult('no-such-event', { roundNumber: 1, matchNumber: 1 }, homeWins)).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' });
  });

});

// #772 review: quarter scores belong to the two teams playing, so a game with any is under way.
describe('MatchResultService once the next game has quarter scores', () => {
  async function scoredFinal() {
    const context = await setup({ sport: Sport.FOOTBALL });
    await context.service.recordResult(context.event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);
    await context.service.recordResult(context.event.id, { roundNumber: 1, matchNumber: 2 }, homeWins);
    await context.service.saveSideLine(context.event.id, { roundNumber: 2, matchNumber: 1 }, MatchSide.HOME, { periods: [7] });
    return context;
  }

  it('refuses (409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED) a new winner for a game whose winner is playing a game with quarter scores', async () => {
    const { service, event } = await scoredFinal();

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, awayWins)).rejects.toMatchObject({ code: 'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED' });
  });

});

describe('MatchResultService side outcomes (#2046)', () => {
  /** Each side's outcome on the match at this place, side 1's first. */
  const outcomesAt = (store: InMemorySportEvents, place: { roundNumber: number; matchNumber: number }) =>
    expectDefined(store.matchRows.find((match) => isAtPlace(match, place))).sides.map((side) => side.outcome);

  it('rolls a win up to the winning side WON and the other LOST, and a tie where the game can end level to both TIED', async () => {
    const { service, event, store } = await week();

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 2 }, { winnerSide: null, homeScore: 20, awayScore: 20 });

    // Side 1 is the away team, side 2 the home team.
    expect(outcomesAt(store, { roundNumber: 1, matchNumber: 1 })).toEqual([MatchSideOutcome.LOST, MatchSideOutcome.WON]);
    expect(outcomesAt(store, { roundNumber: 1, matchNumber: 2 })).toEqual([MatchSideOutcome.TIED, MatchSideOutcome.TIED]);
  });

  it('rolls a level game a shoot-out settled up to the shoot-out\'s winner, where the game cannot end level', async () => {
    const { service, event, store } = await setup({ sport: Sport.SOCCER });

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1, homeShootoutScore: 3, awayShootoutScore: 4 });

    expect(outcomesAt(store, { roundNumber: 1, matchNumber: 1 })).toEqual([MatchSideOutcome.WON, MatchSideOutcome.LOST]);
  });

  it('rolls a 4-2 series up to the side with four wins WON, leaving its Games as they were', async () => {
    const { service, event, store } = await setup();
    // The first round is played as best-of-seven series, its matches' slot says so.
    for (const match of store.matchRows) match.slot = { ...match.slot, seriesFormat: SeriesFormat.BEST_OF, seriesGames: 7 };
    const before = expectDefined(store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).games;

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 2 });

    expect(outcomesAt(store, { roundNumber: 1, matchNumber: 1 })).toEqual([MatchSideOutcome.LOST, MatchSideOutcome.WON]);
    expect(expectDefined(store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).games).toEqual(before);
  });
});

describe('MatchResultService on a series, whose Games no squares contest is played on (#2019)', () => {
  const settleJobsOf = (applyResult: { mock: { calls: Array<[MatchResultApply]> } }) => applyResult.mock.calls
    .flatMap(([apply]) => apply.jobs ?? [])
    .filter((job) => job.type === BackgroundJobType.SETTLE_GAME_CONTESTS);

  it('writes no squares settling job for a series result, and checks its result and a correction to it against its slot alone, naming no Game', async () => {
    const { store, event } = await setup();
    for (const match of store.matchRows) match.slot = { ...match.slot, seriesFormat: SeriesFormat.BEST_OF, seriesGames: 7 };
    const matches = store.matchRepo();
    const applyResult = jest.spyOn(matches, 'applyResults');
    const checked: unknown[][] = [];
    const service = new HomeAwayResults({
      domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches, now: () => AS_OF,
      settledSlots: { ...NO_SETTLED_SLOTS.settledSlots, raiseEachIfSettled: (changes) => { checked.push(...changes.map((change) => [change.sportEventId, change.seasonSlotIds, change.changedGames])); return Promise.resolve(); } },
    });
    const first = expectDefined(store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 })), 'match 1');

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 2 });
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 3 });

    expect(settleJobsOf(applyResult)).toEqual([]);
    expect(checked).toEqual([[event.id, [first.slot.seasonSlotId], []], [event.id, [first.slot.seasonSlotId], []]]);
  });

  it('refuses a series game\'s status 422 GAME_STATUS_INVALID and writes nothing: only a single game is called off by hand (#3284)', async () => {
    const { store, event } = await week();
    for (const match of store.matchRows) match.slot = { ...match.slot, seriesFormat: SeriesFormat.BEST_OF, seriesGames: 7 };
    const matches = store.matchRepo();
    const applyResult = jest.spyOn(matches, 'applyResults');
    const service = new HomeAwayResults({ domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches, now: () => AS_OF });

    await expect(service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 })).rejects.toMatchObject({ code: 'GAME_STATUS_INVALID' });

    expect(applyResult).not.toHaveBeenCalled();
  });
});

describe('MatchResultService shoot-outs (#791)', () => {
  it('saves a soccer bracket match level after extra time with its shoot-out, the shoot-out\'s winner moving on', async () => {
    const { service, event, vermont } = await setup({ sport: Sport.SOCCER });

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1, homeShootoutScore: 3, awayShootoutScore: 4 });

    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({
      status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1, homeShootoutScore: 3, awayShootoutScore: 4,
    });
    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 }))?.homeSportEventParticipantId).toBe(vermont.id);
  });

  it('refuses (422 MATCH_RESULT_INVALID) a soccer bracket match left level with no shoot-out', async () => {
    const { service, event } = await setup({ sport: Sport.SOCCER });

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1 }))
      .rejects.toMatchObject({ code: 'MATCH_RESULT_INVALID' });
  });

  it('refuses (422 MATCH_RESULT_INVALID) shoot-out scores on a game its slot lets end level, and saves nothing', async () => {
    const { service, event, store } = await setup();
    // A slot whose games can end level never settles one by shoot-out (#2046: the slot's canEndTied).
    for (const match of store.matchRows) match.slot = { ...match.slot, canEndTied: true };

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 70, awayScore: 70, homeShootoutScore: 4, awayShootoutScore: 3 }))
      .rejects.toMatchObject({ code: 'MATCH_RESULT_INVALID' });
    expect(store.matchRows.every((match) => match.status === MatchStatus.SCHEDULED)).toBe(true);
  });

  it('saves a result sent without shoot-out scores as having no shoot-out', async () => {
    const { service, event } = await setup();

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ homeShootoutScore: null, awayShootoutScore: null });
  });

});

describe('describeScoreProblem with shoot-outs (#791)', () => {
  // A slot whose games cannot end level settles a level score by shoot-out (#2046: the slot's canEndTied).
  const penalties = { inBracket: true, canEndTied: false };
  const level = { winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1 };
  const kicks = (homeShootoutScore: number | null, awayShootoutScore: number | null) => ({ homeShootoutScore, awayShootoutScore });
  const problem = (result: HomeAwayResultRequest, shootout: ReturnType<typeof kicks>, rules: { inBracket: boolean; canEndTied: boolean }) =>
    describeScoreProblem(homeAwayResult({ ...result, ...shootout }), rules);

  it('accepts a level bracket match whose winner has the higher shoot-out score', () => {
    expect(problem(level, kicks(3, 4), penalties)).toBeNull();
    expect(problem({ ...level, winnerSide: MatchSide.HOME }, kicks(5, 4), penalties)).toBeNull();
  });

  it('accepts a decided match with no shoot-out, and a winner with no scores at all', () => {
    expect(problem({ winnerSide: MatchSide.HOME, homeScore: 2, awayScore: 1 }, kicks(null, null), penalties)).toBeNull();
    expect(problem({ winnerSide: MatchSide.HOME, homeScore: null, awayScore: null }, kicks(null, null), penalties)).toBeNull();
  });

  it.each([
    ['a level score with no shoot-out', level, kicks(null, null), 'a level score needs both shoot-out scores'],
    ['a level score with one shoot-out score', level, kicks(null, 4), 'a level score needs both shoot-out scores'],
    ['a winner who lost the shoot-out', level, kicks(4, 3), 'the winner\'s shoot-out score must be higher than the loser\'s'],
    ['a shoot-out after a decided score', { winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 2 }, kicks(3, 4), 'a shoot-out is only held after a level score'],
    ['a shoot-out with no match score', { winnerSide: MatchSide.AWAY, homeScore: null, awayScore: null }, kicks(3, 4), 'a shoot-out needs the score after extra time, level'],
  ])('refuses %s where the game cannot end level', (_label, result, shootout, message) => {
    expect(problem(result, shootout, penalties)).toBe(message);
  });

  it('refuses a shoot-out, and a winner on a level score, where the game can end level', () => {
    const canEndLevel = { inBracket: false, canEndTied: true };

    expect(problem(level, kicks(3, 4), canEndLevel)).toBe('a game that can end level is never settled by a shoot-out');
    expect(problem(level, kicks(null, null), canEndLevel)).toBe('the winner\'s score must be higher than the loser\'s');
  });

  it('accepts a tie, both scores level, only where the game can end level and outside a bracket', () => {
    const tie = { winnerSide: null, homeScore: 1, awayScore: 1 };

    expect(problem(tie, kicks(null, null), { inBracket: false, canEndTied: true })).toBeNull();
    expect(problem(tie, kicks(null, null), { inBracket: false, canEndTied: false })).toBe('this game cannot end level');
    expect(problem(tie, kicks(null, null), { inBracket: true, canEndTied: true })).toBe('a bracket match always has a winner');
    expect(problem({ ...tie, awayScore: 2 }, kicks(null, null), { inBracket: false, canEndTied: true })).toBe('a tie needs both scores, level');
  });
});

describe('MatchResultService matches that ended early (#704)', () => {
  it('saves a retirement whose winner trailed when it stopped, sends the winner on and puts the player who retired out', async () => {
    const { service, event, duke, vermont, standingOf } = await setup();

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 0, ending: MatchEnding.RETIREMENT });

    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 0, ending: MatchEnding.RETIREMENT });
    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 }))?.homeSportEventParticipantId).toBe(vermont.id);
    expect(standingOf(duke.id)).toMatchObject({ status: ParticipantStandingStatus.ELIMINATED });
  });

  it('saves a walkover with no score as a full win that sends its winner on', async () => {
    const { service, event, duke } = await setup();

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: null, awayScore: null, ending: MatchEnding.WALKOVER });

    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ winnerSide: MatchSide.HOME, homeScore: null, awayScore: null, ending: MatchEnding.WALKOVER });
    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 }))?.homeSportEventParticipantId).toBe(duke.id);
  });

  it('saves a result sent without an ending as played to its end', async () => {
    const { service, event } = await setup();

    const bracket = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    expect(bracket.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))?.ending).toBe(MatchEnding.PLAYED);
  });

  it('puts a match back to played when a result that ended early is re-sent without an ending', async () => {
    const { service, event } = await setup();
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: null, awayScore: null, ending: MatchEnding.DEFAULT });

    const resent = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    expect(resent.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))?.ending).toBe(MatchEnding.PLAYED);
  });

  it('refuses (422 MATCH_RESULT_INVALID) a walkover with a score, and saves nothing', async () => {
    const { service, event, store } = await setup();

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 1, awayScore: 0, ending: MatchEnding.WALKOVER }))
      .rejects.toMatchObject({ code: 'MATCH_RESULT_INVALID' });
    expect(store.matchRows.every((match) => match.status === MatchStatus.SCHEDULED)).toBe(true);
  });

  it('refuses (422 MATCH_RESULT_INVALID) a walkover for a game that already has quarter scores', async () => {
    const { service, event } = await setup({ sport: Sport.FOOTBALL });
    await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7] });

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: null, awayScore: null, ending: MatchEnding.WALKOVER }))
      .rejects.toMatchObject({ code: 'MATCH_RESULT_INVALID' });
  });

  it('refuses (422 MATCH_PERIOD_INVALID) a side\'s periods for a game that was a walkover', async () => {
    const { service, event } = await setup({ sport: Sport.FOOTBALL });
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: null, awayScore: null, ending: MatchEnding.WALKOVER });

    await expect(service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7] }))
      .rejects.toMatchObject({ code: 'MATCH_PERIOD_INVALID' });
  });
});

describe('describeScoreProblem for matches that ended early (#704)', () => {
  const bracket = { inBracket: true, canEndTied: false };
  const problem = (result: HomeAwayResultRequest, shootout: { homeShootoutScore: number | null; awayShootoutScore: number | null }, rules: { inBracket: boolean; canEndTied: boolean }) =>
    describeScoreProblem(homeAwayResult({ ...result, ...shootout }), rules);
  const noKicks = { homeShootoutScore: null, awayShootoutScore: null };

  it.each([MatchEnding.RETIREMENT, MatchEnding.DEFAULT])('accepts a %s whose winner\'s score is lower, level or missing', (ending) => {
    expect(problem({ winnerSide: MatchSide.HOME, homeScore: 0, awayScore: 1, ending }, noKicks, bracket)).toBeNull();
    expect(problem({ winnerSide: MatchSide.HOME, homeScore: 1, awayScore: 1, ending }, noKicks, bracket)).toBeNull();
    expect(problem({ winnerSide: MatchSide.HOME, homeScore: null, awayScore: null, ending }, noKicks, bracket)).toBeNull();
  });

  it('still refuses a played match whose winner\'s score is lower', () => {
    expect(problem({ winnerSide: MatchSide.HOME, homeScore: 0, awayScore: 1, ending: MatchEnding.PLAYED }, noKicks, bracket))
      .toBe('the winner\'s score must be higher than the loser\'s');
  });

  it.each([
    ['a retirement with one score', { winnerSide: MatchSide.HOME, homeScore: 1, awayScore: null, ending: MatchEnding.RETIREMENT }, noKicks, bracket, 'give both scores or neither'],
    ['a walkover with scores', { winnerSide: MatchSide.HOME, homeScore: 0, awayScore: 0, ending: MatchEnding.WALKOVER }, noKicks, bracket, 'a walkover has no score'],
    ['a tie that ended early', { winnerSide: null, homeScore: 1, awayScore: 1, ending: MatchEnding.RETIREMENT }, noKicks, { inBracket: false, canEndTied: true }, 'a tie is played to its end'],
    ['a shoot-out after a retirement', { winnerSide: MatchSide.HOME, homeScore: 1, awayScore: 1, ending: MatchEnding.RETIREMENT }, { homeShootoutScore: 4, awayShootoutScore: 3 }, { inBracket: true, canEndTied: false }, 'a match that ended early has no shoot-out'],
  ])('refuses %s', (_label, result, shootout, rules, message) => {
    expect(problem(result, shootout, rules)).toBe(message);
  });
});

// #715: a postponed regular-season game is cancelled in its week and added to the week it moves to.
describe('MatchResultService.enterGameStatus', () => {
  it('cancels a game of a released week that has not been played, as the feed\'s doing, leaving the week\'s other game as it was', async () => {
    const { service, event } = await week();

    const games = await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 });

    expect(games.map((game) => [game.matchNumber, game.status, game.winnerSide])).toEqual([
      [1, MatchStatus.CANCELLED, null],
      [2, MatchStatus.SCHEDULED, null],
    ]);
  });

  it('writes the job settling the squares contests on the game with its cancellation, so they end Final with no scores', async () => {
    const { store, event } = await week();
    const settlement = gameSettlement();
    const matches = store.matchRepo();
    const applyResult = jest.spyOn(matches, 'applyResults');
    const service = new HomeAwayResults({
      sportEvents: store.sportEventRepo(),
      matches,
      domainEvents: settlement.domainEvents,
      eventResults: settlement.eventResults,
      now: () => AS_OF,
    });

    await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 });

    expect(settlement.decided(event.id, 'game-1')).toHaveLength(1);
    expect(applyResult).toHaveBeenCalledWith(expect.objectContaining({ results: [expect.objectContaining({ status: MatchStatus.CANCELLED })], jobs: [settleGameJob(event.id, 'game-1', ADMIN)] }));
    // The event pages' clear for the cancellation is the derivations' to say (GAMES_CANCELLED, #3913), not the writer's.
    expect(settlement.eventResults.jobs).toEqual([[ remindersRecheckJob(event.id, ADMIN), eventLiveStandingsJob(event.id, ADMIN)]]);
    expect(settlement.queued).toHaveBeenCalledTimes(2);
  });

  it('changes nothing when the game is already cancelled', async () => {
    const { service, event } = await week();
    await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 });

    const games = await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 });

    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))?.status).toBe(MatchStatus.CANCELLED);
  });

  it('refuses (409 MATCH_ALREADY_PLAYED) a game with a result: its result is cleared first', async () => {
    const { service, event } = await week();
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    await expect(service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 })).rejects.toMatchObject({ code: 'MATCH_ALREADY_PLAYED' });
  });

  it('refuses (422 MATCH_IN_BRACKET) a bracket game, which sends its winner on or takes a team from an earlier game', async () => {
    const { service, event } = await setup();

    await expect(service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 })).rejects.toMatchObject({ code: 'MATCH_IN_BRACKET' });
    await expect(service.enterGameStatus(event.id, { roundNumber: 2, matchNumber: 1 })).rejects.toMatchObject({ code: 'MATCH_IN_BRACKET' });
  });

  it('refuses (409 SPORT_EVENT_NOT_RELEASED) a game of a draft week, whose games are still edited freely', async () => {
    const { service, event } = await week();
    event.status = SportEventStatus.DRAFT;

    await expect(service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 })).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_RELEASED' });
  });

  it('refuses (422 GAME_STATUS_INVALID) a played status, and a scheduled one on a game that is not cancelled: an admin only calls a game off or puts it back', async () => {
    const { service, event } = await week();

    for (const status of [MatchStatus.IN_PROGRESS, MatchStatus.COMPLETED, MatchStatus.POSTPONED]) {
      await expect(service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, status)).rejects.toMatchObject({ code: 'GAME_STATUS_INVALID' });
    }
  });

  it('puts a cancelled game back to scheduled when its cancellation is removed, with no squares settling job, so the feed scores it again', async () => {
    const { store, event } = await week();
    const settlement = gameSettlement();
    const service = new HomeAwayResults({ sportEvents: store.sportEventRepo(), matches: store.matchRepo(), domainEvents: settlement.domainEvents, now: () => AS_OF });
    await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 });

    const games = await service.writeGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.SCHEDULED);

    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))?.status).toBe(MatchStatus.SCHEDULED);
    // Only the cancellation decided the game.
    expect(settlement.decided(event.id, 'game-1')).toHaveLength(1);
  });

  it('refuses (404 BRACKET_MATCH_NOT_FOUND) a status written back to a Game the event does not hold, and changes none of its games', async () => {
    const { store, event } = await week();
    const results = resultService({ ...NO_SETTLED_SLOTS, games: NO_GAME_SCORE_WRITES, sportEvents: store.sportEventRepo(), matches: store.matchRepo(), domainEvents: gameSettlement().domainEvents, now: () => AS_OF });

    await expect(results.writeGameStatus(event.id, 'no-such-game', MatchStatus.CANCELLED)).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
    expect((await store.matchRepo().findResultsBySportEvent(event.id)).map((match) => match.status)).toEqual([MatchStatus.SCHEDULED, MatchStatus.SCHEDULED]);
  });

  it('takes a root admin\'s game status on a completed event past its correction window, which bounds only the feed (#3798)', async () => {
    const { service, event } = await week();
    event.status = SportEventStatus.COMPLETED;

    const games = await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 2 });

    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 2 }))?.status).toBe(MatchStatus.CANCELLED);
  });

  it('refuses (409 SPORT_EVENT_TAKES_NO_SCORES) a root admin\'s game status on a cancelled event, before it writes, but a removal still writes the status back', async () => {
    const { service, event } = await week();
    await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 });
    event.status = SportEventStatus.CANCELLED;

    await expect(service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 2 })).rejects.toMatchObject({ code: 'SPORT_EVENT_TAKES_NO_SCORES' });
    const games = await service.writeGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.SCHEDULED);

    expect(games.map((game) => [game.matchNumber, game.status])).toEqual([[1, MatchStatus.SCHEDULED], [2, MatchStatus.SCHEDULED]]);
  });
});

// #3766: any result that changes play is asked of its slot, whatever the match's status was before.
/** One of the event's slots as the settled-slot check reads it. */
const slotIn = (event: { id: string; sportLeagueId: string }, seasonSlotId: string, status: SeasonSlotStatus) => ({
  sportEventId: event.id, seasonSlotId, sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: event.sportLeagueId,
  status, isTestData: false, feedFinal: false, matchStatuses: [MatchStatus.COMPLETED],
});

// #3800: the feed's finals for an event, written as one batch folded over the bracket in order.
describe('MatchResultService.recordResults, a batch of the feed\'s finals', () => {
  const SEMI_ONE = { roundNumber: 1, matchNumber: 1 };
  const SEMI_TWO = { roundNumber: 1, matchNumber: 2 };
  const FINAL = { roundNumber: 2, matchNumber: 1 };
  /** A final of the batch, the same result whatever the match it is read off. */
  const final = (place: MatchPlace, result: Parameters<typeof homeAwayResult>[0]) => ({ place, resultOn: () => ({ input: homeAwayResult(result), facts: FED_FACTS }) });
  /** A semifinal's score the winner did not win by, which the single entry refuses 422 MATCH_RESULT_INVALID. */
  const invalid = { winnerSide: MatchSide.HOME, homeScore: 60, awayScore: 70 };

  async function bracket() {
    const built = await setup();
    const raised: string[] = [];
    const settledSlots = new SettledSlotCorrections({
      contests: { findSquaresOnGames: () => Promise.resolve([]) },
      slots: { findSlots: () => Promise.resolve(built.store.roundRows.map((round) => slotIn(built.event, round.slot.seasonSlotId, SeasonSlotStatus.COMPLETED))) },
      findings: { raise: (raises) => { raised.push(...raises.flatMap((raise) => raise.seasonSlotId ?? [])); return Promise.resolve(); } },
    });
    const service = resultService({ settledSlots, games: built.store.gameRepo(), domainEvents: gameSettlement().domainEvents, sportEvents: built.store.sportEventRepo(), matches: built.store.matchRepo(), now: () => AS_OF });
    const played = () => ({
      matches: built.store.matchRows.map((match) => ({ place: matchPlaceOf(match), status: match.status, sides: match.sides.map(({ sideNumber, sportEventParticipantId, outcome }) => ({ sideNumber, sportEventParticipantId, outcome })), scores: match.games.map((game) => game.sideResults.map(({ sideNumber, score }) => ({ sideNumber, score }))) })),
      standings: built.store.standingRows.map(({ sportEventParticipantId, position, status }) => ({ sportEventParticipantId, position, status }))
        .sort((left, right) => left.sportEventParticipantId.localeCompare(right.sportEventParticipantId)),
      jobs: built.store.backgroundJobs.map(({ type, payload }) => ({ type, payload })),
      // A finding is one per slot however often it is raised: the slots raised, each once.
      raised: [...new Set(raised)].sort(),
    });
    return { ...built, service, played };
  }

  it('writes a semifinal and the final its winner plays in one batch: the final is read with the teams its semifinals sent on', async () => {
    const { service, event, store } = await bracket();

    const { recorded } = await service.recordResults(event.id, [final(SEMI_ONE, awayWins), final(SEMI_TWO, homeWins), final(FINAL, homeWins)]);

    expect(recorded).toEqual([{ outcome: 'WRITTEN' }, { outcome: 'WRITTEN' }, { outcome: 'WRITTEN' }]);
    const at = (place: MatchPlace) => expectDefined(store.matchRows.find((match) => isAtPlace(match, place)), 'match');
    const winnerOf = (place: MatchPlace) => at(place).sides.find((side) => side.outcome === MatchSideOutcome.WON)?.sportEventParticipantId;
    expect(at(FINAL).status).toBe(MatchStatus.COMPLETED);
    expect(new Set(at(FINAL).sides.map((side) => side.sportEventParticipantId))).toEqual(new Set([winnerOf(SEMI_ONE), winnerOf(SEMI_TWO)]));
  });

  it('refuses one final among good ones with the single entry\'s error, and a final that depends on it is refused because its team never went on', async () => {
    const { service, event, store } = await bracket();

    const { recorded } = await service.recordResults(event.id, [final(SEMI_ONE, invalid), final(SEMI_TWO, homeWins), final(FINAL, homeWins)]);

    expect(recorded.map((each) => (each.outcome === 'REFUSED' ? each.refusal.code : each.outcome))).toEqual(['MATCH_RESULT_INVALID', 'WRITTEN', 'MATCH_SIDES_NOT_SET']);
    expect(store.matchRows.map((match) => [matchPlaceOf(match), match.status])).toEqual([[SEMI_ONE, MatchStatus.SCHEDULED], [SEMI_TWO, MatchStatus.COMPLETED], [FINAL, MatchStatus.SCHEDULED]]);
  });

  it('refuses a side\'s final that would change a played semifinal\'s winner once the final has its result, and one on a draft, leaving the semifinal as it stood', async () => {
    const { service, event, store } = await bracket();
    await service.recordResults(event.id, [final(SEMI_ONE, awayWins), final(SEMI_TWO, homeWins), final(FINAL, homeWins)]);
    const semi = expectDefined(store.matchRows.find((match) => isAtPlace(match, SEMI_ONE)), 'semifinal');
    const game = expectDefined(semi.games.at(0), 'game');
    const loser = expectDefined(semi.sides.find((side) => side.outcome !== MatchSideOutcome.WON), 'loser');
    const flip = () => service.saveSideFinal(event.id, game.id, loser.sideNumber, { score: 99, shootoutScore: null }, ADMIN_SOURCE);

    await expect(flip()).rejects.toMatchObject({ code: 'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED' });
    event.status = SportEventStatus.DRAFT;
    await expect(flip()).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_RELEASED' });
    expect(expectDefined(store.matchRows.find((match) => isAtPlace(match, SEMI_ONE))).sides.find((side) => side.sideNumber === loser.sideNumber)?.outcome).toBe(loser.outcome);
  });

  it('refuses a final for a place the bracket has no match at with 404 BRACKET_MATCH_NOT_FOUND, and writes the others', async () => {
    const { service, event, store } = await bracket();

    const { recorded } = await service.recordResults(event.id, [final({ roundNumber: 9, matchNumber: 1 }, homeWins), final(SEMI_TWO, homeWins)]);

    expect(recorded.map((each) => (each.outcome === 'REFUSED' ? each.refusal.code : each.outcome))).toEqual(['BRACKET_MATCH_NOT_FOUND', 'WRITTEN']);
    expect(store.matchRows.find((match) => isAtPlace(match, SEMI_TWO))?.status).toBe(MatchStatus.COMPLETED);
  });

  it('skips a final whose result its match names none of, writing nothing for it, and writes the others', async () => {
    const { service, event, store } = await bracket();

    const { recorded } = await service.recordResults(event.id, [{ place: SEMI_ONE, resultOn: () => null }, final(SEMI_TWO, homeWins)]);

    expect(recorded).toEqual([{ outcome: 'SKIPPED' }, { outcome: 'WRITTEN' }]);
    expect(store.matchRows.map((match) => [matchPlaceOf(match), match.status])).toEqual([[SEMI_ONE, MatchStatus.SCHEDULED], [SEMI_TWO, MatchStatus.COMPLETED], [FINAL, MatchStatus.SCHEDULED]]);
  });

  it('leaves the same bracket, standings, findings and queued jobs for finals sent as one batch as for the same finals sent one at a time', async () => {
    const finals = [final(SEMI_ONE, awayWins), final(SEMI_TWO, homeWins), final(FINAL, awayWins)];
    const batched = await bracket();
    const oneByOne = await bracket();

    await batched.service.recordResults(batched.event.id, finals);
    for (const each of finals) await oneByOne.service.recordResults(oneByOne.event.id, [each]);

    expect(batched.played()).toEqual(oneByOne.played());
    expect(batched.played().standings).not.toEqual([]);
  });
});

describe('MatchResultService on a result in a slot that has settled (#3766)', () => {
  it('checks a final on a cancelled game against its settled slot before it writes, naming its Game, as a correction of a final is checked', async () => {
    const { store, event } = await week();
    const checked: unknown[][] = [];
    const service = new HomeAwayResults({
      domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), now: () => AS_OF,
      settledSlots: { ...NO_SETTLED_SLOTS.settledSlots, raiseEachIfSettled: (changes) => { checked.push(...changes.map((change) => [change.sportEventId, change.seasonSlotIds, change.changedGames])); return Promise.resolve(); } },
    });
    await service.writeFedGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.CANCELLED);
    const first = expectDefined(store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 })), 'match 1');

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    expect(checked).toEqual([[event.id, [first.slot.seasonSlotId], [{ id: expectDefined(first.games[0]).id, seasonSlotId: first.slot.seasonSlotId }]]]);
  });

  it('raises RESULT_CHANGED_AFTER_SETTLEMENT for a first result on a game put back after its slot completed without it', async () => {
    const { store, event } = await week();
    const first = expectDefined(store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 })), 'match 1');
    const raised: unknown[] = [];
    const service = new HomeAwayResults({
      domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), now: () => AS_OF,
      settledSlots: new SettledSlotCorrections({
        contests: { findSquaresOnGames: () => Promise.resolve([]) },
        slots: { findSlots: () => Promise.resolve([slotIn(event, first.slot.seasonSlotId, SeasonSlotStatus.COMPLETED)]) },
        findings: { raise: (raises) => { raised.push(...raises); return Promise.resolve(); } },
      }),
    });
    await service.writeFedGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.CANCELLED);
    await service.writeFedGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.SCHEDULED);
    expect(raised).toEqual([]);

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    expect(raised).toMatchObject([{ kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: first.slot.seasonSlotId }]);
  });

  it('raises nothing for a first result on a game whose slot is still being played', async () => {
    const { store, event } = await week();
    const first = expectDefined(store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 })), 'match 1');
    const raised: unknown[] = [];
    const service = new HomeAwayResults({
      domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), now: () => AS_OF,
      settledSlots: new SettledSlotCorrections({
        contests: { findSquaresOnGames: () => Promise.resolve([]) },
        slots: { findSlots: () => Promise.resolve([slotIn(event, first.slot.seasonSlotId, SeasonSlotStatus.IN_PROGRESS)]) },
        findings: { raise: (raises) => { raised.push(...raises); return Promise.resolve(); } },
      }),
    });

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    expect(raised).toEqual([]);
  });

  it('raises the settled slots of every final in a batch from one read of the event\'s slots, each slot once (#3800)', async () => {
    const { store, event } = await week();
    const first = expectDefined(store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 })), 'match 1');
    const raised: unknown[] = [];
    const findSlots = jest.fn(() => Promise.resolve([slotIn(event, first.slot.seasonSlotId, SeasonSlotStatus.COMPLETED)]));
    const settledSlots = new SettledSlotCorrections({ contests: { findSquaresOnGames: () => Promise.resolve([]) }, slots: { findSlots }, findings: { raise: (raises) => { raised.push(...raises); return Promise.resolve(); } } });
    const service = resultService({ ...NO_SETTLED_SLOTS, games: NO_GAME_SCORE_WRITES, settledSlots, domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), now: () => AS_OF });
    const final = (matchNumber: number) => ({ place: { roundNumber: 1, matchNumber }, resultOn: () => ({ input: homeAwayResult(homeWins), facts: FED_FACTS }) });

    const { recorded } = await service.recordResults(event.id, [final(1), final(2)]);

    expect(recorded).toEqual([{ outcome: 'WRITTEN' }, { outcome: 'WRITTEN' }]);
    expect(findSlots).toHaveBeenCalledTimes(1);
    expect(raised).toMatchObject([{ kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: first.slot.seasonSlotId }]);
  });
});

// #3748: the feed calling off a single game, as the score sync writes it through the status owner.
describe('MatchResultService.writeFedGameStatuses', () => {
  it('cancels a single game the feed calls off, match and Game 1 together, with its squares settling job, and answers what it wrote and that it decided the game', async () => {
    const { store, event } = await week();
    const settlement = gameSettlement();
    const service = new HomeAwayResults({ sportEvents: store.sportEventRepo(), matches: store.matchRepo(), domainEvents: settlement.domainEvents, now: () => AS_OF });

    const moved = await service.writeFedGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.CANCELLED);

    expect(moved.after.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))?.status).toBe(MatchStatus.CANCELLED);
    expect([moved.wrote, moved.decided]).toEqual([[EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED, EventWrite.GAMES_CANCELLED], true]);
    // The squares contests on its Game 1 end with it; the match decided is the sync batch's to raise.
    expect(settlement.domainEvents.collected.filter((each) => each.type === DomainEventType.MATCH_GAME_DECIDED).map((each) => each.sportEventRoundMatchGameId)).toEqual(['game-1-g1']);
    expect(settlement.decided(event.id, 'game-1')).toEqual([]);
  });

  it('writes nothing and decides nothing for a game the feed calls off that is already cancelled', async () => {
    const { service, event } = await week();
    await service.writeFedGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.CANCELLED);

    const again = await service.writeFedGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.CANCELLED);

    expect([again.wrote, again.decided]).toEqual([[], false]);
    expect(again.after.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))?.status).toBe(MatchStatus.CANCELLED);
  });

  it('puts a game the feed called off back under way when the feed lists it in progress, which a root admin\'s status never writes', async () => {
    const { service, event } = await week();
    await service.writeFedGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.CANCELLED);

    const back = await service.writeFedGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.IN_PROGRESS);

    expect(back.after.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))?.status).toBe(MatchStatus.IN_PROGRESS);
    expect([back.wrote, back.decided]).toEqual([[EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED, EventWrite.GAMES_CANCELLED], false]);
    await service.writeFedGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.CANCELLED);
    await expect(service.writeGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.IN_PROGRESS)).rejects.toMatchObject({ code: 'GAME_STATUS_INVALID' });
  });

  it('answers each move of a batch on its own, a refused one leaving the others written, and refuses every move of a draft week', async () => {
    const { service, event } = await week();

    const answered = await service.writeFedGameStatuses(event.id, [
      { place: { roundNumber: 1, matchNumber: 1 }, status: MatchStatus.CANCELLED },
      { place: { roundNumber: 1, matchNumber: 2 }, status: MatchStatus.COMPLETED },
    ]);
    expect(answered).toEqual([true, 'GAME_STATUS_INVALID']);

    event.status = SportEventStatus.DRAFT;
    expect(await service.writeFedGameStatuses(event.id, [{ place: { roundNumber: 1, matchNumber: 2 }, status: MatchStatus.CANCELLED }])).toEqual(['SPORT_EVENT_NOT_RELEASED']);
    expect(await service.writeFedGameStatuses(event.id, [])).toEqual([]);
  });

  it('lets a failure that is not a refusal fail the batch, reading the event or writing a move', async () => {
    const { store, event } = await week();
    const sportEvents = store.sportEventRepo();
    const matches = store.matchRepo();
    const service = new HomeAwayResults({ domainEvents: testDomainEvents(), sportEvents, matches, now: () => AS_OF });
    jest.spyOn(sportEvents, 'findBracketSyncTarget').mockRejectedValueOnce(new Error('connection lost'));
    await expect(service.writeFedGameStatuses(event.id, [{ place: { roundNumber: 1, matchNumber: 1 }, status: MatchStatus.CANCELLED }])).rejects.toThrow('connection lost');

    jest.spyOn(matches, 'applyResults').mockRejectedValueOnce(new Error('connection lost'));
    await expect(service.writeFedGameStatuses(event.id, [{ place: { roundNumber: 1, matchNumber: 1 }, status: MatchStatus.CANCELLED }])).rejects.toThrow('connection lost');
  });

  it('refuses (422 MATCH_IN_BRACKET) a bracket game the feed calls off, as it refuses a root admin\'s cancel', async () => {
    const { service, event } = await setup();

    await expect(service.writeFedGameStatus(event.id, { roundNumber: 1, matchNumber: 1 }, MatchStatus.CANCELLED)).rejects.toMatchObject({ code: 'MATCH_IN_BRACKET' });
  });
});

describe('MatchResultService calling off a round (#3700)', () => {
  it('reads a released week\'s round as its two Games, each scheduled, then cancels both in one call-off answering their Games, and reads the round called off afterwards with nothing left to cancel', async () => {
    const { service, event } = await week();

    const plan = await service.roundToCallOff(event.id, 1);
    const called = await service.callOffRound(event.id, 1);
    const after = await service.roundToCallOff(event.id, 1);
    const again = await service.callOffRound(event.id, 1);

    expect(plan).toEqual({ refusal: null, games: [{ gameId: 'game-1-g1', status: MatchStatus.SCHEDULED }, { gameId: 'game-2-g1', status: MatchStatus.SCHEDULED }] });
    expect(called).toEqual({ gameIds: ['game-1-g1', 'game-2-g1'] });
    expect(after.games?.map(({ status }) => status)).toEqual([MatchStatus.CANCELLED, MatchStatus.CANCELLED]);
    expect(again).toEqual({ gameIds: [] });
  });

  it('answers a round already called off even once the event takes no more scores, and refuses a call-off of one still open then', async () => {
    const { service, event } = await week();
    await service.callOffRound(event.id, 1);
    event.status = SportEventStatus.COMPLETED;

    expect((await service.roundToCallOff(event.id, 1)).refusal).toBeNull();
    await expect(service.callOffRound(event.id, 1)).rejects.toMatchObject({ code: 'SPORT_EVENT_TAKES_NO_SCORES' });
  });

  it('refuses a round that holds no games with 409 ROUND_HOLDS_NO_GAMES, and one with a game played with 409 MATCH_ALREADY_PLAYED, each read before the write and thrown by it', async () => {
    const { service, event } = await week();
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    expect((await service.roundToCallOff(event.id, 2)).refusal?.code).toBe('ROUND_HOLDS_NO_GAMES');
    expect((await service.roundToCallOff(event.id, 1)).refusal).toMatchObject({ code: 'MATCH_ALREADY_PLAYED', status: 409 });
    await expect(service.callOffRound(event.id, 1)).rejects.toMatchObject({ code: 'MATCH_ALREADY_PLAYED' });
  });

  it('refuses a knockout round, whose winners go on, with 422 MATCH_IN_BRACKET, and a round of series with 422 ROUND_CALL_OFF_NOT_SUPPORTED, whose call-off is not supported yet', async () => {
    const bracket = await setup();
    const series = await week();
    for (const match of series.store.matchRows) match.slot = { ...match.slot, seriesFormat: SeriesFormat.BEST_OF, seriesGames: 7 };

    expect((await bracket.service.roundToCallOff(bracket.event.id, 1)).refusal?.code).toBe('MATCH_IN_BRACKET');
    expect((await series.service.roundToCallOff(series.event.id, 1)).refusal).toMatchObject({ code: 'ROUND_CALL_OFF_NOT_SUPPORTED', status: 422 });
    await expect(series.service.callOffRound(series.event.id, 1)).rejects.toMatchObject({ code: 'ROUND_CALL_OFF_NOT_SUPPORTED' });
  });
});

// #3284: a root admin's line for one side of one Game: its own points in each period, its final, or both.
describe('MatchResultService.saveSideLine', () => {
  it('saves a side\'s points in each period while the game is played, leaving the other side and the other games as they are', async () => {
    const { service, event } = await week();

    await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.AWAY, { periods: [0, 7] });
    const games = await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [3, 7] });

    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))?.periodScores).toEqual([
      { periodNumber: 1, homeScore: 3, awayScore: 0 },
      { periodNumber: 2, homeScore: 10, awayScore: 7 },
    ]);
    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 2 }))?.periodScores).toEqual([]);
  });

  it('replaces the side\'s whole set of periods when sent again, and after the game is final', async () => {
    const { service, event } = await week();
    await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7, 7, 0] });
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 24, awayScore: 10 });

    const games = await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7, 3] });

    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))?.periodScores).toEqual([
      { periodNumber: 1, homeScore: 7, awayScore: 0 },
      { periodNumber: 2, homeScore: 10, awayScore: 0 },
    ]);
  });

  it('saves periods that do not add up to the final as sent: nothing is worked out from another value', async () => {
    const { service, event } = await week();
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 24, awayScore: 10 });

    const games = await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [3, 3, 3, 3] });

    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ homeScore: 24, awayScore: 10 });
  });

  it('writes the job settling the squares contests on a finished game with a side\'s periods saved after its result, and none with ones saved before it', async () => {
    const { store, event } = await week();
    const settlement = gameSettlement();
    const matches = store.matchRepo();
    const saveGamePeriodScores = jest.spyOn(matches, 'saveGamePeriodScores');
    const service = new HomeAwayResults({
      sportEvents: store.sportEventRepo(),
      matches,
      domainEvents: settlement.domainEvents,
      eventResults: settlement.eventResults,
      now: () => AS_OF,
    });
    await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7] });
    expect(saveGamePeriodScores).toHaveBeenLastCalledWith({ ...sidePeriods(2, [7]), source: ADMIN_SOURCE }, []);
    expect(settlement.eventResults.jobs.at(-1)).toEqual([ eventLiveStandingsJob(event.id, ADMIN)]);
    expect(settlement.decided(event.id, 'game-1')).toHaveLength(0);
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 24, awayScore: 10 });
    settlement.queued.mockClear();

    await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7, 3, 7] });

    // Decided again by the periods saved after its result (the fed result's decision is its batch's to raise, #3113).
    expect(settlement.decided(event.id, 'game-1')).toHaveLength(1);
    expect(saveGamePeriodScores).toHaveBeenLastCalledWith({ ...sidePeriods(2, [7, 3, 7]), source: ADMIN_SOURCE }, [settleGameJob(event.id, 'game-1', ADMIN)]);
    // A period saved after the result changes nothing an event page shows: no clear (#3913).
    expect(settlement.eventResults.jobs.at(-1)).toEqual([ remindersRecheckJob(event.id, ADMIN), eventLiveStandingsJob(event.id, ADMIN)]);
    expect(settlement.queued).toHaveBeenCalledTimes(2);
  });

  it('derives the event with what each admin write changed: a cancellation moves a match status, decides a game and cancels a Game, which locks read, periods after a result decide it again, periods before it derive nothing (#3117)', async () => {
    const { store, event } = await week();
    const derivations = recordingDerivations();
    const service = new HomeAwayResults({ sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), domainEvents: testDomainEvents(), now: () => AS_OF, derivations });
    const derivedBy = async (write: () => Promise<unknown>) => {
      const before = derivations.calls.length;
      await write();
      return derivations.calls.slice(before).map((call) => call.wrote);
    };

    expect(await derivedBy(() => service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7] }))).toEqual([]);
    // The feed's result, which the score publisher derives once per batch.
    expect(await derivedBy(() => service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 24, awayScore: 10 }))).toEqual([]);
    expect(await derivedBy(() => service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7, 3, 7] }))).toEqual([[EventWrite.GAME_DECIDED]]);
    expect(await derivedBy(() => service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 2 }))).toEqual([[EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED, EventWrite.GAMES_CANCELLED]]);
  });

  it('saves a final below the sum of a side\'s periods as sent: nothing is worked out from another value, so a corrected final stands beside the feed\'s periods', async () => {
    const { service, event } = await week();
    await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7, 7] });

    const games = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 13, awayScore: 10 });

    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ status: MatchStatus.COMPLETED, homeScore: 13, awayScore: 10, winnerSide: MatchSide.HOME });
  });

  it('saves a side\'s periods and its lower final together, the periods first', async () => {
    const { service, event } = await week();
    await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7, 7, 7] });
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 24, awayScore: 10 });

    const games = await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7, 7], final: { score: 17 } });

    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ homeScore: 17, awayScore: 10, winnerSide: MatchSide.HOME });
  });

  it('writes a decided single game\'s final through its result: the winner is the one its scores name', async () => {
    const { service, event } = await week();
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 24, awayScore: 10 });

    const games = await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.AWAY, { final: { score: 27 } });

    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ status: MatchStatus.COMPLETED, homeScore: 24, awayScore: 27, winnerSide: MatchSide.AWAY });
  });

  it('writes a live game\'s final as its Game\'s score, through the Game write with the admin\'s source, keeping its status', async () => {
    const { store, event } = await week();
    const games = store.gameRepo();
    const applySync = jest.spyOn(games, 'applySync');
    const service = new HomeAwayResults({ sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games, domainEvents: testDomainEvents(), now: () => AS_OF });
    const gameOne = expectDefined(store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))?.games[0]);
    gameOne.status = MatchStatus.IN_PROGRESS;

    await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { final: { score: 14 } });

    expect(applySync).toHaveBeenCalledWith(expect.objectContaining({
      scores: [expect.objectContaining({ id: gameOne.id, status: MatchStatus.IN_PROGRESS, sides: expect.arrayContaining([expect.objectContaining({ sideNumber: 2, score: 14, shootoutScore: null })]) })],
      enterableFacts: { source: ADMIN_SOURCE, at: AS_OF, overrideEffects: [] },
    }), expect.any(Array));
  });

  it('refuses (409 GAME_NOT_UNDER_WAY) a final for a Game not yet played, and saves nothing', async () => {
    const { service, event, store } = await week();

    await expect(service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7], final: { score: 7 } }))
      .rejects.toMatchObject({ code: 'GAME_NOT_UNDER_WAY' });
    expect(store.matchRows.map(homeAwayOf).find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 }))?.periodScores).toEqual([]);
  });

  it('refuses (422 MATCH_PERIOD_INVALID) a period of regulation past the slot\'s count, in quarters and in halves, and takes the last one', async () => {
    const football = await week();
    await expect(football.service.saveSideLine(football.event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7, 0, 0, 0, 3] }))
      .rejects.toMatchObject({ code: 'MATCH_PERIOD_INVALID' });
    await football.service.saveSideLine(football.event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7, 0, 0, 3] });

    const college = await setup({ periods: { unit: PeriodUnit.HALF, count: 2 } });
    await college.service.saveSideLine(college.event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [40, 30] });
    await expect(college.service.saveSideLine(college.event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [40, 30, 2] }))
      .rejects.toMatchObject({ code: 'MATCH_PERIOD_INVALID' });
  });

  it('refuses (409 MATCH_CANCELLED) a cancelled game, and (409 SPORT_EVENT_NOT_RELEASED) a game of a draft week', async () => {
    const { service, event } = await week();
    await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 2 });
    await expect(service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 2 }, MatchSide.HOME, { periods: [7] }))
      .rejects.toMatchObject({ code: 'MATCH_CANCELLED' });

    event.status = SportEventStatus.DRAFT;
    await expect(service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7] }))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_RELEASED' });
  });
});

describe('MatchResultService results — a cancelled game', () => {
  it('refuses (409 MATCH_CANCELLED) a side\'s line for a cancelled game of a week, leaving it cancelled: a cancelled game has no score', async () => {
    const { service, event } = await week();
    await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 2 });

    await expect(service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 2 }, MatchSide.HOME, { final: { score: 24 } }))
      .rejects.toMatchObject({ code: 'MATCH_CANCELLED' });
    const games = await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 2 });
    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 2 }))?.status).toBe(MatchStatus.CANCELLED);
  });
  it('takes the feed\'s final for a game it had cancelled, completing it with the score: the provider reversed the cancellation', async () => {
    const { service, event } = await week();
    await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 2 });

    const games = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 2 }, { winnerSide: MatchSide.HOME, homeScore: 24, awayScore: 17 });

    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 2 }))).toMatchObject({
      status: MatchStatus.COMPLETED, homeScore: 24, awayScore: 17, completedAt: expect.any(Date),
    });
  });

});

describe('MatchResultService.saveSideLine — refusals and clock', () => {
  it('refuses (422 MATCH_PERIOD_INVALID) a side\'s periods for a game whose slot keeps none, naming the game', async () => {
    const { service, event } = await setup({ periods: null });

    await expect(service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [1] }))
      .rejects.toMatchObject({ code: 'MATCH_PERIOD_INVALID', message: 'Round 1 match 1\'s periods cannot be saved: its game keeps no score by period.' });
  });

  it('refuses (409 MATCH_SIDES_NOT_SET) a side\'s line for a game still waiting for a team, and saves nothing', async () => {
    const { service, event, store } = await setup();

    await expect(service.saveSideLine(event.id, { roundNumber: 2, matchNumber: 1 }, MatchSide.HOME, { periods: [20] }))
      .rejects.toMatchObject({ code: 'MATCH_SIDES_NOT_SET' });
    expect(store.matchRows.map(homeAwayOf).find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 }))?.periodScores).toEqual([]);
  });

  it('stamps results, cancellations and a side\'s line with the current time when it has no clock of its own', async () => {
    const { store, event } = await week();
    const service = new HomeAwayResults({ now: () => new Date(), domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo() });
    const before = Date.now();

    await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7] });
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);
    await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 2 });

    const after = Date.now();
    const stamps = store.standingRows.flatMap((row) => (row.asOf === null ? [] : [row.asOf.getTime()]));
    expect(stamps.length).toBeGreaterThan(0);
    expect(stamps.every((stamp) => stamp >= before && stamp <= after)).toBe(true);
    expect(store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 2 }))?.status).toBe(MatchStatus.CANCELLED);
  });
});

describe('MatchResultService on a week of games that form no bracket', () => {
  it('ranks no team on a week\'s result: both teams of the played game COMPLETE with no place, the teams still to play ACTIVE', async () => {
    const { service, event, bills, jets, chiefs, raiders, standingOf } = await week();

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    for (const team of [bills, jets]) {
      expect(standingOf(team.id)).toMatchObject({ position: null, displayPosition: null, status: ParticipantStandingStatus.COMPLETE });
    }
    for (const team of [chiefs, raiders]) {
      expect(standingOf(team.id)).toMatchObject({ position: null, displayPosition: null, status: ParticipantStandingStatus.ACTIVE });
    }
  });

  it('crowns no champion once every game of the week is played', async () => {
    const { service, event, bills, jets, chiefs, raiders, standingOf } = await week();

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 2 }, awayWins);

    expect([bills, jets, chiefs, raiders].map((team) => standingOf(team.id)?.position ?? null)).toEqual([null, null, null, null]);
  });

  it('records a tie (#792): the game COMPLETED with no winner and its level scores, both teams COMPLETE with no place', async () => {
    const { service, event, bills, jets, standingOf } = await week();

    const games = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: null, homeScore: 20, awayScore: 20 });

    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: null, homeScore: 20, awayScore: 20 });
    for (const team of [bills, jets]) {
      expect(standingOf(team.id)).toMatchObject({ position: null, status: ParticipantStandingStatus.COMPLETE });
    }
  });

  it('changes a tie to a win and back, since a week\'s game sends nobody on', async () => {
    const { service, event } = await week();
    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: null, homeScore: 20, awayScore: 20 });

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: MatchSide.HOME, homeScore: 23, awayScore: 20 });
    const games = await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSide: null, homeScore: 23, awayScore: 23 });

    expect(games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 1 }))).toMatchObject({ status: MatchStatus.COMPLETED, winnerSide: null, homeScore: 23, awayScore: 23 });
  });

  it.each([
    ['without its scores', { winnerSide: null, homeScore: null, awayScore: null }],
    ['with one score only', { winnerSide: null, homeScore: 20, awayScore: null }],
    ['with scores that are not level', { winnerSide: null, homeScore: 21, awayScore: 20 }],
  ])('refuses (422 MATCH_RESULT_INVALID) a tie %s and saves nothing', async (_label, input) => {
    const { service, event, store } = await week();

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, input)).rejects.toMatchObject({ code: 'MATCH_RESULT_INVALID' });
    expect(store.matchRows.every((match) => match.status === MatchStatus.SCHEDULED)).toBe(true);
  });

  it('marks a cancelled game\'s teams COMPLETE with no place, since their week is over', async () => {
    const { service, event, bills, jets, standingOf } = await week();

    await service.enterGameStatus(event.id, { roundNumber: 1, matchNumber: 1 });

    for (const team of [bills, jets]) {
      expect(standingOf(team.id)).toMatchObject({ position: null, displayPosition: null, status: ParticipantStandingStatus.COMPLETE });
    }
  });
});

describe('MatchResultService readying a reseeded round for its field sync (#3724)', () => {
  // Two first-round games (1 v 4, 2 v 3) whose slot reseeds, so the final is placed only by seed.
  function reseedingFinal({ fielded = true, reseeds = true, linked = false }: { fielded?: boolean; reseeds?: boolean; linked?: boolean } = {}) {
    const store = new InMemorySportEvents();
    const sportRow = store.addSport(Sport.FOOTBALL);
    // A UUID, as the field sync job's payload holds one.
    const event = store.addEvent({ id: '3724aaaa-0000-4000-8000-000000000001', sport: Sport.FOOTBALL, status: SportEventStatus.IN_PROGRESS, ...(fielded && { syncProviderCode: ProviderCode.BALLDONTLIE }) });
    const [one, two, three, four] = [1, 2, 3, 4].map((seed) => store.addToField(event.id, store.addParticipant(sportRow.id, `Seed ${String(seed)}`, { participantType: 'TEAM' }).id, { seedNumber: seed }));
    const slots = reseeds ? reseedingBracketRoundSlots(2, [1]) : bracketRoundSlots(2);
    const match = (key: number, roundNumber: number, matchNumber: number, home: string | null, away: string | null, advancesToSide: MatchSide | null = null) => legacyMatch({
      id: `m${String(key)}`, sportEventId: event.id, roundNumber, slot: slots[roundNumber - 1], matchNumber,
      homeSportEventParticipantId: home, awaySportEventParticipantId: away, isNeutralSite: false,
      scheduledDate: null, status: MatchStatus.SCHEDULED, winnerSide: null, homeScore: null, awayScore: null, homeShootoutScore: null, awayShootoutScore: null, ending: MatchEnding.PLAYED,
      advancesToMatchId: advancesToSide === null ? null : 'm3', advancesToSide, homeSpread: null, completedAt: null, periodScores: [],
      createdAt: AS_OF, updatedAt: AS_OF,
    });
    // A fixed bracket links each first-round winner into a side of the final.
    store.matchRows.push(match(1, 1, 1, one.id, four.id, linked ? MatchSide.HOME : null), match(2, 1, 2, two.id, three.id, linked ? MatchSide.AWAY : null), match(3, 2, 1, null, null));
    const domainEvents = new RecordingDomainEvents();
    const service = new HomeAwayResults({ domainEvents, sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), now: () => AS_OF });
    const ready = () => domainEvents.collected.filter((each) => each.type === DomainEventType.MATCHES_PLACEABLE);
    const placeOf = (key: number) => matchPlaceOf(expectDefined(store.matchRows.find((row) => row.id === `m${String(key)}`)));
    const matchOf = (key: number) => expectDefined(store.matchRows.find((row) => row.id === `m${String(key)}`));
    return { service, event, ready, placeOf, matchOf, one, two };
  }

  it('readies nothing once the round after holds both its teams', async () => {
    const { service, event, ready, placeOf, matchOf, one, two } = reseedingFinal();
    await service.recordResult(event.id, placeOf(1), homeWins);
    placeTeam(matchOf(3), MatchSide.HOME, one.id);
    placeTeam(matchOf(3), MatchSide.AWAY, two.id);

    await service.recordResult(event.id, placeOf(2), homeWins);

    expect(ready()).toEqual([]);
  });

  it('readies the round after once its last open match is final, not on the first of the round', async () => {
    const { service, event, ready, placeOf } = reseedingFinal();

    await service.recordResult(event.id, placeOf(1), homeWins);
    expect(ready()).toEqual([]);
    await service.recordResult(event.id, placeOf(2), homeWins);

    expect(ready()).toEqual([{ type: DomainEventType.MATCHES_PLACEABLE, sportEventId: event.id }]);
  });

  it('readies it again for a corrected winner, and not for the same result written again', async () => {
    const { service, event, ready, placeOf } = reseedingFinal();
    await service.recordResult(event.id, placeOf(1), homeWins);
    await service.recordResult(event.id, placeOf(2), homeWins);

    await service.recordResult(event.id, placeOf(2), homeWins);
    expect(ready()).toHaveLength(1);
    await service.recordResult(event.id, placeOf(2), awayWins);

    expect(ready()).toHaveLength(2);
  });

  it('readies a fixed bracket\'s final for its field sync once the result that sets its last open side is written, its Game holding no feed id (#3734)', async () => {
    const { service, event, ready, placeOf } = reseedingFinal({ reseeds: false, linked: true });

    await service.recordResult(event.id, placeOf(1), homeWins);
    expect(ready()).toEqual([]);
    await service.recordResult(event.id, placeOf(2), homeWins);

    expect(ready()).toEqual([{ type: DomainEventType.MATCHES_PLACEABLE, sportEventId: event.id }]);
  });

  it('readies nothing when the round after is not reseeded: its teams come by the bracket\'s links', async () => {
    const { service, event, ready, placeOf } = reseedingFinal({ reseeds: false });

    await service.recordResult(event.id, placeOf(1), homeWins);
    await service.recordResult(event.id, placeOf(2), homeWins);

    expect(ready()).toEqual([]);
  });

  it('readies nothing on an event no provider fields: a root admin places its round', async () => {
    const { service, event, ready, placeOf } = reseedingFinal({ fielded: false });

    await service.recordResult(event.id, placeOf(1), homeWins);
    await service.recordResult(event.id, placeOf(2), homeWins);

    expect(ready()).toEqual([]);
  });
});

describe('MatchResultService on a reseeded bracket', () => {
  // Seeds 1 and 2 on byes; the first-round games (3 v 6, 4 v 5) link nowhere, so the admin places
  // their winners into the second round by seed.
  // Matches are numbered in round order unless `finalFirst`, which numbers the final 1 and the
  // first round 3 and 4: nothing makes a bracket number its rounds in order.
  async function reseeded({ finalFirst = false }: { finalFirst?: boolean } = {}) {
    const store = new InMemorySportEvents();
    const sportRow = store.addSport(Sport.BASKETBALL);
    const event = store.addEvent({ sport: Sport.BASKETBALL, status: SportEventStatus.IN_PROGRESS });
    const [one, two, three, four, five, six] = [1, 2, 3, 4, 5, 6].map((seed) => {
      const team = store.addParticipant(sportRow.id, `Seed ${seed}`, { participantType: 'TEAM' });
      return store.addToField(event.id, team.id, { seedNumber: seed });
    });
    // Each match is named here by a key, its id `m<key>`; its place is its round and its number within the round (#2161).
    const match = (key: number, roundNumber: number, matchNumber: number, home: string | null, away: string | null, advancesTo: [string, MatchSide] | null) => (legacyMatch({
      id: `m${key}`, sportEventId: event.id, roundNumber, slot: bracketRoundSlots(3)[roundNumber - 1], matchNumber,
      homeSportEventParticipantId: home, awaySportEventParticipantId: away, isNeutralSite: false,
      scheduledDate: null, status: MatchStatus.SCHEDULED, winnerSide: null, homeScore: null, awayScore: null, homeShootoutScore: null, awayShootoutScore: null, ending: MatchEnding.PLAYED,
      advancesToMatchId: advancesTo?.[0] ?? null, advancesToSide: advancesTo?.[1] ?? null, homeSpread: null, completedAt: null, periodScores: [],
      createdAt: AS_OF, updatedAt: AS_OF,
    }));
    const [first, second, third, fourth, final] = finalFirst ? [3, 4, 5, 2, 1] : [1, 2, 3, 4, 5];
    store.matchRows.push(
      match(first, 1, 1, three.id, six.id, null),
      match(second, 1, 2, four.id, five.id, null),
      match(third, 2, 1, one.id, null, [`m${final}`, MatchSide.HOME]),
      match(fourth, 2, 2, two.id, null, [`m${final}`, MatchSide.AWAY]),
      match(final, 3, 1, null, null, null),
    );
    // Stored in key order, so with `finalFirst` the final's row comes first.
    store.matchRows.sort((left, right) => left.id.localeCompare(right.id));
    const service = new HomeAwayResults({ domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), now: () => AS_OF });
    const standingOf = (rowId: string) => store.standingRows.find((row) => row.sportEventParticipantId === rowId);
    const matchOf = (key: number) => expectMatch(store.matchRows.find((row) => row.id === `m${key}`));
    const placeOf = (key: number) => matchPlaceOf(matchOf(key));
    return { store, service, event, one, two, three, four, five, six, standingOf, matchOf, placeOf };
  }

  function expectMatch<T>(value: T | undefined): T {
    if (value === undefined) throw new Error('no such match');
    return value;
  }

  it('leaves a first-round winner unplaced but counts it into the next round, still alive', async () => {
    const { service, event, six, three, standingOf, matchOf, placeOf } = await reseeded();

    await service.recordResult(event.id, placeOf(1), awayWins);

    expect([homeAwayOf(matchOf(3)).awaySportEventParticipantId, homeAwayOf(matchOf(4)).awaySportEventParticipantId]).toEqual([null, null]);
    expect(standingOf(six.id)).toMatchObject({ status: ParticipantStandingStatus.ACTIVE });
    expect(standingOf(three.id)).toMatchObject({ status: ParticipantStandingStatus.ELIMINATED });
  });

  it('swaps the placed team when a first-round winner changes before the next round is played', async () => {
    const { service, event, three, six, matchOf, placeOf } = await reseeded();
    await service.recordResult(event.id, placeOf(1), awayWins);
    placeTeam(matchOf(3), MatchSide.AWAY, six.id);

    await service.recordResult(event.id, placeOf(1), homeWins);

    expect(homeAwayOf(matchOf(3)).awaySportEventParticipantId).toBe(three.id);
  });

  it('refuses (409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED) a new first-round winner once the match it was placed in has a result', async () => {
    const { service, event, six, matchOf, placeOf } = await reseeded();
    await service.recordResult(event.id, placeOf(1), awayWins);
    placeTeam(matchOf(3), MatchSide.AWAY, six.id);
    await service.recordResult(event.id, placeOf(3), homeWins);

    await expect(service.recordResult(event.id, placeOf(1), homeWins)).rejects.toMatchObject({ code: 'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED' });
  });

  it('refuses (409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED) a new first-round winner once its next-round game is played, even when the final\'s row is stored first', async () => {
    const { service, event, six, matchOf, placeOf } = await reseeded({ finalFirst: true });
    await service.recordResult(event.id, placeOf(3), awayWins);
    placeTeam(matchOf(5), MatchSide.AWAY, six.id);
    await service.recordResult(event.id, placeOf(5), awayWins);
    expect(homeAwayOf(matchOf(1)).homeSportEventParticipantId).toBe(six.id);

    await expect(service.recordResult(event.id, placeOf(3), homeWins)).rejects.toMatchObject({ code: 'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED' });
    expect([homeAwayOf(matchOf(5)).awaySportEventParticipantId, homeAwayOf(matchOf(1)).homeSportEventParticipantId]).toEqual([six.id, six.id]);
  });

  it('crowns the winner of the one match in the last round, not a first-round winner that links nowhere', async () => {
    const { service, event, one, two, six, five, standingOf, matchOf, placeOf } = await reseeded();
    await service.recordResult(event.id, placeOf(1), awayWins);
    await service.recordResult(event.id, placeOf(2), awayWins);
    placeTeam(matchOf(3), MatchSide.AWAY, six.id);
    placeTeam(matchOf(4), MatchSide.AWAY, five.id);
    await service.recordResult(event.id, placeOf(3), homeWins);
    await service.recordResult(event.id, placeOf(4), homeWins);

    await service.recordResult(event.id, placeOf(5), awayWins);

    expect(standingOf(two.id)).toMatchObject({ position: 1, status: ParticipantStandingStatus.COMPLETE });
    expect(standingOf(one.id)).toMatchObject({ position: 2, status: ParticipantStandingStatus.ELIMINATED });
    expect(standingOf(six.id)?.status).toBe(ParticipantStandingStatus.ELIMINATED);
  });
});

describe('MatchResultService on a bracket numbered within each round (#2161)', () => {
  it('advances a winner to the match its link names, round 2\'s match 2, not round 2\'s match 1, past a round whose first game is between two byes', async () => {
    const store = new InMemorySportEvents();
    const sportRow = store.addSport(Sport.BASKETBALL);
    const event = store.addEvent({ sport: Sport.BASKETBALL, status: SportEventStatus.IN_PROGRESS });
    const [one, two, three, five, six] = [1, 2, 3, 5, 6].map((seed) => store.addToField(event.id, store.addParticipant(sportRow.id, `Seed ${seed}`, { participantType: 'TEAM' }).id, { seedNumber: seed }));
    const match = (id: string, roundNumber: number, matchNumber: number, home: string | null, away: string | null, advancesTo: [string, MatchSide] | null) => (legacyMatch({
      id, sportEventId: event.id, roundNumber, slot: bracketRoundSlots(3)[roundNumber - 1], matchNumber,
      homeSportEventParticipantId: home, awaySportEventParticipantId: away, isNeutralSite: false,
      scheduledDate: null, status: MatchStatus.SCHEDULED, winnerSide: null, homeScore: null, awayScore: null, homeShootoutScore: null, awayShootoutScore: null, ending: MatchEnding.PLAYED,
      advancesToMatchId: advancesTo?.[0] ?? null, advancesToSide: advancesTo?.[1] ?? null, homeSpread: null, completedAt: null, periodScores: [],
      createdAt: AS_OF, updatedAt: AS_OF,
    }));
    // Round 1 is one play-in game; the 1 and 2 seeds' byes meet in round 2's match 1.
    store.matchRows.push(
      match('play-in', 1, 1, five.id, six.id, ['semi-2', MatchSide.AWAY]),
      match('semi-1', 2, 1, one.id, two.id, ['final', MatchSide.HOME]),
      match('semi-2', 2, 2, three.id, null, ['final', MatchSide.AWAY]),
      match('final', 3, 1, null, null, null),
    );
    const service = new HomeAwayResults({ domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), now: () => AS_OF });

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, awayWins);

    const byId = (id: string) => store.matchRows.find((row) => row.id === id);
    expect(homeAwayOf(expectDefined(byId('semi-2')))).toMatchObject({ homeSportEventParticipantId: three.id, awaySportEventParticipantId: six.id });
    expect(homeAwayOf(expectDefined(byId('semi-1')))).toMatchObject({ homeSportEventParticipantId: one.id, awaySportEventParticipantId: two.id });
  });
});

describe('MatchResultService — leaderboard rebuild (#1466)', () => {
  /**
   * The context's store, with a service whose results step (#3113) writes the event's new results
   * version and its live standings job to the store, after each write's own jobs.
   */
  function withResultsStep(store: InMemorySportEvents) {
    const domainEvents = new RecordingDomainEvents();
    const service = new HomeAwayResults({ sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), domainEvents, eventResults: testEventResults(domainEvents, store.sportEventRepo()), now: () => AS_OF });
    return { service, domainEvents };
  }

  it('writes the game\'s settling job with a fed result and leaves its live standings job and new results version to the batch\'s derivation, waking the runner once the result is written (#3113)', async () => {
    const { store, event } = await setup();
    const { service, domainEvents } = withResultsStep(store);

    await service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);

    expect(store.backgroundJobs).toEqual([settleGameJob(event.id, 'match-1', FED)]);
    expect(domainEvents.changedSportEventIds).toEqual([]);
  });

  it('writes the settling job with a fed result, and the live standings job too with a cancelled game', async () => {
    const context = await setup();
    const { service, domainEvents } = withResultsStep(context.store);
    await service.recordResult(context.event.id, { roundNumber: 1, matchNumber: 1 }, homeWins);
    const games = await week();
    const weekly = withResultsStep(games.store);
    await weekly.service.enterGameStatus(games.event.id, { roundNumber: 1, matchNumber: 1 });

    // The result and the cancellation decide their games, so each also settles the game's squares contests.
    expect(context.store.backgroundJobs).toEqual([settleGameJob(context.event.id, 'match-1', FED)]);
    expect(domainEvents.changedSportEventIds).toEqual([]);
    // The event pages' clear for the cancellation is the derivations' to say (GAMES_CANCELLED, #3913), not the writer's.
    expect(games.store.backgroundJobs).toEqual([settleGameJob(games.event.id, 'game-1', ADMIN), remindersRecheckJob(games.event.id, ADMIN), eventLiveStandingsJob(games.event.id, ADMIN)]);
    expect(weekly.domainEvents.changedSportEventIds).toEqual([games.event.id]);
  });

  it('writes the live standings job with a quarter score saved', async () => {
    const { store, event } = await setup({ sport: Sport.FOOTBALL });
    const { service, domainEvents } = withResultsStep(store);

    await service.saveSideLine(event.id, { roundNumber: 1, matchNumber: 1 }, MatchSide.HOME, { periods: [7] });

    expect(store.backgroundJobs).toEqual([ eventLiveStandingsJob(event.id, ADMIN)]);
    expect(domainEvents.changedSportEventIds).toEqual([event.id]);
  });

  it('hands out no rebuild and wakes no runner when the result write fails: the results step comes after the write (#3113)', async () => {
    const { store, event } = await setup();
    const matches = { ...store.matchRepo(), applyResults: () => Promise.reject(new Error('result write failed')) };
    const domainEvents = new RecordingDomainEvents();
    const service = new HomeAwayResults({ sportEvents: store.sportEventRepo(), matches, domainEvents, now: () => AS_OF });

    await expect(service.recordResult(event.id, { roundNumber: 1, matchNumber: 1 }, homeWins)).rejects.toThrow('result write failed');
    expect(domainEvents.handedOutSportEventIds).toEqual([]);
    expect(domainEvents.changedSportEventIds).toEqual([]);
  });
});

describe('MatchResultService on matches missing a Game or a side (#2046)', () => {
  /** The week with its first game's Game 1 taken away, and the service by side number. */
  async function weekWithoutGameOne() {
    const setUp = await week();
    const first = expectDefined(setUp.store.matchRows.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 })));
    first.games = [];
    const bySide = resultService({ ...NO_SETTLED_SLOTS, domainEvents: testDomainEvents(), sportEvents: setUp.store.sportEventRepo(), matches: setUp.store.matchRepo(), games: setUp.store.gameRepo(), now: () => AS_OF });
    return { ...setUp, first, bySide };
  }

  it('completes a match with no Game 1 with its winner, writing no Game\'s scores', async () => {
    const { event, bySide } = await weekWithoutGameOne();

    const after = await recordFinal(bySide, event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSideNumber: 2, sides: [{ sideNumber: 1, score: 7 }, { sideNumber: 2, score: 14 }] }, FED_FACTS);

    const first = expectDefined(after.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 })));
    expect([first.status, first.sides.map((side) => side.outcome), first.games]).toEqual([MatchStatus.COMPLETED, [MatchSideOutcome.LOST, MatchSideOutcome.WON], []]);
  });

  it('leaves a side\'s Game 1 score as it was when a walkover names no side\'s score', async () => {
    const { store, event } = await week();
    const bySide = resultService({ ...NO_SETTLED_SLOTS, domainEvents: testDomainEvents(), sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games: store.gameRepo(), now: () => AS_OF });

    const after = await recordFinal(bySide, event.id, { roundNumber: 1, matchNumber: 1 }, { winnerSideNumber: 2, sides: [], ending: MatchEnding.WALKOVER }, FED_FACTS);

    const first = expectDefined(after.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 1 })));
    expect([first.ending, first.games[0]?.sideResults.map((result) => result.score)]).toEqual([MatchEnding.WALKOVER, [null, null]]);
  });

  it('refuses a winner that is not one of the match\'s sides', () => {
    expect(describeScoreProblem({ winnerSideNumber: 3, sides: [{ sideNumber: 1, score: 1 }, { sideNumber: 2, score: 0 }] }, { inBracket: true, canEndTied: false }))
      .toBe('the winner must be one of the match\'s sides');
  });

  it('gives a week\'s side with no team yet no standing, and its other side one', () => {
    const match = legacyMatch({ id: 'm', homeSportEventParticipantId: 'home-team', status: MatchStatus.SCHEDULED });

    expect(gameStandings([match], AS_OF).map((row) => [row.sportEventParticipantId, row.status])).toEqual([['home-team', ParticipantStandingStatus.ACTIVE]]);
  });

  it('keeps a team ACTIVE in a week until every game it plays is played or cancelled, with one standing row for it (#3265)', () => {
    const played = legacyMatch({ id: 'm1', matchNumber: 1, homeSportEventParticipantId: 'busy', awaySportEventParticipantId: 'rested', status: MatchStatus.COMPLETED });
    const cancelled = legacyMatch({ id: 'm2', matchNumber: 2, homeSportEventParticipantId: 'other', awaySportEventParticipantId: 'busy', status: MatchStatus.CANCELLED });
    const toPlay = legacyMatch({ id: 'm3', matchNumber: 3, homeSportEventParticipantId: 'busy', awaySportEventParticipantId: 'other', status: MatchStatus.SCHEDULED });
    const statuses = (matches: ReturnType<typeof legacyMatch>[]) => gameStandings(matches, AS_OF).map((row) => [row.sportEventParticipantId, row.status]).sort(([left], [right]) => left.localeCompare(right));

    // One row per team: a row per game would leave the busy team's standing to whichever is written last.
    expect(statuses([toPlay, played, cancelled])).toEqual([
      ['busy', ParticipantStandingStatus.ACTIVE], ['other', ParticipantStandingStatus.ACTIVE], ['rested', ParticipantStandingStatus.COMPLETE],
    ]);
    expect(statuses([played, cancelled])).toEqual([
      ['busy', ParticipantStandingStatus.COMPLETE], ['other', ParticipantStandingStatus.COMPLETE], ['rested', ParticipantStandingStatus.COMPLETE],
    ]);
  });
});

describe('MatchResultService one side\'s whole set of period scores (#3281)', () => {
  const QUARTER_ONE = [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }];
  const FIRST_GAME = { roundNumber: 1, matchNumber: 1 };

  /** The week's first game, with a result service whose settled-slot step is recorded. */
  async function weekWithSettledSlots() {
    const { store, service: homeAway, event } = await week();
    const matches = store.matchRepo();
    const saveGamePeriodScores = jest.spyOn(matches, 'saveGamePeriodScores');
    const raised: unknown[][] = [];
    const settlement = gameSettlement();
    const service = resultService({
      sportEvents: store.sportEventRepo(),
      matches,
      games: store.gameRepo(),
      domainEvents: settlement.domainEvents,
      now: () => AS_OF,
      settledSlots: {
        raiseIfSettled: (...args) => {
          raised.push(args);
          return Promise.resolve();
        },
        raiseEachIfSettled: (changes) => {
          raised.push(...changes.map((change) => [change.sportEventId, change.seasonSlotIds, change.changedGames]));
          return Promise.resolve();
        },
      },
    });
    const [match] = await matches.findResultsBySportEvent(event.id);
    const game = expectDefined(match.games.at(0));
    return { store, event, homeAway, service, matches, match, game, saveGamePeriodScores, raised, settlement };
  }

  it('refuses (422 SPORT_EVENT_NOT_BRACKET) a side\'s line for an event played as a field, saving nothing', async () => {
    const { event, service, game, saveGamePeriodScores } = await weekWithSettledSlots();
    event.slotDefinitions = event.slotDefinitions.map((definition) => ({ ...definition, matchFormat: MatchFormat.FIELD }));

    await expect(service.saveSideLine(event.id, game.id, 1, { periodScores: QUARTER_ONE }, ADMIN_SOURCE)).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_BRACKET' });
    expect(saveGamePeriodScores).not.toHaveBeenCalled();
  });

  it('saves the same side\'s periods again with nothing after them: no decided Game and no new results version (#3113)', async () => {
    const { event, service, game, settlement } = await weekWithSettledSlots();
    await service.saveSidePeriodScores(event.id, game.id, 2, QUARTER_ONE, ADMIN_SOURCE);
    const before = settlement.domainEvents.collected.length;

    await service.saveSidePeriodScores(event.id, game.id, 2, QUARTER_ONE, ADMIN_SOURCE);

    expect(settlement.domainEvents.collected.slice(before)).toEqual([]);
  });

  it('writes only the side named while the game is played, raising nothing about a settled slot and saying the event\'s results changed', async () => {
    const { event, service, match, game, saveGamePeriodScores, raised, settlement } = await weekWithSettledSlots();

    await service.saveSidePeriodScores(event.id, game.id, 2, QUARTER_ONE, ADMIN_SOURCE);

    expect(saveGamePeriodScores).toHaveBeenCalledWith({ sportEventRoundMatchId: match.id, gameId: game.id, sides: [{ sideNumber: 2, periodScores: QUARTER_ONE }], source: ADMIN_SOURCE }, expect.any(Array));
    expect(raised).toEqual([]);
    expect(settlement.domainEvents.collected).toEqual([{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: event.id }]);
  });

  it('clears a side with an empty set on a decided game, first raising its changed Game for the settled-slot step and then saying the Game is decided again', async () => {
    const { event, homeAway, service, match, game, saveGamePeriodScores, raised, settlement } = await weekWithSettledSlots();
    await service.saveSidePeriodScores(event.id, game.id, 1, QUARTER_ONE, ADMIN_SOURCE);
    await homeAway.recordResult(event.id, FIRST_GAME, { winnerSide: MatchSide.HOME, homeScore: 24, awayScore: 10 });

    await service.saveSidePeriodScores(event.id, game.id, 1, [], ADMIN_SOURCE);

    expect(raised).toEqual([[event.id, [], [{ id: game.id, seasonSlotId: match.slot.seasonSlotId }]]]);
    expect(saveGamePeriodScores).toHaveBeenCalledWith({ sportEventRoundMatchId: match.id, gameId: game.id, sides: [{ sideNumber: 1, periodScores: [] }], source: ADMIN_SOURCE }, expect.any(Array));
    expect(settlement.decided(event.id, match.id)).toHaveLength(1);
    expect(settlement.domainEvents.collected.filter((each) => each.type === DomainEventType.MATCH_GAME_DECIDED)).toEqual([
      { type: DomainEventType.MATCH_GAME_DECIDED, sportEventId: event.id, sportEventRoundMatchGameId: game.id, decidedAt: AS_OF },
    ]);
  });

  it('refuses a Game of another event with 404 BRACKET_MATCH_NOT_FOUND, for its line, its final and its periods, writing nothing', async () => {
    const { store, service, game, saveGamePeriodScores } = await weekWithSettledSlots();
    const other = store.addEvent({ sport: Sport.FOOTBALL, status: SportEventStatus.IN_PROGRESS });
    const refused = { code: 'BRACKET_MATCH_NOT_FOUND' };

    await expect(service.saveSidePeriodScores(other.id, game.id, 1, QUARTER_ONE, ADMIN_SOURCE)).rejects.toMatchObject(refused);
    await expect(service.saveSideFinal(other.id, game.id, 1, { score: 7, shootoutScore: null }, ADMIN_SOURCE)).rejects.toMatchObject(refused);
    await expect(service.saveSideLine(other.id, game.id, 1, { periodScores: QUARTER_ONE }, ADMIN_SOURCE)).rejects.toMatchObject(refused);
    expect(saveGamePeriodScores).not.toHaveBeenCalled();
  });

  it('refuses a Game the event does not hold with 404 BRACKET_MATCH_NOT_FOUND, writing nothing', async () => {
    const { event, service, saveGamePeriodScores } = await weekWithSettledSlots();

    await expect(service.saveSidePeriodScores(event.id, 'no-such-game', 1, QUARTER_ONE, ADMIN_SOURCE)).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
    expect(saveGamePeriodScores).not.toHaveBeenCalled();
  });

  it('names what a side\'s period scores change of settled play only for a decided Game: its Game in its own slot, and nothing while it is played', async () => {
    const played = await weekWithSettledSlots();
    const decided = await weekWithSettledSlots();
    await decided.homeAway.recordResult(decided.event.id, FIRST_GAME, { winnerSide: MatchSide.HOME, homeScore: 24, awayScore: 10 });
    const decidedMatch = expectDefined((await decided.matches.findResultsBySportEvent(decided.event.id)).find((each) => each.id === decided.match.id));

    expect(sidePeriodScoresChangeOf(played.match, played.game)).toBeNull();
    expect(sidePeriodScoresChangeOf(decidedMatch, expectDefined(decidedMatch.games.at(0)))).toEqual({ sportEventId: decided.event.id, seasonSlotIds: [], changedGames: [{ id: decided.game.id, seasonSlotId: decided.match.slot.seasonSlotId }] });
  });

  it('names what a side\'s final changes of settled play only once its single game is decided, naming the game\'s slot, and nothing while it is played (#3284)', async () => {
    const played = await weekWithSettledSlots();
    const decided = await weekWithSettledSlots();
    await decided.homeAway.recordResult(decided.event.id, FIRST_GAME, { winnerSide: MatchSide.HOME, homeScore: 24, awayScore: 10 });
    const decidedMatch = expectDefined((await decided.matches.findResultsBySportEvent(decided.event.id)).find((each) => each.id === decided.match.id));

    expect(sideFinalChangeOf(played.match, played.game, [])).toBeNull();
    expect(sideFinalChangeOf(decidedMatch, expectDefined(decidedMatch.games.at(0)), [])).toEqual({ sportEventId: decided.event.id, seasonSlotIds: [decided.match.slot.seasonSlotId], changedGames: [{ id: decided.game.id, seasonSlotId: decided.match.slot.seasonSlotId }] });
  });

  it('names what a side\'s final in a series changes only once that Game is decided, naming the Game alone (#3284)', async () => {
    const { event, match, game } = await weekWithSettledSlots();
    const series = { ...match, slot: { ...match.slot, seriesFormat: SeriesFormat.BEST_OF, seriesGames: 7 } };

    expect(sideFinalChangeOf(series, game, [])).toBeNull();
    expect(sideFinalChangeOf(series, { ...game, status: MatchStatus.COMPLETED }, [])).toEqual({ sportEventId: event.id, seasonSlotIds: [], changedGames: [expect.objectContaining({ id: game.id })] });
  });

  it('refuses periods its Game does not keep with 422 MATCH_PERIOD_INVALID, writing nothing: a shoot-out among them, a period sent twice, a slot with no periods, or a walkover (#3284)', async () => {
    const { store, event, service, match, game, saveGamePeriodScores } = await weekWithSettledSlots();
    const line = (periodScores: GamePeriodScore[]) => service.saveSideLine(event.id, game.id, 1, { periodScores }, ADMIN_SOURCE);
    const refused = { code: 'MATCH_PERIOD_INVALID' };

    await expect(line([{ kind: PeriodKind.SHOOTOUT, periodNumber: 1, score: 4 }])).rejects.toMatchObject(refused);
    await expect(line([...QUARTER_ONE, ...QUARTER_ONE])).rejects.toMatchObject(refused);
    const row = expectDefined(store.matchRows.find((each) => each.id === match.id));
    row.status = MatchStatus.COMPLETED;
    row.ending = MatchEnding.WALKOVER;
    await expect(line(QUARTER_ONE)).rejects.toThrow(/walkover/);
    row.slot = { ...row.slot, periods: null };
    await expect(line(QUARTER_ONE)).rejects.toThrow(/keeps no score by period/);
    expect(saveGamePeriodScores).not.toHaveBeenCalled();
  });

  it('clears a side\'s final with none through the Game\'s score write, its status kept (#3284)', async () => {
    const { store, event, game } = await weekWithSettledSlots();
    const written: unknown[] = [];
    const games: MatchResultServiceDeps['games'] = { ...NO_GAME_SCORE_WRITES, applySync: (sync) => { written.push(sync.scores.map((score) => score.sides.map((side) => [side.sideNumber, side.score]))); return Promise.resolve(); } };
    const clearing = resultService({ ...NO_SETTLED_SLOTS, sportEvents: store.sportEventRepo(), matches: store.matchRepo(), games, domainEvents: testDomainEvents(), now: () => AS_OF });

    await clearing.saveSideFinal(event.id, game.id, 1, null, ADMIN_SOURCE);

    expect(written).toEqual([[[[1, null], [2, null]]]]);
  });

  it('raises a decided series Game\'s changed final for its settled slot and decides it again, written as the Game\'s score (#3284)', async () => {
    const { store, event, service, match, game, raised, settlement } = await weekWithSettledSlots();
    const row = expectDefined(store.matchRows.find((each) => each.id === match.id));
    row.slot = { ...row.slot, seriesFormat: SeriesFormat.BEST_OF, seriesGames: 7 };
    row.games = row.games.map((each) => (each.id === game.id ? { ...each, status: MatchStatus.COMPLETED } : each));

    await service.saveSideFinal(event.id, game.id, 1, { score: 3, shootoutScore: null }, ADMIN_SOURCE);

    expect(raised).toEqual([[event.id, [], [expect.objectContaining({ id: game.id })]]]);
    expect(settlement.domainEvents.collected.filter((each) => each.type === DomainEventType.MATCH_GAME_DECIDED)).toHaveLength(1);
  });

  describe('a series Game\'s final, which counts the series again (#3284 F5)', () => {
    /**
     * The week's first game as a best of seven: Games 1 to `played` completed, side 1 winning each Game
     * `oneWins` names and side 2 the rest, the match's status as given. Game writes are recorded,
     * not stored, so the count reads the Games as the correction leaves them, not as written.
     */
    async function series(oneWins: readonly number[], status: MatchStatus, winner: number | null = null, played = 4) {
      const { store, event, match, game } = await weekWithSettledSlots();
      const row = expectDefined(store.matchRows.find((each) => each.id === match.id));
      row.slot = { ...row.slot, seriesFormat: SeriesFormat.BEST_OF, seriesGames: 7 };
      row.status = status;
      row.sides = row.sides.map((side) => ({ ...side, outcome: winner === null ? MatchSideOutcome.PENDING : side.sideNumber === winner ? MatchSideOutcome.WON : MatchSideOutcome.LOST }));
      row.games = Array.from({ length: played }, (_, index) => index + 1).map((gameNumber) => ({
        ...game, id: `series-game-${String(gameNumber)}`, gameNumber, status: MatchStatus.COMPLETED,
        sideResults: game.sideResults.map((result) => ({ ...result, score: (result.sideNumber === 1) === oneWins.includes(gameNumber) ? 90 : 80 })),
      }));
      const written: unknown[] = [];
      const games: MatchResultServiceDeps['games'] = { ...NO_GAME_SCORE_WRITES, applySync: (sync) => { written.push(sync.scores.map((score) => score.id)); return Promise.resolve(); } };
      const matches = store.matchRepo();
      const applyResult = jest.spyOn(matches, 'applyResults');
      const raiseIfSettled = jest.fn(async (_sportEventId: string, _seasonSlotIds: Iterable<string>, _changedGames?: unknown) => undefined);
      const settledSlots = { ...NO_SETTLED_SLOTS.settledSlots, raiseIfSettled };
      const service = resultService({ settledSlots, derivations: recordingDerivations(), sportEvents: store.sportEventRepo(), matches, games, domainEvents: testDomainEvents(), now: () => AS_OF });
      return { event, match, matches, row, service, written, applyResult, raiseIfSettled };
    }

    it('writes the Game\'s score and then the series\' result where the corrected Game decides it: four wins from its Games', async () => {
      const { event, service, written, applyResult } = await series([1, 2, 3], MatchStatus.IN_PROGRESS);

      await service.saveSideFinal(event.id, 'series-game-4', 1, { score: 95, shootoutScore: null }, ADMIN_SOURCE);

      expect(written).toEqual([['series-game-4']]);
      expect(applyResult).toHaveBeenCalledTimes(1);
      expect(applyResult.mock.calls[0]?.[0]).toMatchObject({ results: [{ status: MatchStatus.COMPLETED, outcomes: [{ sideNumber: 1, outcome: MatchSideOutcome.WON }, { sideNumber: 2, outcome: MatchSideOutcome.LOST }] }] });
    });

    it('writes only the Game\'s score where the series keeps its winner, or is still on after the correction', async () => {
      const kept = await series([1, 2, 3, 4], MatchStatus.COMPLETED, 1);
      const stillOn = await series([1, 2], MatchStatus.IN_PROGRESS);

      await kept.service.saveSideFinal(kept.event.id, 'series-game-4', 1, { score: 99, shootoutScore: null }, ADMIN_SOURCE);
      await stillOn.service.saveSideFinal(stillOn.event.id, 'series-game-3', 1, { score: 95, shootoutScore: null }, ADMIN_SOURCE);

      expect([kept.written, stillOn.written]).toEqual([[['series-game-4']], [['series-game-3']]]);
      expect([kept.applyResult, stillOn.applyResult].map((spy) => spy.mock.calls.length)).toEqual([0, 0]);
    });

    it('says the slot\'s settled contests may change when the last Game of the series their tiebreakers were measured against is corrected with the same winner, and not for an earlier Game', async () => {
      const { event, row, service, raiseIfSettled } = await series([1, 2, 3, 4], MatchStatus.COMPLETED, 1);
      row.slot = { ...row.slot, seriesFormat: SeriesFormat.BEST_OF, tiebreakerMatchId: row.id };
      const { seasonSlotId } = row.slot;

      await service.saveSideFinal(event.id, 'series-game-4', 1, { score: 99, shootoutScore: null }, ADMIN_SOURCE);
      await service.saveSideFinal(event.id, 'series-game-3', 1, { score: 99, shootoutScore: null }, ADMIN_SOURCE);

      expect(raiseIfSettled.mock.calls).toEqual([
        [event.id, [seasonSlotId], [{ id: 'series-game-4', seasonSlotId }]],
        [event.id, [], [{ id: 'series-game-3', seasonSlotId }]],
      ]);
    });

    it('refuses 409 SERIES_RESULT_REOPENS a correction leaving a decided series with no winner, and 422 MATCH_RESULT_INVALID one giving a side more wins than the series takes, writing nothing', async () => {
      const reopened = await series([1, 2, 3, 4], MatchStatus.COMPLETED, 1);
      // 4-1 with side 2's win in Game 2: turning it gives side 1 a fifth win.
      const tooMany = await series([1, 3, 4, 5], MatchStatus.COMPLETED, 1, 5);

      await expect(reopened.service.saveSideFinal(reopened.event.id, 'series-game-4', 1, { score: 70, shootoutScore: null }, ADMIN_SOURCE)).rejects.toMatchObject({ code: 'SERIES_RESULT_REOPENS' });
      await expect(tooMany.service.saveSideFinal(tooMany.event.id, 'series-game-2', 1, { score: 95, shootoutScore: null }, ADMIN_SOURCE)).rejects.toMatchObject({ code: 'MATCH_RESULT_INVALID' });
      expect([reopened.written, reopened.applyResult.mock.calls.length, tooMany.written, tooMany.applyResult.mock.calls.length]).toEqual([[], 0, [], 0]);
    });

    it('fails loudly, writing nothing, when the series the Game belongs to is not there to count again', async () => {
      const { event, match, matches, service, written, applyResult } = await series([1, 2, 3], MatchStatus.IN_PROGRESS);
      jest.spyOn(matches, 'findMatchResults').mockResolvedValue(null);

      await expect(service.saveSideFinal(event.id, 'series-game-4', 1, { score: 95, shootoutScore: null }, ADMIN_SOURCE)).rejects.toThrow(`Match ${match.id} was not found, though one of its Games was read.`);
      expect([written, applyResult.mock.calls.length]).toEqual([[], 0]);
    });
  });

  it('refuses a side\'s line for a Game the event does not hold, or a side its match does not have, with 404 BRACKET_MATCH_NOT_FOUND, writing nothing (#3284)', async () => {
    const { event, service, game, saveGamePeriodScores } = await weekWithSettledSlots();

    await expect(service.saveSideLine(event.id, 'no-such-game', 1, { periodScores: QUARTER_ONE }, ADMIN_SOURCE)).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
    await expect(service.saveSideLine(event.id, game.id, 3, { periodScores: QUARTER_ONE }, ADMIN_SOURCE)).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
    expect(saveGamePeriodScores).not.toHaveBeenCalled();
  });
});
