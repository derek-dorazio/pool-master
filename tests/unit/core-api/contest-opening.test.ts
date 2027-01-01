/**
 * Whether Create contest would take a setup on an event now (#1007), as the event pages ask it:
 * open, not yet (unreleased, no field, a bracket's teams unknown), or closed (past the setup's
 * cutoff).
 */
import { sportEventSlots, sportPlay } from '../../support/sport-play';
import { knockoutScoring, PICK_EM_ATS_SCORING, PICK_EM_SCORING } from '../../support/scoring-fixtures';
import { ContestOpening, ContestOpeningReason, ContestType, ScoringDefinition, SeasonSlotStatus, SportEventStatus, Sport, TierSetKind } from '@poolmaster/shared/domain';
import {
  contestOpening,
  eventContestOpenings,
  eventOpening,
  type ContestOpeningReader,
  type ContestOpeningSetup,
  type EventContestOpening,
  type EventOpeningFacts,
  type OpeningSlot,
} from '../../../packages/core-api/src/modules/contest-management/contest-opening';
import type { ContestCreateSportEventState } from '../../../packages/core-api/src/modules/contest-management/service';
import { gamesOnEverySlot } from '../../support/event-games';
import { typeDefinitionOf, withTypeDefinition } from '../../support/contest-type-definitions';

const NOW = new Date('2027-01-10T12:00:00.000Z');
const LATER = new Date('2027-01-24T20:00:00.000Z');
const EARLIER = new Date('2027-01-09T18:00:00.000Z');

function event(overrides: Partial<ContestCreateSportEventState> = {}): ContestCreateSportEventState {
  return {
    id: 'event-1',
    name: 'Wild Card Round',
    weekName: null,
    status: SportEventStatus.SCHEDULED,
    startDate: LATER,
    sport: Sport.FOOTBALL,
    sportLeagueId: 'league-1',
    sportLeagueSeasonId: 'season-2027',
    championshipYear: 2027,
    playsMatches: true,
    participantCount: 14,
    slotDefinitionIds: [],
    ...sportPlay(overrides.sport ?? Sport.FOOTBALL),
    ...overrides,
  };
}

function reader(sportEvent: ContestCreateSportEventState | null, options: {
  bracketProblem?: string | null;
  /** Why the event plays no knockout round; null (it plays one) by default. */
  knockoutProblem?: string | null;
  squaresKickoff?: Date | null;
  /** Whether every team of the asked Season slot is known; true by default. */
  slotFieldDecided?: boolean;
  /** Whether the asked slot holds its player tier set; true by default. */
  playerSetBuilt?: boolean;
  /** Whether the set a budget contest picks from is priced; true by default. */
  priced?: boolean;
  /** The event's Season slots; none by default. */
  slots?: readonly OpeningSlot[];
  /** The event's games, as the week-by-week checks count them; one game with its spread by default. */
  games?: { games: number; withoutSpread?: number };
} = {}): ContestOpeningReader {
  return {
    findById: jest.fn().mockResolvedValue(sportEvent),
    findSlots: jest.fn().mockResolvedValue(new Map(sportEvent === null ? [] : [[sportEvent.id, options.slots ?? []]])),
    findBracketProblems: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, options.bracketProblem ?? null]))),
    findKnockoutProblems: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, options.knockoutProblem ?? null]))),
    countEventGames: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, gamesOnEverySlot(options.games ?? { games: 1 })]))),
    isSlotFieldDecided: jest.fn().mockResolvedValue(options.slotFieldDecided ?? true),
    isPlayerSetBuilt: jest.fn().mockResolvedValue(options.playerSetBuilt ?? true),
    areSetsPriced: jest.fn(async (asks: readonly unknown[]) => asks.map(() => options.priced ?? true)),
    nextSquaresLock: jest.fn().mockResolvedValue(options.squaresKickoff === undefined ? LATER : options.squaresKickoff),
  };
}

/** A Season slot of the event: a play-in under way, or a later round still to start. */
function slot(id: string, status: SeasonSlotStatus, locksAt: Date | null): OpeningSlot {
  return { id, status, locksAt };
}
const PLAY_IN_UNDER_WAY = slot('play-in-2027', SeasonSlotStatus.IN_PROGRESS, EARLIER);
const FIRST_ROUND_AHEAD = slot('round-of-64-2027', SeasonSlotStatus.SCHEDULED, LATER);
const FIRST_ROUND_UNDER_WAY = slot('round-of-64-2027', SeasonSlotStatus.IN_PROGRESS, EARLIER);
const AT_FIRST_ROUND = { startSlot: { seasonSlotId: 'round-of-64-2027', slotDefinitionId: 'round-of-64' } };

/** A coverage the counted games are stated on; the games of these tests are on every slot (`gamesOnEverySlot`). */
const EVERY_ROUND = { slotDefinitionIds: ['every-round'] };

/** A scoring that asks nothing of the event's rounds: anything but knockout round points. */
const NOT_BY_ROUNDS = PICK_EM_SCORING;
/** Knockout round points with no win scored before the knockout rounds: asks for a knockout round. */
const BY_ROUNDS = knockoutScoring({ pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 });
const TIERED = withTypeDefinition({ contestType: ContestType.TIERED, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS });
const BRACKET = withTypeDefinition({ contestType: ContestType.BRACKET, coverage: EVERY_ROUND, scoring: BY_ROUNDS });
const SQUARES = withTypeDefinition({ contestType: ContestType.SQUARES, coverage: EVERY_ROUND, scoring: { scoringDefinition: ScoringDefinition.SQUARES_PERIOD_WIN } });

describe('contestOpening', () => {
  it('is OPEN for a released event with its field loaded that has not started', async () => {
    expect((await contestOpening(reader(event()), 'event-1', TIERED, NOW)).opening).toBe(ContestOpening.OPEN);
  });

  it('is NOT_YET for an event still in DRAFT, so its card shows when it opens', async () => {
    expect((await contestOpening(reader(event({ status: SportEventStatus.DRAFT })), 'event-1', TIERED, NOW)).opening).toBe(ContestOpening.NOT_YET);
  });

  it('is NOT_YET for a released event whose field has not loaded', async () => {
    expect((await contestOpening(reader(event({ participantCount: 0 })), 'event-1', TIERED, NOW)).opening).toBe(ContestOpening.NOT_YET);
  });

  it('is CLOSED for an event that has started, even unreleased, so the page leaves the offer out', async () => {
    expect((await contestOpening(reader(event({ startDate: EARLIER })), 'event-1', TIERED, NOW)).opening).toBe(ContestOpening.CLOSED);
    expect((await contestOpening(reader(event({ status: SportEventStatus.DRAFT, startDate: EARLIER })), 'event-1', TIERED, NOW)).opening).toBe(ContestOpening.CLOSED);
  });

  it('is NOT_YET with GAMES_NOT_SET for a survivor or pick\'em on a released event with its field and no games, as Create contest refuses it, and OPEN once its games are stated', async () => {
    for (const contestType of [ContestType.SURVIVOR, ContestType.PICK_EM]) {
      const setup = withTypeDefinition({ contestType, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS });
      expect(await contestOpening(reader(event(), { games: { games: 0 } }), 'event-1', setup, NOW)).toMatchObject({ opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.GAMES_NOT_SET });
      expect((await contestOpening(reader(event()), 'event-1', setup, NOW)).opening).toBe(ContestOpening.OPEN);
    }
  });

  it('is NOT_YET with SPREADS_NOT_SET for a pick\'em against the spread while a game has no spread, and leaves a straight-up pick\'em and a tiered contest open', async () => {
    const missingSpread = reader(event(), { games: { games: 3, withoutSpread: 1 } });
    expect(await contestOpening(missingSpread, 'event-1', withTypeDefinition({ contestType: ContestType.PICK_EM, coverage: EVERY_ROUND, scoring: PICK_EM_ATS_SCORING }), NOW)).toMatchObject({ opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.SPREADS_NOT_SET });
    expect((await contestOpening(missingSpread, 'event-1', withTypeDefinition({ contestType: ContestType.PICK_EM, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS }), NOW)).opening).toBe(ContestOpening.OPEN);
    const noGames = reader(event(), { games: { games: 0 } });
    expect((await contestOpening(noGames, 'event-1', TIERED, NOW)).opening).toBe(ContestOpening.OPEN);
    expect(noGames.countEventGames).not.toHaveBeenCalled();
  });

  it('is NOT_YET with FIELD_NOT_PRICED for a budget contest whose set has no prices, as Create contest refuses it, asked by the slots its template lists, and leaves a tiered contest open without asking', async () => {
    const budget = withTypeDefinition({ contestType: ContestType.BUDGET_PICK, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS });
    const unpriced = reader(event(), { priced: false });
    expect(await contestOpening(unpriced, 'event-1', budget, NOW)).toEqual({ opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.FIELD_NOT_PRICED, closesAt: null });
    expect(unpriced.areSetsPriced).toHaveBeenCalledWith([{ sportEventId: 'event-1', coveredSlotDefinitionIds: ['every-round'] }]);
    expect((await contestOpening(reader(event()), 'event-1', budget, NOW)).opening).toBe(ContestOpening.OPEN);
    const tiered = reader(event(), { priced: false });
    expect((await contestOpening(tiered, 'event-1', TIERED, NOW)).opening).toBe(ContestOpening.OPEN);
    expect(tiered.areSetsPriced).not.toHaveBeenCalled();
  });

  it('is CLOSED for a setup scored by knockout rounds on an event that plays no knockout round, which Create contest refuses, and OPEN on one that plays one', async () => {
    const byRounds = withTypeDefinition({ contestType: ContestType.RANDOM_DRAW, coverage: EVERY_ROUND, scoring: BY_ROUNDS });
    expect(await contestOpening(reader(event(), { knockoutProblem: 'it plays no knockout round' }), 'event-1', byRounds, NOW))
      .toEqual({ opening: ContestOpening.CLOSED, reason: null, closesAt: null });
    expect((await contestOpening(reader(event()), 'event-1', byRounds, NOW)).opening).toBe(ContestOpening.OPEN);
    // One that also scores a win before the knockout rounds has a week's wins to score, so it is asked nothing.
    const withEarlierWins = withTypeDefinition({ contestType: ContestType.RANDOM_DRAW, coverage: EVERY_ROUND, scoring: knockoutScoring({ pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin: 1 }) });
    expect((await contestOpening(reader(event(), { knockoutProblem: 'it plays no knockout round' }), 'event-1', withEarlierWins, NOW)).opening).toBe(ContestOpening.OPEN);
    // A bracket asks for its whole bracket instead, never whether a knockout round is played.
    expect((await contestOpening(reader(event(), { knockoutProblem: 'it plays no knockout round' }), 'event-1', BRACKET, NOW)).opening).toBe(ContestOpening.OPEN);
  });

  it('is CLOSED for an event that no longer exists', async () => {
    expect((await contestOpening(reader(null), 'event-1', TIERED, NOW)).opening).toBe(ContestOpening.CLOSED);
  });

  it('is NOT_YET for a bracket whose teams are not set, and CLOSED for one on a knockout under way with no start slot', async () => {
    expect((await contestOpening(reader(event(), { bracketProblem: 'round 1 has a game with a team to be decided' }), 'event-1', BRACKET, NOW)).opening)
      .toBe(ContestOpening.NOT_YET);
    expect((await contestOpening(reader(event()), 'event-1', BRACKET, NOW)).opening).toBe(ContestOpening.OPEN);
    expect((await contestOpening(reader(event({ status: SportEventStatus.IN_PROGRESS, startDate: EARLIER })), 'event-1', BRACKET, NOW)).opening)
      .toBe(ContestOpening.CLOSED);
  });

  it('opens a bracket on the Round of 64 while only the play-in is under way, closing at that round\'s start, and closes it once that round starts (#2639)', async () => {
    const underWay = event({ status: SportEventStatus.IN_PROGRESS, startDate: EARLIER });
    const setup = { ...BRACKET, ...AT_FIRST_ROUND };
    expect(await contestOpening(reader(underWay, { slots: [PLAY_IN_UNDER_WAY, FIRST_ROUND_AHEAD] }), 'event-1', setup, NOW))
      .toEqual({ opening: ContestOpening.OPEN, reason: null, closesAt: LATER });
    expect(await contestOpening(reader(underWay, { slots: [PLAY_IN_UNDER_WAY, FIRST_ROUND_UNDER_WAY] }), 'event-1', setup, NOW))
      .toEqual({ opening: ContestOpening.CLOSED, reason: ContestOpeningReason.EVENT_STARTED, closesAt: null });
  });

  it('is OPEN for squares on an event under way while one of its games is still ahead, and CLOSED once none is', async () => {
    const underWay = event({ status: SportEventStatus.IN_PROGRESS, startDate: EARLIER });
    expect((await contestOpening(reader(underWay, { squaresKickoff: LATER }), 'event-1', SQUARES, NOW)).opening).toBe(ContestOpening.OPEN);
    expect((await contestOpening(reader(underWay, { squaresKickoff: null }), 'event-1', SQUARES, NOW)).opening).toBe(ContestOpening.CLOSED);
  });

  it('says when the setup closes: the lock of the slot it starts at, the next squares game\'s lock; none once CLOSED (#1181, #3079)', async () => {
    const kickoff = new Date('2027-01-11T01:15:00.000Z');
    const underWay = event({ status: SportEventStatus.IN_PROGRESS, startDate: EARLIER });

    expect(await contestOpening(reader(event({ status: SportEventStatus.DRAFT }), { slots: [FIRST_ROUND_AHEAD] }), 'event-1', { ...TIERED, ...AT_FIRST_ROUND }, NOW))
      .toEqual({ opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.EVENT_NOT_RELEASED, closesAt: LATER });
    expect((await contestOpening(reader(event(), { slots: [FIRST_ROUND_AHEAD] }), 'event-1', { ...BRACKET, ...AT_FIRST_ROUND }, NOW)).closesAt).toEqual(LATER);
    expect((await contestOpening(reader(underWay, { squaresKickoff: kickoff }), 'event-1', SQUARES, NOW)).closesAt).toEqual(kickoff);
    expect(await contestOpening(reader(event({ startDate: EARLIER })), 'event-1', TIERED, NOW)).toEqual({ opening: ContestOpening.CLOSED, reason: ContestOpeningReason.EVENT_STARTED, closesAt: null });
  });

  it('names no close, never the event\'s start, while the slot it starts at has no lock yet, and with no start slot', async () => {
    const undated = slot('round-of-64-2027', SeasonSlotStatus.SCHEDULED, null);
    expect((await contestOpening(reader(event(), { slots: [undated] }), 'event-1', { ...BRACKET, ...AT_FIRST_ROUND }, NOW)).closesAt).toBeNull();
    expect((await contestOpening(reader(event()), 'event-1', BRACKET, NOW)).closesAt).toBeNull();
  });
});

describe('contestOpening\'s reason for each wait and close (#2015)', () => {
  const reasonOf = async (sportEvent: ContestCreateSportEventState | null, setup: ContestOpeningSetup, options: Parameters<typeof reader>[1] = {}) =>
    (await contestOpening(reader(sportEvent, options), 'event-1', setup, NOW)).reason;

  it('names the wait: release first, then the field, then a bracket\'s teams', async () => {
    expect(await reasonOf(event({ status: SportEventStatus.DRAFT, participantCount: 0 }), TIERED)).toBe(ContestOpeningReason.EVENT_NOT_RELEASED);
    expect(await reasonOf(event({ participantCount: 0 }), TIERED)).toBe(ContestOpeningReason.FIELD_NOT_LOADED);
    expect(await reasonOf(event(), BRACKET, { bracketProblem: 'a team to be decided' })).toBe(ContestOpeningReason.BRACKET_NOT_SET);
  });

  it('names the close: the event under way, or squares with every game kicked off', async () => {
    const underWay = event({ status: SportEventStatus.IN_PROGRESS, startDate: EARLIER });
    expect(await reasonOf(underWay, TIERED)).toBe(ContestOpeningReason.EVENT_STARTED);
    expect(await reasonOf(underWay, SQUARES, { squaresKickoff: null })).toBe(ContestOpeningReason.NO_GAME_LEFT);
    // An event that no longer exists is closed with no wait or start to name.
    expect(await reasonOf(null, TIERED)).toBeNull();
  });

  it('gives no reason for an open setup', async () => {
    expect(await reasonOf(event(), TIERED)).toBeNull();
  });
});

describe('contestOpening holds a field contest for the teams of the slot it starts at (#2015)', () => {
  const AT_DIVISIONAL = { startSlot: { seasonSlotId: 'divisional-2027', slotDefinitionId: 'divisional' } };
  /** A playoff whose Divisional round follows the Wild Card round, so its teams come from those games. */
  const playoffs = (overrides: Partial<ContestCreateSportEventState> = {}) => event({ slotDefinitionIds: ['wild-card', 'divisional', 'conference'], ...overrides });
  const DIVISIONAL_AHEAD = slot('divisional-2027', SeasonSlotStatus.SCHEDULED, LATER);

  it('is NOT_YET for a tiered, budget or sweepstakes contest on a slot whose teams wait on earlier games', async () => {
    for (const contestType of [ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW]) {
      const window = await contestOpening(reader(playoffs(), { slotFieldDecided: false, slots: [DIVISIONAL_AHEAD] }), 'event-1', withTypeDefinition({ contestType, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS, ...AT_DIVISIONAL }), NOW);
      expect([contestType, window.opening, window.reason, window.closesAt]).toEqual([contestType, ContestOpening.NOT_YET, ContestOpeningReason.FIELD_NOT_DECIDED, LATER]);
    }
  });

  it('gives a budget contest waiting for its teams and its prices FIELD_NOT_PRICED, which Create contest refuses, not FIELD_NOT_DECIDED, which it takes as a draft', async () => {
    const waitingOnBoth = reader(playoffs(), { slotFieldDecided: false, priced: false, slots: [DIVISIONAL_AHEAD] });
    const window = await contestOpening(waitingOnBoth, 'event-1', withTypeDefinition({ contestType: ContestType.BUDGET_PICK, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS, ...AT_DIVISIONAL }), NOW);
    expect(window).toEqual({ opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.FIELD_NOT_PRICED, closesAt: LATER });
  });

  it('opens a bracket or pick\'em on that slot, whose picks can be "winner of", and asks nothing of its teams', async () => {
    for (const contestType of [ContestType.BRACKET, ContestType.PICK_EM]) {
      const ask = reader(playoffs(), { slotFieldDecided: false });
      expect((await contestOpening(ask, 'event-1', withTypeDefinition({ contestType, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS, ...AT_DIVISIONAL }), NOW)).opening).toBe(ContestOpening.OPEN);
      expect(ask.isSlotFieldDecided).not.toHaveBeenCalled();
    }
  });

  it('opens a field contest once the slot\'s teams are decided, and asks about the slot it starts at', async () => {
    const ask = reader(playoffs(), { slotFieldDecided: true });
    expect((await contestOpening(ask, 'event-1', withTypeDefinition({ contestType: ContestType.TIERED, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS, ...AT_DIVISIONAL }), NOW)).opening).toBe(ContestOpening.OPEN);
    expect(ask.isSlotFieldDecided).toHaveBeenCalledWith('event-1', 'divisional-2027');
  });

  it('opens a field contest at the event\'s first slot, or on an event played as one field, reading no games, since no game feeds it', async () => {
    const atFirst = reader(playoffs(), { slotFieldDecided: false });
    const atWildCard = { startSlot: { seasonSlotId: 'wild-card-2027', slotDefinitionId: 'wild-card' } };
    const asOneField = reader(playoffs({ playsMatches: false }), { slotFieldDecided: false });

    expect((await contestOpening(atFirst, 'event-1', withTypeDefinition({ contestType: ContestType.TIERED, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS, ...atWildCard }), NOW)).opening).toBe(ContestOpening.OPEN);
    expect((await contestOpening(asOneField, 'event-1', withTypeDefinition({ contestType: ContestType.TIERED, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS, ...AT_DIVISIONAL }), NOW)).opening).toBe(ContestOpening.OPEN);
    expect([atFirst.isSlotFieldDecided, asOneField.isSlotFieldDecided].map((ask) => jest.mocked(ask).mock.calls.length)).toEqual([0, 0]);
  });
});

describe('contestOpening for a contest picking players (#2030)', () => {
  const AT_DIVISIONAL = { startSlot: { seasonSlotId: 'divisional-2027', slotDefinitionId: 'divisional' } };
  const playoffs = () => event({ slotDefinitionIds: ['wild-card', 'divisional', 'conference'] });

  it('is NOT_YET for a Clutch Card until the slot it starts at holds its player tier set, and asks about that slot', async () => {
    const ask = reader(playoffs(), { playerSetBuilt: false, slots: [slot('divisional-2027', SeasonSlotStatus.SCHEDULED, LATER)] });
    const window = await contestOpening(ask, 'event-1', withTypeDefinition({ contestType: ContestType.CLUTCH_CARD, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS, ...AT_DIVISIONAL }), NOW);

    expect([window.opening, window.reason, window.closesAt]).toEqual([ContestOpening.NOT_YET, ContestOpeningReason.PICKS_NOT_TIERED, LATER]);
    expect(ask.isPlayerSetBuilt).toHaveBeenCalledWith('event-1', 'divisional-2027');
  });

  it('is NOT_YET for a Clutch Card set up with no start slot, since it has no player set to pick from, and asks about no slot', async () => {
    const ask = reader(playoffs(), { playerSetBuilt: true });
    const window = await contestOpening(ask, 'event-1', withTypeDefinition({ contestType: ContestType.CLUTCH_CARD, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS }), NOW);

    expect([window.opening, window.reason]).toEqual([ContestOpening.NOT_YET, ContestOpeningReason.PICKS_NOT_TIERED]);
    expect(ask.isPlayerSetBuilt).not.toHaveBeenCalled();
  });

  it('opens a Clutch Card once its player set is built, waiting first for the slot\'s teams; and asks a team-pick contest nothing of player sets', async () => {
    const built = reader(playoffs(), { playerSetBuilt: true });
    const undecided = reader(playoffs(), { slotFieldDecided: false, playerSetBuilt: false });
    const tiered = reader(playoffs(), { playerSetBuilt: false });

    expect((await contestOpening(built, 'event-1', withTypeDefinition({ contestType: ContestType.CLUTCH_CARD, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS, ...AT_DIVISIONAL }), NOW)).opening).toBe(ContestOpening.OPEN);
    expect((await contestOpening(undecided, 'event-1', withTypeDefinition({ contestType: ContestType.CLUTCH_CARD, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS, ...AT_DIVISIONAL }), NOW)).reason).toBe(ContestOpeningReason.FIELD_NOT_DECIDED);
    expect((await contestOpening(tiered, 'event-1', withTypeDefinition({ contestType: ContestType.TIERED, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS, ...AT_DIVISIONAL }), NOW)).opening).toBe(ContestOpening.OPEN);
    expect(tiered.isPlayerSetBuilt).not.toHaveBeenCalled();
  });
});

describe('contestOpening starts from the event-level rule (#1932)', () => {
  const EVENTS: Array<[string, ContestCreateSportEventState]> = [
    ['ready', event()],
    ['a draft', event({ status: SportEventStatus.DRAFT })],
    ['without its field', event({ participantCount: 0 })],
    ['past its start', event({ startDate: EARLIER })],
    ['a knockout under way', event({ status: SportEventStatus.IN_PROGRESS, startDate: EARLIER })],
    ['a draft past its start', event({ status: SportEventStatus.DRAFT, startDate: EARLIER })],
    ['over', event({ status: SportEventStatus.COMPLETED, startDate: EARLIER })],
  ];
  const SETUPS = Object.values(ContestType).map((contestType) => (withTypeDefinition({ contestType, coverage: EVERY_ROUND, scoring: NOT_BY_ROUNDS })));

  it.each(EVENTS)('for an event %s, every setup is CLOSED or NOT_YET whenever the event-level row is, with its reason, and OPEN where it is and its own checks pass', async (_name, sportEvent) => {
    for (const setup of SETUPS) {
      const row = eventOpening(sportEvent, setup.typeDefinition, NOW);
      const window = await contestOpening(reader(sportEvent), 'event-1', setup, NOW);
      if (row.opening === ContestOpening.OPEN && setup.typeDefinition.tierSetKind === TierSetKind.PLAYER) {
        // A setup picking players with no start slot has no player set yet, so it waits for one.
        expect([setup.contestType, window.opening, window.reason]).toEqual([setup.contestType, ContestOpening.NOT_YET, ContestOpeningReason.PICKS_NOT_TIERED]);
      } else if (row.opening === ContestOpening.OPEN) {
        // With its own checks passing (a squares game ahead, the bracket set), an OPEN row stays OPEN.
        expect([setup.contestType, window.opening]).toEqual([setup.contestType, ContestOpening.OPEN]);
      } else {
        expect([setup.contestType, window.opening, window.reason]).toEqual([setup.contestType, row.opening, row.reason]);
      }
    }
  });

  it('agrees with the event list\'s row for squares on a knockout with no game left only by narrowing it: OPEN in the list, CLOSED on create', async () => {
    const underWay = event({ status: SportEventStatus.IN_PROGRESS, startDate: EARLIER });
    expect(eventOpening(underWay, typeDefinitionOf(ContestType.SQUARES), NOW).opening).toBe(ContestOpening.OPEN);
    expect((await contestOpening(reader(underWay, { squaresKickoff: null }), 'event-1', SQUARES, NOW)).opening).toBe(ContestOpening.CLOSED);
  });
});

describe('eventContestOpenings, the event list\'s openings per contest type (#1929)', () => {
  function facts(overrides: Partial<EventOpeningFacts> = {}): EventOpeningFacts {
    return { id: 'event-1', sport: Sport.BASKETBALL, status: SportEventStatus.SCHEDULED, startDate: LATER, participantCount: 64, slots: [], ...sportPlay(overrides.sport ?? Sport.BASKETBALL), slotDefinitions: sportEventSlots(overrides.sport ?? Sport.BASKETBALL), ...overrides };
  }
  /** Every format a league can offer, as a basketball league's templates do. */
  const OFFERED = [ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW, ContestType.PICK_EM, ContestType.BRACKET, ContestType.SURVIVOR, ContestType.SQUARES];
  const byType = (rows: EventContestOpening[]) => Object.fromEntries(rows.map((row) => [row.contestType, row])) as Record<ContestType, EventContestOpening>;

  it('opens every format the event\'s league offers on a contest-ready event, in the order the league offers them', () => {
    const rows = eventContestOpenings(facts(), OFFERED.map(typeDefinitionOf), NOW);
    expect(rows.map((row) => row.contestType)).toEqual(['TIERED', 'BUDGET_PICK', 'RANDOM_DRAW', 'PICK_EM', 'BRACKET', 'SURVIVOR', 'SQUARES']);
    expect(rows.every((row) => row.opening === ContestOpening.OPEN)).toBe(true);
  });

  it('answers only the formats the league\'s templates offer: a league offering pick\'em alone has one row', () => {
    expect(eventContestOpenings(facts(), [typeDefinitionOf(ContestType.PICK_EM)], NOW).map((row) => row.contestType)).toEqual([ContestType.PICK_EM]);
  });

  it('is NOT_YET for every format while the event is a draft or has no field', () => {
    for (const notReady of [facts({ status: SportEventStatus.DRAFT }), facts({ participantCount: 0 })]) {
      expect(eventContestOpenings(notReady, OFFERED.map(typeDefinitionOf), NOW).every((row) => row.opening === ContestOpening.NOT_YET)).toBe(true);
    }
  });

  it('opens every format on a knockout whose play-in alone is under way, the next slot still to start, and closes all but squares once that slot starts (#2639)', () => {
    const playInOnly = byType(eventContestOpenings(facts({ status: SportEventStatus.IN_PROGRESS, startDate: EARLIER, slots: [PLAY_IN_UNDER_WAY, FIRST_ROUND_AHEAD] }), OFFERED.map(typeDefinitionOf), NOW));
    expect(OFFERED.map((contestType) => [contestType, playInOnly[contestType].opening])).toEqual(OFFERED.map((contestType) => [contestType, ContestOpening.OPEN]));
    const firstRoundStarted = byType(eventContestOpenings(facts({ status: SportEventStatus.IN_PROGRESS, startDate: EARLIER, slots: [PLAY_IN_UNDER_WAY, FIRST_ROUND_UNDER_WAY] }), OFFERED.map(typeDefinitionOf), NOW));
    expect(firstRoundStarted.BRACKET).toEqual({ contestType: 'BRACKET', opening: 'CLOSED', tierSetKind: null, reason: 'EVENT_STARTED' });
    expect(firstRoundStarted.SQUARES.opening).toBe(ContestOpening.OPEN);
  });

  it('keeps a knockout under way with no slot to hand open to squares alone, closing every other format, a bracket included', () => {
    const rows = byType(eventContestOpenings(facts({ status: SportEventStatus.IN_PROGRESS, startDate: EARLIER }), OFFERED.map(typeDefinitionOf), NOW));
    expect(rows.BRACKET).toEqual({ contestType: 'BRACKET', opening: 'CLOSED', tierSetKind: null, reason: 'EVENT_STARTED' });
    expect(rows.SQUARES.opening).toBe(ContestOpening.OPEN);
    expect(rows.TIERED.opening).toBe(ContestOpening.CLOSED);
    expect(rows.PICK_EM.opening).toBe(ContestOpening.CLOSED);
  });

  it('names on each row the set its contest type picks from: a team set for a tiered or budget contest, the player set for a Clutch Card, none for the rest (#2054)', () => {
    const rows = byType(eventContestOpenings(facts({}), [ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.CLUTCH_CARD, ContestType.PICK_EM].map(typeDefinitionOf), NOW));
    expect([rows.TIERED.tierSetKind, rows.BUDGET_PICK.tierSetKind, rows.CLUTCH_CARD.tierSetKind, rows.PICK_EM.tierSetKind]).toEqual([TierSetKind.FIELD, TierSetKind.FIELD, TierSetKind.PLAYER, null]);
  });

  it('closes everything on a finished knockout, on a knockout whose start passed before it moved to in progress, and on a golf event under way', () => {
    const closed = (rows: ReturnType<typeof eventContestOpenings>) => rows.every((row) => row.opening === ContestOpening.CLOSED);
    expect(closed(eventContestOpenings(facts({ status: SportEventStatus.COMPLETED, startDate: EARLIER }), OFFERED.map(typeDefinitionOf), NOW))).toBe(true);
    expect(closed(eventContestOpenings(facts({ startDate: EARLIER }), OFFERED.map(typeDefinitionOf), NOW))).toBe(true);
    expect(closed(eventContestOpenings(facts({ sport: Sport.GOLF, status: SportEventStatus.IN_PROGRESS, startDate: EARLIER }), OFFERED.map(typeDefinitionOf), NOW))).toBe(true);
  });
});
