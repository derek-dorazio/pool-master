/**
 * Contest template coverage (#2010, #2153): which listed slots a template is refused for in each
 * coverage mode, which slots a bracket may list, and the play order of listed slots.
 */
import { expect } from '@jest/globals';
import {
  LeaguePhase,
  MatchFormat,
  ContestType,
  SlotKind,
  TemplateCoverageMode,
  TemplateCoverageProblem,
  compareCoveredSlots,
  contestRoundCoverage,
  coveredRoundNumbers,
  playsKnockoutRounds,
  coveredRoundPoints,
  coversMatchRound,
  coveredSlotDefinitionsFrom,
  seasonSlotsRoundCoverage,
  resolveCoveredSeasonSlots,
  ContestCoverageProblem,
  type CoverableSeasonSlot,
  templateCoverageProblem,
  type ContestTemplateSlot,
} from '@poolmaster/shared/domain';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

function slot(overrides: Partial<ContestTemplateSlot> = {}): ContestTemplateSlot {
  return {
    id: 'definition',
    key: 'SEMIFINAL',
    name: null,
    slotKind: SlotKind.SEMIFINAL,
    weekNumber: null,
    sportLeagueCompetitionId: 'postseason',
    competitionCode: 'POSTSEASON',
    competitionOrderIndex: 1,
    phase: LeaguePhase.POSTSEASON,
    matchFormat: MatchFormat.HEAD_TO_HEAD,
    ...overrides,
  };
}

/** A slot of the regular season's one competition. */
const regular = (overrides: Partial<ContestTemplateSlot> = {}) =>
  slot({ phase: LeaguePhase.REGULAR, sportLeagueCompetitionId: 'regular', competitionCode: 'REGULAR', ...overrides });

describe('templateCoverageProblem', () => {
  const allListed = { coverageMode: TemplateCoverageMode.ALL_LISTED, typeDefinition: typeDefinitionOf(ContestType.TIERED) };
  const fromSlot = { coverageMode: TemplateCoverageMode.FROM_SLOT, typeDefinition: typeDefinitionOf(ContestType.SURVIVOR) };
  const oneSlot = { coverageMode: TemplateCoverageMode.ONE_SLOT, typeDefinition: typeDefinitionOf(ContestType.PICK_EM) };

  it("accepts ALL_LISTED over one competition's knockout rounds, and a single tournament", () => {
    expect(templateCoverageProblem(allListed, [slot(), slot({ slotKind: SlotKind.FINAL, key: 'FINAL' })])).toBeNull();
    expect(templateCoverageProblem(allListed, [regular({ slotKind: SlotKind.TOURNAMENT })])).toBeNull();
  });

  it('refuses ALL_LISTED and FROM_SLOT over two competitions with SPANS_COMPETITIONS, as no contest crosses competitions', () => {
    const acrossCompetitions = [regular({ slotKind: SlotKind.WEEK, weekNumber: 18 }), slot()];
    // Two competitions of one phase, as a postseason with bowls and a playoff has.
    const samePhase = [slot({ sportLeagueCompetitionId: 'bowls', competitionCode: 'BOWLS' }), slot({ sportLeagueCompetitionId: 'cfp', competitionCode: 'CFP', competitionOrderIndex: 2 })];

    expect(templateCoverageProblem(allListed, acrossCompetitions)).toBe(TemplateCoverageProblem.SPANS_COMPETITIONS);
    expect(templateCoverageProblem(fromSlot, acrossCompetitions)).toBe(TemplateCoverageProblem.SPANS_COMPETITIONS);
    expect(templateCoverageProblem(allListed, samePhase)).toBe(TemplateCoverageProblem.SPANS_COMPETITIONS);
    expect(templateCoverageProblem(fromSlot, samePhase)).toBe(TemplateCoverageProblem.SPANS_COMPETITIONS);
  });

  it('accepts FROM_SLOT over the weeks of one competition', () => {
    expect(templateCoverageProblem(fromSlot, [regular({ slotKind: SlotKind.WEEK, weekNumber: 1 }), regular({ slotKind: SlotKind.WEEK, weekNumber: 2, key: 'WEEK_2' })])).toBeNull();
  });

  it('lets ONE_SLOT list slots of several competitions, since each of its contests covers a single slot', () => {
    expect(templateCoverageProblem(oneSlot, [regular({ slotKind: SlotKind.WEEK }), slot()])).toBeNull();
  });

  it.each([ContestType.RANDOM_DRAW, ContestType.TIERED, ContestType.BUDGET_PICK])(
    'accepts SEASON over two competitions for a %s template, as a whole-Season contest crosses from one to the next (#2971, #3075)',
    (contestType) => {
      const season = { coverageMode: TemplateCoverageMode.SEASON, typeDefinition: typeDefinitionOf(contestType) };

      expect(templateCoverageProblem(season, [regular({ slotKind: SlotKind.WEEK, weekNumber: 1 }), slot(), slot({ slotKind: SlotKind.FINAL, key: 'FINAL' })])).toBeNull();
    },
  );

  it.each([ContestType.SURVIVOR, ContestType.PICK_EM])(
    'takes SEASON for a %s template over the regular weeks and the playoff rounds, each covered slot its own week',
    (contestType) => {
      expect(templateCoverageProblem({ coverageMode: TemplateCoverageMode.SEASON, typeDefinition: typeDefinitionOf(contestType) }, [regular({ slotKind: SlotKind.WEEK, weekNumber: 1 }), slot(), slot({ slotKind: SlotKind.FINAL, key: 'FINAL' })])).toBeNull();
    },
  );

  it.each([ContestType.BRACKET, ContestType.SQUARES, ContestType.CLUTCH_CARD])(
    'refuses SEASON for a %s template with SEASON_NOT_ALLOWED, even over one competition',
    (contestType) => {
      expect(templateCoverageProblem({ coverageMode: TemplateCoverageMode.SEASON, typeDefinition: typeDefinitionOf(contestType) }, [slot()])).toBe(TemplateCoverageProblem.SEASON_NOT_ALLOWED);
    },
  );

  it('refuses ALL_LISTED over two tournaments, as one contest covers one event', () => {
    const tournament = regular({ slotKind: SlotKind.TOURNAMENT });
    expect(templateCoverageProblem(allListed, [tournament, { ...tournament, key: 'OPEN' }])).toBe(TemplateCoverageProblem.ALL_LISTED_SPANS_EVENTS);
  });

  it('refuses a bracket listing a week of games or a field slot, and accepts one over knockout rounds of any phase', () => {
    const bracket = { coverageMode: TemplateCoverageMode.ONE_SLOT, typeDefinition: typeDefinitionOf(ContestType.BRACKET) };

    expect(templateCoverageProblem(bracket, [slot({ slotKind: SlotKind.WEEK })])).toBe(TemplateCoverageProblem.BRACKET_OUTSIDE_KNOCKOUT);
    expect(templateCoverageProblem(bracket, [slot({ slotKind: SlotKind.TOURNAMENT, matchFormat: MatchFormat.FIELD })])).toBe(TemplateCoverageProblem.BRACKET_OUTSIDE_KNOCKOUT);
    expect(templateCoverageProblem(bracket, [regular({ slotKind: SlotKind.TOURNAMENT })])).toBeNull();
  });
});

describe('compareCoveredSlots', () => {
  it('orders listed slots by phase as a Season plays them, then weeks by number, then the knockout rounds', () => {
    const slots = [
      slot({ key: 'FINAL', slotKind: SlotKind.FINAL }),
      slot({ key: 'WEEK_2', slotKind: SlotKind.WEEK, weekNumber: 2, phase: LeaguePhase.REGULAR }),
      slot({ key: 'SEMIFINAL' }),
      slot({ key: 'WEEK_10', slotKind: SlotKind.WEEK, weekNumber: 10, phase: LeaguePhase.REGULAR }),
      slot({ key: 'PRESEASON_1', slotKind: SlotKind.WEEK, weekNumber: 1, phase: LeaguePhase.PRESEASON }),
    ];

    expect([...slots].sort(compareCoveredSlots).map((each) => each.key)).toEqual(['PRESEASON_1', 'WEEK_2', 'WEEK_10', 'SEMIFINAL', 'FINAL']);
  });

  it('orders the competitions of one phase by their order before the slots within each, so a playoff after the bowls comes after every bowl', () => {
    const bowls = { sportLeagueCompetitionId: 'bowls', competitionCode: 'BOWLS', competitionOrderIndex: 1 };
    const cfp = { sportLeagueCompetitionId: 'cfp', competitionCode: 'CFP', competitionOrderIndex: 2 };
    const slots = [
      slot({ ...cfp, key: 'ROUND_OF_16', slotKind: SlotKind.ROUND_OF_16 }),
      slot({ ...bowls, key: 'BOWL_FINAL', slotKind: SlotKind.FINAL }),
      slot({ ...cfp, key: 'FINAL', slotKind: SlotKind.FINAL }),
      slot({ ...bowls, key: 'BOWL_SEMI', slotKind: SlotKind.SEMIFINAL }),
    ];

    expect([...slots].sort(compareCoveredSlots).map((each) => each.key)).toEqual(['BOWL_SEMI', 'BOWL_FINAL', 'ROUND_OF_16', 'FINAL']);
  });
});

describe('a contest\'s covered rounds (#2014)', () => {
  // A play-in is the event's round 1 (#2184); the template lists the slots of rounds 2 and 3.
  const match = (roundNumber: number, slotDefinitionId: string, slotKind: SlotKind = SlotKind.ROUND_OF_64) => ({ roundNumber, slot: { slotDefinitionId, slotKind } });
  const EVENT = [match(1, 'def-play-in', SlotKind.PLAY_IN), match(2, 'def-round-of-64'), match(2, 'def-round-of-64'), match(3, 'def-final', SlotKind.FINAL)];
  const AFTER_PLAY_IN = { slotDefinitionIds: ['def-round-of-64', 'def-final'] };

  it('covers the rounds whose slot the template lists, lowest first, leaving the play-in out', () => {
    expect(coveredRoundNumbers(AFTER_PLAY_IN, EVENT)).toEqual([2, 3]);
    expect(coversMatchRound(AFTER_PLAY_IN, match(1, 'def-play-in'))).toBe(false);
  });

  it('numbers only the knockout rounds of a soccer tournament a sweepstake covers whole, leaving out its group matchdays and the third-place play-off (#2241)', () => {
    const tournament = [
      match(1, 'def-matchday-1', SlotKind.WEEK), match(2, 'def-matchday-2', SlotKind.WEEK), match(3, 'def-matchday-3', SlotKind.WEEK),
      match(4, 'def-semifinal', SlotKind.SEMIFINAL), match(5, 'def-third-place', SlotKind.THIRD_PLACE), match(6, 'def-final', SlotKind.FINAL),
    ];
    const wholeTournament = { slotDefinitionIds: tournament.map((each) => each.slot.slotDefinitionId) };

    expect(coveredRoundNumbers(wholeTournament, tournament)).toEqual([4, 6]);
    expect(coveredRoundPoints({ pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 }, coveredRoundNumbers(wholeTournament, tournament), 6)).toBe(2);
  });

  it('plays knockout rounds in every slot kind but a week (a group matchday) and the third-place play-off, a tennis Slam\'s TOURNAMENT slot included (#2241)', () => {
    expect(Object.values(SlotKind).filter((kind) => !playsKnockoutRounds(kind)).sort()).toEqual([SlotKind.THIRD_PLACE, SlotKind.WEEK]);
  });

  it('scores a covered round by its place among the covered rounds, multiplying the points each round after the first, and an uncovered round nothing', () => {
    const settings = { pointsPerWin: 2, roundMultiplier: 3, upsetBonusPerSeed: 0 };

    expect([2, 3, 1].map((roundNumber) => coveredRoundPoints(settings, [2, 3], roundNumber))).toEqual([2, 6, 0]);
  });

  it('reads a contest\'s covered slots\' definitions as its coverage', () => {
    expect(contestRoundCoverage({ coveredSlotDefinitionIds: ['def-final'] })).toEqual({ slotDefinitionIds: ['def-final'] });
  });
});

describe('resolveCoveredSeasonSlots: the Season slots a new contest covers (#2014)', () => {
  /** A Season slot of the 2026 Season: its definition, competition and place, and the event covering it. */
  function seasonSlot(id: string, overrides: Partial<CoverableSeasonSlot> = {}): CoverableSeasonSlot {
    return {
      id,
      slotDefinitionId: `definition-${id}`,
      seasonCompetitionId: 'season-postseason',
      sportEventId: 'playoffs',
      isTestData: false,
      startsAt: null,
      phase: LeaguePhase.POSTSEASON,
      competitionOrderIndex: 1,
      slotKind: SlotKind.QUARTERFINAL,
      weekNumber: null,
      key: id,
      ...overrides,
    };
  }
  const week = (n: number, overrides: Partial<CoverableSeasonSlot> = {}) => seasonSlot(`week-${String(n)}`, {
    seasonCompetitionId: 'season-regular', sportEventId: `week-event-${String(n)}`, phase: LeaguePhase.REGULAR,
    competitionOrderIndex: 0, slotKind: SlotKind.WEEK, weekNumber: n, ...overrides,
  });
  const playIn = seasonSlot('play-in', { slotKind: SlotKind.PLAY_IN });
  const quarters = seasonSlot('quarters');
  const semis = seasonSlot('semis', { slotKind: SlotKind.SEMIFINAL });
  const final = seasonSlot('final', { slotKind: SlotKind.FINAL });
  const playoffs = [final, playIn, semis, quarters];
  const listing = (...slots: CoverableSeasonSlot[]) => slots.map((each) => each.slotDefinitionId);

  it('covers every listed slot of the chosen event under ALL_LISTED, in play order, leaving the play-in out', () => {
    expect(resolveCoveredSeasonSlots(
      { coverageMode: TemplateCoverageMode.ALL_LISTED, slotDefinitionIds: listing(quarters, semis, final) },
      { sportEventIds: ['playoffs'], seasonSlots: playoffs },
    )).toEqual({ seasonSlotIds: ['quarters', 'semis', 'final'] });
  });

  it('covers the one listed slot of the chosen event under ONE_SLOT, or the chosen one when the event has several', () => {
    const oneSlot = { coverageMode: TemplateCoverageMode.ONE_SLOT, slotDefinitionIds: listing(final) };
    expect(resolveCoveredSeasonSlots(oneSlot, { sportEventIds: ['playoffs'], seasonSlots: playoffs })).toEqual({ seasonSlotIds: ['final'] });

    const eachRound = { coverageMode: TemplateCoverageMode.ONE_SLOT, slotDefinitionIds: listing(quarters, semis, final) };
    expect(resolveCoveredSeasonSlots(eachRound, { sportEventIds: ['playoffs'], seasonSlots: playoffs, startingSlotId: 'semis' })).toEqual({ seasonSlotIds: ['semis'] });
  });

  it('refuses ONE_SLOT on an event with several listed slots and none chosen, with SLOT_NOT_CHOSEN', () => {
    expect(resolveCoveredSeasonSlots(
      { coverageMode: TemplateCoverageMode.ONE_SLOT, slotDefinitionIds: listing(quarters, semis) },
      { sportEventIds: ['playoffs'], seasonSlots: playoffs },
    )).toEqual({ problem: ContestCoverageProblem.SLOT_NOT_CHOSEN });
  });

  it('refuses an event with none of the listed slots with NO_LISTED_SLOT, and a starting slot the template does not list or the event does not hold with SLOT_NOT_COVERABLE', () => {
    const allListed = { coverageMode: TemplateCoverageMode.ALL_LISTED, slotDefinitionIds: listing(semis, final) };
    expect(resolveCoveredSeasonSlots(allListed, { sportEventIds: ['week-event-1'], seasonSlots: [...playoffs, week(1)] })).toEqual({ problem: ContestCoverageProblem.NO_LISTED_SLOT });

    const oneSlot = { coverageMode: TemplateCoverageMode.ONE_SLOT, slotDefinitionIds: listing(semis, final) };
    expect(resolveCoveredSeasonSlots(oneSlot, { sportEventIds: ['playoffs'], seasonSlots: playoffs, startingSlotId: 'play-in' })).toEqual({ problem: ContestCoverageProblem.SLOT_NOT_COVERABLE });
    expect(resolveCoveredSeasonSlots(oneSlot, { sportEventIds: ['week-event-1'], seasonSlots: [...playoffs, week(1)], startingSlotId: 'final' })).toEqual({ problem: ContestCoverageProblem.SLOT_NOT_COVERABLE });
  });

  it('covers the starting week and every later listed week of the Season under FROM_SLOT, across their events', () => {
    const weeks = [week(3), week(1), week(2), week(4, { slotDefinitionId: 'unlisted' })];
    expect(resolveCoveredSeasonSlots(
      { coverageMode: TemplateCoverageMode.FROM_SLOT, slotDefinitionIds: listing(week(1), week(2), week(3)) },
      { sportEventIds: ['week-event-2'], seasonSlots: weeks },
    )).toEqual({ seasonSlotIds: ['week-2', 'week-3'] });
  });

  it('stops FROM_SLOT at its starting slot\'s competition: a survivor from the last regular week covers no postseason slot', () => {
    const lastWeek = week(18);
    const wildCard = seasonSlot('wild-card', { slotDefinitionId: 'definition-wild-card' });
    expect(resolveCoveredSeasonSlots(
      { coverageMode: TemplateCoverageMode.FROM_SLOT, slotDefinitionIds: [lastWeek.slotDefinitionId, wildCard.slotDefinitionId] },
      { sportEventIds: ['week-event-18'], seasonSlots: [lastWeek, wildCard] },
    )).toEqual({ seasonSlotIds: ['week-18'] });
  });

  it('stops FROM_SLOT before the next competition of the same phase: a survivor from a playoff round covers no bowl after it', () => {
    const cfpSemis = seasonSlot('cfp-semis', { seasonCompetitionId: 'season-cfp', sportEventId: 'cfp', competitionOrderIndex: 1, slotKind: SlotKind.SEMIFINAL });
    const cfpFinal = seasonSlot('cfp-final', { seasonCompetitionId: 'season-cfp', sportEventId: 'cfp', competitionOrderIndex: 1, slotKind: SlotKind.FINAL });
    const lateBowl = seasonSlot('late-bowl', { seasonCompetitionId: 'season-bowls', sportEventId: 'bowl', competitionOrderIndex: 2, slotKind: SlotKind.FINAL });
    expect(resolveCoveredSeasonSlots(
      { coverageMode: TemplateCoverageMode.FROM_SLOT, slotDefinitionIds: listing(cfpSemis, cfpFinal, lateBowl) },
      { sportEventIds: ['cfp'], seasonSlots: [lateBowl, cfpFinal, cfpSemis] },
    )).toEqual({ seasonSlotIds: ['cfp-semis', 'cfp-final'] });
  });

  it('covers a later listed slot under FROM_SLOT before any event holds it, so a survivor covers weeks not yet synced', () => {
    const weeks = [week(1), week(2, { sportEventId: null })];
    expect(resolveCoveredSeasonSlots(
      { coverageMode: TemplateCoverageMode.FROM_SLOT, slotDefinitionIds: listing(week(1), week(2)) },
      { sportEventIds: ['week-event-1'], seasonSlots: weeks },
    )).toEqual({ seasonSlotIds: ['week-1', 'week-2'] });
  });

  it('keeps FROM_SLOT to slots of its starting slot\'s kind: a synced survivor covers no test slot of the same definition', () => {
    const testWeek = week(2, { id: 'test-week-2', sportEventId: 'test-event', isTestData: true });
    expect(resolveCoveredSeasonSlots(
      { coverageMode: TemplateCoverageMode.FROM_SLOT, slotDefinitionIds: listing(week(1), week(2)) },
      { sportEventIds: ['week-event-1'], seasonSlots: [week(1), week(2), testWeek] },
    )).toEqual({ seasonSlotIds: ['week-1', 'week-2'] });
  });

  describe('under SEASON', () => {
    const wholeSeason = { coverageMode: TemplateCoverageMode.SEASON, slotDefinitionIds: listing(week(1), week(2), quarters, semis, final) };
    const knockoutNotMadeYet = [semis, final, quarters].map((each) => ({ ...each, sportEventId: null }));

    it('covers every listed slot of the Season across its competitions, in play order, whether or not an event holds it yet', () => {
      expect(resolveCoveredSeasonSlots(wholeSeason, { sportEventIds: ['week-event-1'], seasonSlots: [...knockoutNotMadeYet, week(2), week(1), playIn] }))
        .toEqual({ seasonSlotIds: ['week-1', 'week-2', 'quarters', 'semis', 'final'] });
    });

    it('refuses an event that does not hold the Season\'s first listed slot with SLOT_NOT_COVERABLE, so no entry is dealt a team whose earlier games would not count', () => {
      const seasonSlots = [week(1), week(2), ...playoffs];

      expect(resolveCoveredSeasonSlots(wholeSeason, { sportEventIds: ['week-event-2'], seasonSlots })).toEqual({ problem: ContestCoverageProblem.SLOT_NOT_COVERABLE });
      expect(resolveCoveredSeasonSlots(wholeSeason, { sportEventIds: ['playoffs'], seasonSlots })).toEqual({ problem: ContestCoverageProblem.SLOT_NOT_COVERABLE });
    });

    it('accepts the Season\'s first listed slot as the chosen start and refuses any other with SLOT_NOT_COVERABLE', () => {
      const twoWeekEvent = [week(1), week(2, { sportEventId: 'week-event-1' }), ...playoffs];

      expect(resolveCoveredSeasonSlots(wholeSeason, { sportEventIds: ['week-event-1'], seasonSlots: twoWeekEvent, startingSlotId: 'week-1' }))
        .toEqual({ seasonSlotIds: ['week-1', 'week-2', 'quarters', 'semis', 'final'] });
      expect(resolveCoveredSeasonSlots(wholeSeason, { sportEventIds: ['week-event-1'], seasonSlots: twoWeekEvent, startingSlotId: 'week-2' }))
        .toEqual({ problem: ContestCoverageProblem.SLOT_NOT_COVERABLE });
    });

    it('covers the Season\'s test slots from a test event and its synced slots from a synced one, never both', () => {
      const day = (n: number) => new Date(Date.UTC(2026, 5, n));
      const testWeek = week(1, { id: 'test-week-1', sportEventId: 'test-week-event', isTestData: true, startsAt: day(11) });
      const testFinal = { ...final, id: 'test-final', sportEventId: 'test-knockout', isTestData: true, startsAt: day(28) };
      const seasonSlots = [testFinal, week(1), final, testWeek];
      const weekAndFinal = { coverageMode: TemplateCoverageMode.SEASON, slotDefinitionIds: listing(week(1), final) };

      expect(resolveCoveredSeasonSlots(weekAndFinal, { sportEventIds: ['test-week-event'], seasonSlots })).toEqual({ seasonSlotIds: ['test-week-1', 'test-final'] });
      expect(resolveCoveredSeasonSlots(weekAndFinal, { sportEventIds: ['week-event-1'], seasonSlots })).toEqual({ seasonSlotIds: ['week-1', 'final'] });
    });
  });

  /** A test slot of the week-2 definition, on a test event of its own, starting `day` days into January. */
  const testWeekTwo = (id: string, day: number) => week(2, { id, sportEventId: `${id}-event`, isTestData: true, startsAt: new Date(Date.UTC(2026, 0, day)) });

  it('runs FROM_SLOT from a test slot only through test slots its chosen events hold: a contest never covers another test load\'s slot of the same definition', () => {
    const mine = testWeekTwo('mine', 10);
    const strangersLater = testWeekTwo('stranger-later', 20);
    const strangersNextWeek = week(3, { id: 'stranger-week-3', sportEventId: 'stranger-week-3-event', isTestData: true, startsAt: new Date(Date.UTC(2026, 0, 25)) });
    expect(resolveCoveredSeasonSlots(
      { coverageMode: TemplateCoverageMode.FROM_SLOT, slotDefinitionIds: listing(week(2), week(3)) },
      { sportEventIds: ['mine-event'], seasonSlots: [strangersLater, strangersNextWeek, mine] },
    )).toEqual({ seasonSlotIds: ['mine'] });
  });

  it('orders test slots of one definition by start under FROM_SLOT, so a contest on two test weeks started at the earlier covers both, whatever order they are read in', () => {
    const earlier = testWeekTwo('b-earlier', 10);
    const later = testWeekTwo('a-later', 20);
    const twoWeeks = { coverageMode: TemplateCoverageMode.FROM_SLOT, slotDefinitionIds: listing(week(2)) };
    const events = [later.sportEventId, earlier.sportEventId].filter((id): id is string => id !== null);
    expect(resolveCoveredSeasonSlots(twoWeeks, { sportEventIds: events, seasonSlots: [later, earlier], startingSlotId: earlier.id })).toEqual({ seasonSlotIds: ['b-earlier', 'a-later'] });
    expect(resolveCoveredSeasonSlots(twoWeeks, { sportEventIds: events, seasonSlots: [later, earlier] })).toEqual({ seasonSlotIds: ['b-earlier', 'a-later'] });
  });

  it('covers slots of one definition in start order, an unscheduled one last and a tie by id, so the covered order never rests on the read order', () => {
    const unscheduled = { ...testWeekTwo('a-unscheduled', 1), sportEventId: 'test-event' };
    const z = { ...testWeekTwo('z-scheduled', 15), sportEventId: 'test-event' };
    const y = { ...testWeekTwo('y-scheduled', 15), sportEventId: 'test-event' };
    expect(resolveCoveredSeasonSlots(
      { coverageMode: TemplateCoverageMode.ALL_LISTED, slotDefinitionIds: listing(week(2)) },
      { sportEventIds: ['test-event'], seasonSlots: [{ ...unscheduled, startsAt: null }, z, y] },
    )).toEqual({ seasonSlotIds: ['y-scheduled', 'z-scheduled', 'a-unscheduled'] });
  });
});

describe('coveredSlotDefinitionsFrom: the slots a contest would cover, before it is made (#4416)', () => {
  const place = { weekNumber: null, slotKind: SlotKind.FINAL };
  const quarters = { ...place, id: 'definition-quarters', key: 'QUARTERFINAL', slotKind: SlotKind.QUARTERFINAL };
  const semis = { ...place, id: 'definition-semis', key: 'SEMIFINAL', slotKind: SlotKind.SEMIFINAL };
  const final = { ...place, id: 'definition-final', key: 'FINAL' };
  const slots = [final, quarters, semis];

  it('is the start alone under ONE_SLOT, and the start and the listed slots after it, in play order, under FROM_SLOT', () => {
    expect(coveredSlotDefinitionsFrom({ coverageMode: TemplateCoverageMode.ONE_SLOT, slots }, semis.id)).toEqual([semis.id]);
    expect(coveredSlotDefinitionsFrom({ coverageMode: TemplateCoverageMode.FROM_SLOT, slots }, semis.id)).toEqual([semis.id, final.id]);
  });

  it.each([TemplateCoverageMode.ALL_LISTED, TemplateCoverageMode.SEASON])('is every listed slot under %s, whichever is asked about', (coverageMode) => {
    expect(coveredSlotDefinitionsFrom({ coverageMode, slots }, semis.id).sort()).toEqual([final.id, quarters.id, semis.id].sort());
  });

  it.each(Object.values(TemplateCoverageMode))('is no slot under %s when the template does not list the start, never another slot in its place', (coverageMode) => {
    expect(coveredSlotDefinitionsFrom({ coverageMode, slots }, 'definition-round-of-16')).toEqual([]);
  });
});

describe('seasonSlotsRoundCoverage: the rounds of the Season slots a contest covers (#4416)', () => {
  it('holds only the covered slots\' definitions, one definition once though two covered slots play it', () => {
    const slots = [
      { id: 'week-1', slotDefinitionId: 'definition-1' },
      { id: 'week-2', slotDefinitionId: 'definition-2' },
      { id: 'week-2-again', slotDefinitionId: 'definition-2' },
    ];

    expect(seasonSlotsRoundCoverage(slots, ['week-2', 'week-2-again'])).toEqual({ slotDefinitionIds: ['definition-2'] });
  });
});
