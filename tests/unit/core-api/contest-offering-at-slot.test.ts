/**
 * A template's offering on one Season slot, and what the league already runs on it: what an
 * event page's Start shows, View for its contest of that preset or Set up, warning of another
 * preset's. A contest is "on" an offering when it covers exactly the offering's slots, never
 * because it shares the offering's event.
 */
import { unexercised } from '../../support/unexercised';
import { expect } from '@jest/globals';
import {
  contestsRunningOnSlots,
  unconfirmedOtherPresets,
  ContestStatus,
  ContestEventGroup,
  ContestType,
  LeagueOfferRefusal,
  LeaguePhase,
  ParticipantType,
  ScoringFamily,
  Sport,
  MatchFormat,
  ScoringDefinition,
  SeasonSlotStatus,
  SeriesFormat,
  SlotKind,
  SlotPairing,
  SportEventStatus,
  COMING_SOON_WITHIN_WEEKS,
  TemplateCoverageMode,
  type Contest,
  type RunningContestShape,
  type SquaresGameChoice,
  type ContestConfigTemplate,
  type ContestConfiguration,
  type ContestTemplateSlot,
  StartPrecision,
} from '@poolmaster/shared/domain';
import {
  eventLevelOfferingsOf,
  offeringAtSlot,
  type OfferableEvent,
  type OfferableSeasonSlot,
} from '../../../packages/core-api/src/modules/contest-management/offerings';
import { ContestManagementService, type ContestCreateSportEventState, type ContestManagementServiceDeps } from '../../../packages/core-api/src/modules/contest-management/service';
import { buildContest } from '../../factories';
import { testRules } from '../../support/rules-configuration';
import { InMemorySportEvents, NO_BRACKET_SEATS } from '../../support/in-memory-sport-events';
import { fakeContestSetupRepo, fakeContestConfigurationRepo, fakeContestRepo } from '../../support/repo-fakes';
import { stubInstance } from '../../support/stub-instance';
import { platinumEntitlements } from '../../support/plan-entitlements';
import { testDomainEvents } from '../../support/domain-events';
import { createContestSportEventReader } from '../../../packages/core-api/src/modules/contest-management/contest-sport-event-reader';
import { EventGamesReader } from '../../../packages/core-api/src/modules/events/event-games-reader';
import { SportEventTierService } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';
import { ReadCache, type KeptRead } from '../../../packages/core-api/src/core/read-cache';
import { expectDefined } from '../../support/expect-defined';
import { legacyMatch } from '../../support/match-sides';
import { roundSlot } from '../../support/round-slots';
import { routeUnitOfWorkOverADouble } from '../../support/unit-of-work';
import type { ContestEventList } from '../../../packages/core-api/src/modules/contest-management/event-list';
import { NO_POLL_SIZES } from '../../support/week-polls';
import { contestTypeDefinitions, withTypeDefinition } from '../../support/contest-type-definitions';
import { scoringFamilyDefinitions } from '../../support/scoring-family-definitions';

const NOW = new Date('2027-01-05T12:00:00.000Z');
const NFL = 'sport-league-nfl';
const SEASON = 'season-2026';
const PLAYOFFS = 'event-nfl-playoffs';

function definition(id: string, name: string, slotKind: SlotKind, competitionOrderIndex: number): ContestTemplateSlot {
  return {
    id,
    key: id.toUpperCase(),
    name,
    slotKind,
    weekNumber: null,
    sportLeagueCompetitionId: 'playoffs',
    competitionCode: 'PLAYOFFS',
    competitionOrderIndex,
    phase: LeaguePhase.POSTSEASON,
    matchFormat: MatchFormat.HEAD_TO_HEAD,
    seriesFormat: SeriesFormat.SINGLE_GAME, canEndTied: false, periods: null,
  };
}

const WILD_CARD = definition('wild-card', 'Wild Card', SlotKind.QUARTERFINAL, 0);
const CHAMPIONSHIP = definition('championship', 'Championship Weekend', SlotKind.SEMIFINAL, 1);
const SUPER_BOWL = definition('super-bowl', 'Super Bowl', SlotKind.FINAL, 2);

const CLUTCH_SCORING: ContestConfigTemplate['scoring'] = { scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, settings: {} };

function template(id: string, contestType: ContestType, coverageMode: TemplateCoverageMode, slots: ContestTemplateSlot[]): ContestConfigTemplate {
  return withTypeDefinition({
    id,
    createdAt: NOW,
    updatedAt: NOW,
    sportLeagueId: NFL,
    coverageMode,
    slots,
    contestType,
    templateKey: id,
    name: id,
    description: '',
    sortOrder: 0,
    isDefault: true,
    active: true,
    rules: testRules(ContestType.CLUTCH_CARD),
    maxEntriesPerSquad: 1,
    scoring: CLUTCH_SCORING,
    tiebreaker: null,
  });
}

/** The whole-playoff Clutch Card, and the Super Bowl's alone: two setups on one event. */
const WHOLE_PLAYOFF = template('clutch-whole-playoff', ContestType.CLUTCH_CARD, TemplateCoverageMode.ALL_LISTED, [WILD_CARD, CHAMPIONSHIP, SUPER_BOWL]);
const SUPER_BOWL_CARD = template('clutch-super-bowl', ContestType.CLUTCH_CARD, TemplateCoverageMode.ONE_SLOT, [SUPER_BOWL]);
const ROUND_PICK_EM = template('pick-em-round', ContestType.PICK_EM, TemplateCoverageMode.FROM_SLOT, [WILD_CARD, CHAMPIONSHIP, SUPER_BOWL]);
/** A Clutch Card from any round on: a start per round, none waiting on games. */
const FROM_ROUND_CARD = template('clutch-from-round', ContestType.CLUTCH_CARD, TemplateCoverageMode.FROM_SLOT, [WILD_CARD, CHAMPIONSHIP, SUPER_BOWL]);
/** A Clutch Card on any one round. */
const ONE_ROUND_CARD = template('clutch-one-round', ContestType.CLUTCH_CARD, TemplateCoverageMode.ONE_SLOT, [WILD_CARD, CHAMPIONSHIP, SUPER_BOWL]);
/** A budget contest on any one round. */
const ROUND_BUDGET = { ...template('budget-round', ContestType.BUDGET_PICK, TemplateCoverageMode.ONE_SLOT, [WILD_CARD, CHAMPIONSHIP, SUPER_BOWL]), rules: testRules(ContestType.BUDGET_PICK) };

function seasonSlot(slotDefinition: ContestTemplateSlot, daysAhead: number): OfferableSeasonSlot {
  return {
    slot: {
      id: `slot-${slotDefinition.id}`,
      slotDefinitionId: slotDefinition.id,
      key: slotDefinition.key,
      slotKind: slotDefinition.slotKind,
      weekNumber: null,
      name: slotDefinition.name,
      startsAt: new Date(NOW.getTime() + daysAhead * 86_400_000), startsAtPrecision: StartPrecision.DATE_TIME,
      endsAt: null, endsAtPrecision: null,
      locksAt: new Date(NOW.getTime() + daysAhead * 86_400_000),
      status: SeasonSlotStatus.SCHEDULED,
      statusSetAt: null,
      seriesFormat: SeriesFormat.SINGLE_GAME,
      seriesGames: 1,
      pairing: SlotPairing.FIXED,
      isTestData: false,
      label: null,
      window: null,
    },
    sportLeagueId: NFL,
    sportLeagueSeasonId: SEASON,
    seasonCompetitionId: 'season-playoffs',
    sportEventId: PLAYOFFS,
  };
}

const SLOTS = [seasonSlot(WILD_CARD, 5), seasonSlot(CHAMPIONSHIP, 19), seasonSlot(SUPER_BOWL, 33)];
const PLAYOFF_EVENT: OfferableEvent = { id: PLAYOFFS, status: SportEventStatus.SCHEDULED, startDate: SLOTS[0].slot.startsAt as Date, participantCount: 14, playsMatches: true };

function offerings(templates: ContestConfigTemplate[]) {
  return eventLevelOfferingsOf(templates, SLOTS, new Map([[PLAYOFFS, PLAYOFF_EVENT]]), NOW);
}

function contest(id: string, contestType: ContestType, coveredSeasonSlotIds: string[], templateId = 'template-a'): RunningContestShape {
  return { ...buildContest({ id, leagueId: 'league-1', contestType, coveredSeasonSlotIds, sportEventIds: [PLAYOFFS], status: ContestStatus.OPEN }), templateId };
}

/** The ids of what the rule finds: the same preset's contest, and the other presets'. */
function found(contests: RunningContestShape[], target: Parameters<typeof contestsRunningOnSlots>[1]) {
  const running = contestsRunningOnSlots(contests, target);
  return { samePreset: running.samePreset?.id ?? null, otherPresets: running.otherPresets.map((each) => each.id) };
}

const NOTHING = { samePreset: null, otherPresets: [] };

describe('offeringAtSlot', () => {
  it('takes the template\'s offering starting on the slot, not another of the same template', () => {
    const offering = offeringAtSlot(offerings([ROUND_PICK_EM]), ROUND_PICK_EM.id, 'slot-championship');

    expect(offering?.startingSlotId).toBe('slot-championship');
    expect(offering?.seasonSlotIds).toEqual(['slot-championship', 'slot-super-bowl']);
  });

  it('takes an all-listed template\'s one offering on the event when the slot is a later one it covers', () => {
    const offering = offeringAtSlot(offerings([WHOLE_PLAYOFF]), WHOLE_PLAYOFF.id, 'slot-super-bowl');

    expect(offering?.seasonSlotIds).toEqual(['slot-wild-card', 'slot-championship', 'slot-super-bowl']);
  });

  it('finds nothing for a slot the template does not cover, or another template\'s offering', () => {
    const all = offerings([SUPER_BOWL_CARD, ROUND_PICK_EM]);

    expect(offeringAtSlot(all, SUPER_BOWL_CARD.id, 'slot-wild-card')).toBeNull();
    expect(offeringAtSlot(all, 'template-elsewhere', 'slot-super-bowl')).toBeNull();
  });
});

describe('contestsRunningOnSlots', () => {
  it('does not take a whole-playoff contest for the Super Bowl\'s, though both are on the playoffs event', () => {
    const wholePlayoff = contest('contest-whole', ContestType.CLUTCH_CARD, ['slot-wild-card', 'slot-championship', 'slot-super-bowl']);

    expect(found([wholePlayoff], { contestType: ContestType.CLUTCH_CARD, templateId: 'template-a', seasonSlotIds: ['slot-super-bowl'] })).toEqual(NOTHING);
  });

  it('takes a contest of the same type and preset on exactly the slots, in any order, and not one of another type', () => {
    const pickEm = contest('contest-pick-em', ContestType.PICK_EM, ['slot-super-bowl', 'slot-championship']);
    const card = contest('contest-card', ContestType.CLUTCH_CARD, ['slot-super-bowl', 'slot-championship']);

    expect(found([pickEm, card], { contestType: ContestType.CLUTCH_CARD, templateId: 'template-a', seasonSlotIds: ['slot-championship', 'slot-super-bowl'] })).toEqual({ samePreset: 'contest-card', otherPresets: [] });
  });

  it('puts a contest of the same type from another preset on the slots apart from the same preset\'s, as one to warn of rather than refuse', () => {
    const straightUp = contest('contest-straight-up', ContestType.PICK_EM, ['slot-super-bowl'], 'template-straight-up');
    const confidence = contest('contest-confidence', ContestType.PICK_EM, ['slot-super-bowl'], 'template-confidence');

    expect(found([straightUp, confidence], { contestType: ContestType.PICK_EM, templateId: 'template-confidence', seasonSlotIds: ['slot-super-bowl'] })).toEqual({ samePreset: 'contest-confidence', otherPresets: ['contest-straight-up'] });
    expect(found([straightUp], { contestType: ContestType.PICK_EM, templateId: 'template-escalating', seasonSlotIds: ['slot-super-bowl'] })).toEqual({ samePreset: null, otherPresets: ['contest-straight-up'] });
  });

  it('does not take a contest on fewer or more slots than the target, so a later starting week is another contest', () => {
    const fromWeekOne = contest('contest-week-1', ContestType.SURVIVOR, ['slot-wild-card', 'slot-championship', 'slot-super-bowl']);

    expect(found([fromWeekOne], { contestType: ContestType.SURVIVOR, templateId: 'template-a', seasonSlotIds: ['slot-championship', 'slot-super-bowl'] })).toEqual(NOTHING);
    expect(found([fromWeekOne], { contestType: ContestType.SURVIVOR, templateId: 'template-b', seasonSlotIds: ['slot-wild-card', 'slot-championship', 'slot-super-bowl', 'slot-pro-bowl'] })).toEqual(NOTHING);
  });

  it('takes a squares contest only on the same Game when the target names one, and on any Game of the slots when it names none, as an offering does', () => {
    const onGameOne = { ...contest('contest-squares', ContestType.SQUARES, ['slot-super-bowl']), squaresGame: { sportEventRoundMatchGameId: 'game-1' } };

    expect(found([onGameOne], { contestType: ContestType.SQUARES, templateId: 'template-a', seasonSlotIds: ['slot-super-bowl'], sportEventRoundMatchGameId: 'game-1' }).samePreset).toBe('contest-squares');
    expect(found([onGameOne], { contestType: ContestType.SQUARES, templateId: 'template-a', seasonSlotIds: ['slot-super-bowl'], sportEventRoundMatchGameId: 'game-2' })).toEqual(NOTHING);
    expect(found([onGameOne], { contestType: ContestType.SQUARES, templateId: 'template-a', seasonSlotIds: ['slot-super-bowl'] }).samePreset).toBe('contest-squares');
  });
});

describe('unconfirmedOtherPresets', () => {
  it('leaves only the other presets\' contests the commissioner has not confirmed, so a contest set up after the warning still stops the create', () => {
    const running = contestsRunningOnSlots([
      contest('contest-straight-up', ContestType.PICK_EM, ['slot-super-bowl'], 'template-straight-up'),
      contest('contest-escalating', ContestType.PICK_EM, ['slot-super-bowl'], 'template-escalating'),
    ], { contestType: ContestType.PICK_EM, templateId: 'template-confidence', seasonSlotIds: ['slot-super-bowl'] });

    expect(unconfirmedOtherPresets(running, []).map((each) => each.id)).toEqual(['contest-straight-up', 'contest-escalating']);
    expect(unconfirmedOtherPresets(running, ['contest-straight-up']).map((each) => each.id)).toEqual(['contest-escalating']);
    expect(unconfirmedOtherPresets(running, ['contest-straight-up', 'contest-escalating'])).toEqual([]);
  });
});

/** The offerings service over the playoffs: the league's contests, its templates, and one contest it can find with its configuration. */
function service(leagueContests: RunningContestShape[], templates: ContestConfigTemplate[] = [WHOLE_PLAYOFF, SUPER_BOWL_CARD], options: { eventStatus?: SportEventStatus; found?: Contest | null; configured?: Pick<ContestConfiguration, 'templateId' | 'rules'>; salaryCaps?: Readonly<Record<string, number>>; prices?: number[]; superBowlEventId?: string; slots?: OfferableSeasonSlot[]; sportLeaguesUsed?: string[] } = {}) {
  // The Super Bowl on an event of its own, where a case needs a second event.
  const slots = (options.slots ?? SLOTS).map((row) => (options.superBowlEventId !== undefined && row.slot.id === 'slot-super-bowl' ? { ...row, sportEventId: options.superBowlEventId } : row));
  // The event store behind the reader holds nothing: the two reads offerings make answer the playoffs.
  const store = new InMemorySportEvents();
  const reader = createContestSportEventReader({
    sportEvents: store.sportEventRepo(),
    field: store.fieldRepo(),
    tiers: store.tierRepo(), setSlots: store.setSlots(),
    valuations: store.valuationRepo(),
    playerSets: { findBuiltSlotIds: async () => new Set<string>() },
    eventGames: new EventGamesReader({ matches: store.matchRepo(), games: store.gameRepo() }),
    rounds: store.roundRepo(),
    seats: { ...NO_BRACKET_SEATS.seats, findForEvents: async () => new Map() },
  });
  const eventState = (id: string): ContestCreateSportEventState => ({
    ...PLAYOFF_EVENT, id, name: 'NFL Playoffs', weekName: null, status: options.eventStatus ?? PLAYOFF_EVENT.status, sport: Sport.FOOTBALL, sportLeagueId: NFL, sportLeagueSeasonId: SEASON, championshipYear: 2026,
    slotDefinitionIds: slots.filter((row) => row.sportEventId === id).map((row) => row.slot.slotDefinitionId), participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD,
  });
  const deps = {
    contests: fakeContestRepo({
      findRunningShapesByLeague: jest.fn(async (_leagueId: string, _now: Date) => leagueContests),
      findWithSportById: jest.fn(async (_id: string) => options.found ?? null),
      findSportLeagueIdsByYear: jest.fn(async (_leagueId: string, _championshipYear: number) => options.sportLeaguesUsed ?? []),
    }),
    contestTypeDefinitions,
    scoringFamilyDefinitions,
    contestSetups: fakeContestSetupRepo({
      findSetupById: jest.fn(async (id: string) => templates.find((each) => each.id === id) ?? null),
      findActiveSetupsOfLeagues: jest.fn(async (_sportLeagueIds: readonly string[]) => templates),
    }),
    configurations: fakeContestConfigurationRepo({
      findForEditByContest: jest.fn(async (contestId: string) => ({ id: 'configuration-1', contestId, templateId: FROM_ROUND_CARD.id, rules: testRules(ContestType.CLUTCH_CARD), ...options.configured, maxEntriesPerSquad: 1, scoring: CLUTCH_SCORING, tiebreaker: null, coverageMode: TemplateCoverageMode.FROM_SLOT, createdAt: NOW, updatedAt: NOW })),
    }),
    // No tiers placed and every pool valued, unless a case prices the starts.
    tiers: stubInstance(SportEventTierService, {
      tierSizes: jest.fn(async (asks: readonly unknown[]) => asks.map((): number[] => [])),
      salaryCapOfEach: jest.fn(async (asks: readonly { sportEventId: string }[]) => asks.map(({ sportEventId }) => options.salaryCaps?.[sportEventId] ?? null)),
    }),
    seasons: {
      findCurrentSeasonSlots: jest.fn(async (_slotDefinitionIds: readonly string[]) => slots),
      findCoverableSlots: jest.fn(async (_sportLeagueSeasonId: string, _slotDefinitionIds: readonly string[]) => slots.map(({ slot, seasonCompetitionId, sportEventId }) => ({
        id: slot.id, slotDefinitionId: slot.slotDefinitionId, seasonCompetitionId, sportEventId, isTestData: slot.isTestData, status: slot.status, locksAt: slot.locksAt, startsAt: slot.startsAt, label: slot.label,
      }))),
    },
    sportEventReader: {
      ...reader,
      findByIds: jest.fn(async (sportEventIds: readonly string[]): Promise<ContestCreateSportEventState[]> => sportEventIds.map(eventState)),
      findById: jest.fn(async (sportEventId: string) => eventState(sportEventId)),
      findSlots: jest.fn(async (sportEventIds: readonly string[]) => new Map(sportEventIds.map((id) => [id, slots.filter((row) => row.sportEventId === id).map((row) => row.slot)]))),
      findActiveFieldPrices: jest.fn(async (asks: readonly unknown[]) => asks.map(() => options.prices ?? [])),
    },
    // An event page's Start shows no count of who is covered.
    offeringParticipants: { counted: unexercised('OfferingParticipantsReader.counted'), namesOf: unexercised('OfferingParticipantsReader.namesOf') },
    leagues: { findById: async () => null },
    cups: { ensureCups: async () => undefined },
    planEntitlements: platinumEntitlements(),
    clutchCardOffering: { findOfferingLeagueIds: jest.fn(async (ids: readonly string[]) => new Set(ids)), holdOfferedScoringProfileId: async () => null },
    squadsYetToEnter: { ofContest: async () => ({ squadsYetToEnter: [], nobodyHasEntered: false }), ofContestJustOpened: async () => ({ squadsYetToEnter: [], nobodyHasEntered: true }) },
    pollSizes: NO_POLL_SIZES,
    closedYears: { findYearNumbers: async () => [] },
    eventLists: new ReadCache<KeptRead<ContestEventList>>(30_000),
    domainEvents: testDomainEvents(),
    now: () => NOW,
  } satisfies ContestManagementServiceDeps;
  return { deps, service: new ContestManagementService(deps) };
}

describe('ContestManagementService.offeringAtSlot', () => {

  it('lets a league with a whole-playoff Clutch Card still set up the Super Bowl\'s', async () => {
    const { deps, service: management } = service([contest('contest-whole', ContestType.CLUTCH_CARD, ['slot-wild-card', 'slot-championship', 'slot-super-bowl'])]);

    const read = await management.offeringAtSlot({ leagueId: 'league-1', templateId: SUPER_BOWL_CARD.id, seasonSlotId: 'slot-super-bowl' });

    expect(read.offering?.seasonSlotIds).toEqual(['slot-super-bowl']);
    expect(read.existingContestId).toBeNull();
    // The one template asked about is read, never the league's others.
    expect(deps.contestSetups.findSetupById).toHaveBeenCalledWith(SUPER_BOWL_CARD.id);
    expect(deps.contestSetups.findActiveSetupsOfLeagues).not.toHaveBeenCalled();
    expect(deps.contests.findRunningShapesByLeague).toHaveBeenCalledWith('league-1', NOW);
  });

  it('names the league\'s contest of the offering\'s preset on exactly its slots, and none to warn of', async () => {
    const { service: management } = service([contest('contest-sb', ContestType.CLUTCH_CARD, ['slot-super-bowl'], SUPER_BOWL_CARD.id)]);

    const read = await management.offeringAtSlot({ leagueId: 'league-1', templateId: SUPER_BOWL_CARD.id, seasonSlotId: 'slot-super-bowl' });

    expect([read.existingContestId, read.sameFormatRunning]).toEqual(['contest-sb', []]);
  });

  it('names a contest of the same format from another preset on the slots as one to warn of, not as the contest running the offering', async () => {
    const { service: management } = service([contest('contest-sb', ContestType.CLUTCH_CARD, ['slot-super-bowl'], 'template-other-card')]);

    const read = await management.offeringAtSlot({ leagueId: 'league-1', templateId: SUPER_BOWL_CARD.id, seasonSlotId: 'slot-super-bowl' });

    expect([read.existingContestId, read.sameFormatRunning]).toEqual([null, [{ contestId: 'contest-sb', templateId: 'template-other-card' }]]);
    // Another preset's contest is warned of, never a reason the league cannot set this one up.
    expect(read.setUpRefusal).toBeNull();
  });

  it('answers no offering and no contest for a template it cannot find or one with no offering on the slot, reading no contests', async () => {
    const { deps, service: management } = service([contest('contest-sb', ContestType.CLUTCH_CARD, ['slot-super-bowl'])]);

    expect(await management.offeringAtSlot({ leagueId: 'league-1', templateId: 'template-gone', seasonSlotId: 'slot-super-bowl' })).toEqual({ offering: null, existingContestId: null, sameFormatRunning: [], setUpRefusal: null });
    expect(await management.offeringAtSlot({ leagueId: 'league-1', templateId: SUPER_BOWL_CARD.id, seasonSlotId: 'slot-wild-card' })).toEqual({ offering: null, existingContestId: null, sameFormatRunning: [], setUpRefusal: null });
    expect(deps.contests.findRunningShapesByLeague).not.toHaveBeenCalled();
  });

  /** A league with squares on the named games of Championship Weekend, `openGameIds` of them still to lock, asked about its squares offering there. */
  function squaresOn(takenGameIds: readonly string[], openGameIds: string[]) {
    const squares = { ...template('squares-round', ContestType.SQUARES, TemplateCoverageMode.ONE_SLOT, [CHAMPIONSHIP]), rules: testRules(ContestType.SQUARES) };
    const taken = takenGameIds.map((gameId) => ({ ...contest(`contest-${gameId}`, ContestType.SQUARES, ['slot-championship'], squares.id), squaresGame: { sportEventRoundMatchGameId: gameId } }));
    const { deps, service: management } = service(taken, [squares]);
    const findSquaresGameIdsInSlot = jest.fn(async (_sportEventId: string, _seasonSlotId: string, _now: Date) => openGameIds);
    Object.assign(deps.sportEventReader, { findSquaresGameIdsInSlot });
    return { findSquaresGameIdsInSlot, read: () => management.offeringAtSlot({ leagueId: 'league-1', templateId: squares.id, seasonSlotId: 'slot-championship' }) };
  }

  it('lets a league with squares on one game of the slot set up another while one of its games is free, still naming the contest it has', async () => {
    const { findSquaresGameIdsInSlot, read } = squaresOn(['game-1'], ['game-1', 'game-2']);

    const { setUpRefusal, existingContestId } = await read();

    expect([setUpRefusal, existingContestId]).toEqual([null, 'contest-game-1']);
    expect(findSquaresGameIdsInSlot).toHaveBeenCalledWith(PLAYOFF_EVENT.id, 'slot-championship', NOW);
  });

  it.each([
    ['every game of the slot still to lock has the league\'s squares', ['game-1', 'game-2'], ['game-1', 'game-2']],
    ['the only games without its squares have locked', ['game-1'], ['game-1']],
    ['no game of the slot is left to choose', ['game-1'], []],
  ])('answers that the league already has squares when %s', async (_when, taken, open) => {
    const { setUpRefusal, existingContestId } = await squaresOn(taken, open).read();

    expect([setUpRefusal, existingContestId]).toEqual([LeagueOfferRefusal.ALREADY_RUNNING, 'contest-game-1']);
  });

  it('lets a league with no squares on the slot set them up, reading none of its games', async () => {
    const { findSquaresGameIdsInSlot, read } = squaresOn([], ['game-1']);

    expect((await read()).setUpRefusal).toBeNull();
    expect(findSquaresGameIdsInSlot).not.toHaveBeenCalled();
  });

  it('answers that the league already has the contest, before its plan\'s limit, when both would stop it', async () => {
    const fifty = Array.from({ length: 50 }, (_, index) => `sport-league-${String(index)}`);
    const { service: management } = service([contest('contest-sb', ContestType.CLUTCH_CARD, ['slot-super-bowl'], SUPER_BOWL_CARD.id)], undefined, { sportLeaguesUsed: fifty });

    const read = await management.offeringAtSlot({ leagueId: 'league-1', templateId: SUPER_BOWL_CARD.id, seasonSlotId: 'slot-super-bowl' });

    expect([read.setUpRefusal, read.existingContestId]).toEqual([LeagueOfferRefusal.ALREADY_RUNNING, 'contest-sb']);
  });

  it('answers that the plan has no room when the event\'s championship year already uses the plan\'s sports leagues a year in other leagues, as createContest refuses', async () => {
    // Platinum allows 50 sports leagues a year: the year uses all 50, none of them the NFL.
    const fifty = Array.from({ length: 50 }, (_, index) => `sport-league-${String(index)}`);
    const { deps, service: management } = service([], undefined, { sportLeaguesUsed: fifty });

    const read = await management.offeringAtSlot({ leagueId: 'league-1', templateId: SUPER_BOWL_CARD.id, seasonSlotId: 'slot-super-bowl' });

    expect(read.setUpRefusal).toBe(LeagueOfferRefusal.SPORTS_LEAGUE_LIMIT_REACHED);
    expect(deps.contests.findSportLeagueIdsByYear).toHaveBeenCalledWith('league-1', 2026);
    // The year comes from the event the offerings were read with: the event is not read again.
    expect(deps.sportEventReader.findById).not.toHaveBeenCalled();
  });

  it('answers that the plan has room when the full year already uses the offering\'s own sports league, or has room to spare', async () => {
    const usesNfl = [NFL, ...Array.from({ length: 49 }, (_, index) => `sport-league-${String(index)}`)];
    const { service: atCap } = service([], undefined, { sportLeaguesUsed: usesNfl });
    const { service: roomy } = service([], undefined, { sportLeaguesUsed: ['sport-league-1'] });

    expect((await atCap.offeringAtSlot({ leagueId: 'league-1', templateId: SUPER_BOWL_CARD.id, seasonSlotId: 'slot-super-bowl' })).setUpRefusal).toBeNull();
    expect((await roomy.offeringAtSlot({ leagueId: 'league-1', templateId: SUPER_BOWL_CARD.id, seasonSlotId: 'slot-super-bowl' })).setUpRefusal).toBeNull();
  });
});

describe('ContestManagementService.chosenGameChoices', () => {
  const SQUARES_ON_LATE_ROUNDS = { ...template('squares-late-rounds', ContestType.SQUARES, TemplateCoverageMode.ONE_SLOT, [CHAMPIONSHIP, SUPER_BOWL]), rules: testRules(ContestType.SQUARES) };

  /** A Game of the playoffs in one of its slots. */
  function gameIn(slotDefinition: ContestTemplateSlot, id: string): SquaresGameChoice {
    const match = legacyMatch({ id: `match-${id}`, sportEventId: PLAYOFFS, slot: { ...roundSlot(slotDefinition.slotKind), seasonSlotId: `slot-${slotDefinition.id}` } });
    return { match, game: { ...expectDefined(match.games[0]), id } };
  }

  /** A league's squares of a preset on one Game of a slot. */
  function squaresOnGame(gameId: string, slotDefinition: ContestTemplateSlot, templateId = SQUARES_ON_LATE_ROUNDS.id): RunningContestShape {
    return { ...contest(`contest-${gameId}`, ContestType.SQUARES, [`slot-${slotDefinition.id}`], templateId), squaresGame: { sportEventRoundMatchGameId: gameId } };
  }

  /** In the order the event games reader gives them, the final's first. */
  const GAMES = [gameIn(SUPER_BOWL, 'game-final'), gameIn(CHAMPIONSHIP, 'game-afc'), gameIn(CHAMPIONSHIP, 'game-nfc')];

  async function choicesOf(contests: RunningContestShape[], games = GAMES) {
    const { deps, service: management } = service(contests, [SQUARES_ON_LATE_ROUNDS]);
    Object.assign(deps.sportEventReader, { findSquaresGameChoices: jest.fn(async (_sportEventId: string, _now: Date) => games) });
    const { games: free, usedGames, defaultGameId, setUpRefusal } = await management.chosenGameChoices({ leagueId: 'league-1', sportEventId: PLAYOFFS, templateId: SQUARES_ON_LATE_ROUNDS.id });
    return { free: free.map(({ game }) => game.id), used: usedGames.map(({ game, existingContestId }) => [game.id, existingContestId]), defaultGameId, setUpRefusal };
  }

  it('starts on the first game of the list while the league has used none', async () => {
    expect(await choicesOf([])).toEqual({ free: ['game-final', 'game-afc', 'game-nfc'], used: [], defaultGameId: 'game-final', setUpRefusal: null });
  });

  it('lists a game the league has the preset on apart from the free ones, naming its contest, and starts on the next free one', async () => {
    expect(await choicesOf([squaresOnGame('game-final', SUPER_BOWL), squaresOnGame('game-afc', CHAMPIONSHIP)]))
      .toEqual({ free: ['game-nfc'], used: [['game-final', 'contest-game-final'], ['game-afc', 'contest-game-afc']], defaultGameId: 'game-nfc', setUpRefusal: null });
  });

  it('starts on no game, and says the league already has the contest, once every game is used', async () => {
    const all = [squaresOnGame('game-final', SUPER_BOWL), squaresOnGame('game-afc', CHAMPIONSHIP), squaresOnGame('game-nfc', CHAMPIONSHIP)];

    expect(await choicesOf(all)).toMatchObject({ free: [], defaultGameId: null, setUpRefusal: LeagueOfferRefusal.ALREADY_RUNNING });
  });

  it('leaves a game free that only another preset\'s contest is on, which createContest takes once confirmed', async () => {
    expect(await choicesOf([squaresOnGame('game-final', SUPER_BOWL, 'squares-other')])).toMatchObject({ used: [], defaultGameId: 'game-final' });
  });

  it('leaves out a game in a slot the preset does not cover, which createContest refuses', async () => {
    expect((await choicesOf([], [gameIn(WILD_CARD, 'game-wild-card'), ...GAMES])).free).toEqual(['game-final', 'game-afc', 'game-nfc']);
  });

  it('gives no reason when the event has no game left, since the league\'s contests are not why', async () => {
    expect(await choicesOf([], [])).toEqual({ free: [], used: [], defaultGameId: null, setUpRefusal: null });
  });

  it.each([
    ['a preset of a contest type not played on one game', SUPER_BOWL_CARD, {}, 'CONTEST_SQUARES_GAME_INVALID'],
    ['a preset no longer offered, as createContest does', { ...SQUARES_ON_LATE_ROUNDS, active: false }, {}, 'CONTEST_CONFIGURATION_INVALID'],
    ['a preset of another sport league', { ...SQUARES_ON_LATE_ROUNDS, sportLeagueId: 'sport-league-nba' }, {}, 'CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH'],
    ['an event not released yet', SQUARES_ON_LATE_ROUNDS, { eventStatus: SportEventStatus.DRAFT }, 'SPORT_EVENT_NOT_RELEASED'],
  ])('refuses %s rather than answering no games', async (_what, asked, options, code) => {
    const { service: management } = service([], [asked], options);

    await expect(management.chosenGameChoices({ leagueId: 'league-1', sportEventId: PLAYOFFS, templateId: asked.id })).rejects.toMatchObject({ code });
  });

  it('refuses a preset that does not exist', async () => {
    await expect(service([], []).service.chosenGameChoices({ leagueId: 'league-1', sportEventId: PLAYOFFS, templateId: 'template-gone' })).rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_NOT_FOUND' });
  });
});

describe('ContestManagementService.listContestStarts', () => {
  /** A Clutch Card in Set up from the from-any-round preset, starting at the Wild Card. */
  function moving(overrides: Partial<Contest> = {}): Contest {
    const wildCard = SLOTS[0].slot;
    return buildContest({
      id: 'contest-moving', leagueId: 'league-1', contestType: ContestType.CLUTCH_CARD, sportLeagueSeasonId: SEASON, status: ContestStatus.DRAFT,
      coveredSeasonSlotIds: ['slot-wild-card', 'slot-championship', 'slot-super-bowl'],
      coveredSlots: [{ contestSeasonSlotId: 'contest-slot-1', seasonSlotId: wildCard.id, slotDefinitionId: wildCard.slotDefinitionId, key: wildCard.key, name: wildCard.name, slotKind: wildCard.slotKind, seriesFormat: wildCard.seriesFormat, canEndTied: false, periods: null, weekNumber: null, status: wildCard.status, startsAt: wildCard.startsAt, endsAt: null, locksAt: wildCard.locksAt, isTestData: false, gamesSettled: false, isAfterEnd: false, sportEventId: PLAYOFFS, competitionCode: 'PLAYOFFS', competitionName: null, playOrder: 0 }],
      ...overrides,
    });
  }

  it('lists its preset\'s open starts in its Season, its own marked current, leaving out one the league already runs another contest of the preset on and other presets\' starts', async () => {
    const own = { ...moving(), templateId: FROM_ROUND_CARD.id };
    const fromChampionship = contest('contest-from-championship', ContestType.CLUTCH_CARD, ['slot-championship', 'slot-super-bowl'], FROM_ROUND_CARD.id);
    const { service: management } = service([own, fromChampionship], [FROM_ROUND_CARD, SUPER_BOWL_CARD], { found: moving() });

    const starts = await management.listContestStarts('league-1', 'contest-moving');

    expect(starts.map((start) => [start.startingSlotId, start.label, start.isCurrent])).toEqual([
      ['slot-wild-card', 'Wild Card to Super Bowl', true],
      ['slot-super-bowl', 'Super Bowl', false],
    ]);
  });

  it('leaves out another event\'s start whose salary cap no roster of the budget contest\'s size fits under, as moving there is refused', async () => {
    const budget = moving({ contestType: ContestType.BUDGET_PICK, coveredSeasonSlotIds: ['slot-wild-card'] });
    const { service: management } = service([{ ...budget, templateId: ROUND_BUDGET.id }], [ROUND_BUDGET], {
      found: budget,
      configured: { templateId: ROUND_BUDGET.id, rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 } },
      superBowlEventId: 'event-super-bowl',
      // Two players at 20 and 30 fit the playoffs' cap of 100, not the Super Bowl's of 40.
      salaryCaps: { [PLAYOFFS]: 100, 'event-super-bowl': 40 },
      prices: [20, 30],
    });

    const starts = await management.listContestStarts('league-1', 'contest-moving');

    expect(starts.map((start) => [start.startingSlotId, start.isCurrent])).toEqual([['slot-wild-card', true], ['slot-championship', false]]);
  });

  it('lists starts that begin together in their starting slots\' play order', async () => {
    const together = [...SLOTS].reverse().map((row) => ({ ...row, slot: { ...row.slot, startsAt: SLOTS[0].slot.startsAt, locksAt: SLOTS[0].slot.locksAt } }));
    const { service: management } = service([], [ONE_ROUND_CARD], { found: moving(), configured: { templateId: ONE_ROUND_CARD.id, rules: testRules(ContestType.CLUTCH_CARD) }, slots: together });

    const starts = await management.listContestStarts('league-1', 'contest-moving');

    expect(starts.map((start) => start.startingSlotId)).toEqual(['slot-wild-card', 'slot-championship', 'slot-super-bowl']);
  });

  it('lists no start on a slot no event plays yet', async () => {
    const unplayed = SLOTS.map((row) => (row.slot.id === 'slot-super-bowl' ? { ...row, sportEventId: null } : row));
    const { service: management } = service([], [ONE_ROUND_CARD], { found: moving(), configured: { templateId: ONE_ROUND_CARD.id, rules: testRules(ContestType.CLUTCH_CARD) }, slots: unplayed });

    const starts = await management.listContestStarts('league-1', 'contest-moving');

    expect(starts.map((start) => start.startingSlotId)).toEqual(['slot-wild-card', 'slot-championship']);
  });

  it('fails the read, rather than leaving a start out, when a check fails for a reason that is no refusal', async () => {
    const { deps, service: management } = service([], [FROM_ROUND_CARD], { found: moving() });
    jest.mocked(deps.tiers.tierSizes).mockRejectedValue(new Error('tiers unreadable'));

    await expect(management.listContestStarts('league-1', 'contest-moving')).rejects.toThrow('tiers unreadable');
  });

  it('fails the read for a contest with no configuration, which every contest is created with', async () => {
    const { deps, service: management } = service([], [FROM_ROUND_CARD], { found: moving() });
    jest.mocked(deps.configurations.findForEditByContest).mockResolvedValue(null);

    await expect(management.listContestStarts('league-1', 'contest-moving')).rejects.toThrow('Contest contest-moving has no configuration');
  });

  it('lists none while the event cannot take a contest yet, nor for a contest of another Season', async () => {
    const notReleased = service([], [FROM_ROUND_CARD], { found: moving(), eventStatus: SportEventStatus.DRAFT }).service;
    const otherSeason = service([], [FROM_ROUND_CARD], { found: moving({ sportLeagueSeasonId: 'season-2025' }) }).service;

    expect(await notReleased.listContestStarts('league-1', 'contest-moving')).toEqual([]);
    expect(await otherSeason.listContestStarts('league-1', 'contest-moving')).toEqual([]);
  });

  it('lists none, reading no offerings, for a contest whose event can no longer change: open, or squares', async () => {
    for (const found of [moving({ status: ContestStatus.OPEN }), moving({ contestType: ContestType.SQUARES })]) {
      const { deps, service: management } = service([], [FROM_ROUND_CARD], { found });

      expect(await management.listContestStarts('league-1', 'contest-moving')).toEqual([]);
      expect(deps.contestSetups.findActiveSetupsOfLeagues).not.toHaveBeenCalled();
    }
  });

  it('answers 404 for a contest it cannot find or one of another league', async () => {
    for (const found of [null, moving({ leagueId: 'league-2' })]) {
      const { service: management } = service([], [FROM_ROUND_CARD], { found });

      await expect(management.listContestStarts('league-1', 'contest-moving')).rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND' });
    }
  });
});

describe('ContestManagementService.listContestEvents', () => {
  /** The ids of what each listed contest type's icon links to, by contest type. */
  const marks = ({ listings }: Awaited<ReturnType<ContestManagementService['listContestEvents']>>) =>
    listings.flatMap((listing) => listing.contestTypes.map((type) => [type.contestType, type.runningContestIds]));

  it('works the list out once for two leagues reading the same sport league, and marks only the asking league\'s own running contest', async () => {
    const running = contest('contest-sb', ContestType.CLUTCH_CARD, ['slot-super-bowl'], SUPER_BOWL_CARD.id);
    const { deps, service: management } = service([]);
    jest.mocked(deps.contests.findRunningShapesByLeague).mockImplementation(async (leagueId: string) => (leagueId === 'league-1' ? [running] : []));

    const first = await management.listContestEvents('league-1', NFL);
    const second = await management.listContestEvents('league-2', NFL);

    expect(deps.contestSetups.findActiveSetupsOfLeagues).toHaveBeenCalledTimes(1);
    expect(first.listings.map((listing) => [listing.event.id, listing.group])).toEqual([[PLAYOFFS, ContestEventGroup.READY]]);
    expect(marks(first)).toEqual([[ContestType.CLUTCH_CARD, ['contest-sb']]]);
    expect(marks(second)).toEqual([[ContestType.CLUTCH_CARD, []]]);
  });

  it('works the list out afresh inside a unit of work, which may hold writes no other read may share, and keeps nothing from it', async () => {
    const { deps, service: management } = service([]);

    await routeUnitOfWorkOverADouble().run(async () => {
      await management.listContestEvents('league-1', NFL);
      await management.listContestEvents('league-1', NFL);
    });
    await management.listContestEvents('league-1', NFL);

    expect(deps.contestSetups.findActiveSetupsOfLeagues).toHaveBeenCalledTimes(3);
  });

  it('marks no running contest on an event that is only coming soon, where no contest can be set up yet', async () => {
    const running = contest('contest-sb', ContestType.CLUTCH_CARD, ['slot-super-bowl'], SUPER_BOWL_CARD.id);
    const { service: management } = service([running], [WHOLE_PLAYOFF, SUPER_BOWL_CARD], { eventStatus: SportEventStatus.DRAFT });

    const list = await management.listContestEvents('league-1', NFL);

    expect(list.listings.map((listing) => listing.group)).toEqual([ContestEventGroup.COMING_SOON]);
    expect(marks(list)).toEqual([[ContestType.CLUTCH_CARD, []]]);
  });

  it.each([
    ['locks before it starts', -5],
    ['locks after its day-only start', 180],
  ])('says to read the list again when a slot it offers locks, where it %s, and then works it out afresh rather than answering the copy it kept (#4401)', async (_when, lockMinutesOn) => {
    const start = expectDefined(SLOTS[0].slot.startsAt);
    const lock = new Date(start.getTime() + lockMinutesOn * 60_000);
    const slots = SLOTS.map((row, index) => (index === 0 ? { ...row, slot: { ...row.slot, locksAt: lock } } : row));
    // Ten seconds before the lock: the start is still ahead in the first case, and past in the second.
    const clock = { now: new Date(lock.getTime() - 10_000) };
    const { deps } = service([], [FROM_ROUND_CARD], { slots });
    const management = new ContestManagementService({ ...deps, now: () => clock.now });

    const before = await management.listContestEvents('league-1', NFL);
    clock.now = new Date(lock.getTime() - 1);
    const stillBefore = await management.listContestEvents('league-1', NFL);
    expect(deps.contestSetups.findActiveSetupsOfLeagues).toHaveBeenCalledTimes(1);
    clock.now = lock;
    await management.listContestEvents('league-1', NFL);

    expect([before, stillBefore].map(({ times }) => times.checkAgainAt)).toEqual([lock, lock]);
    expect(deps.contestSetups.findActiveSetupsOfLeagues).toHaveBeenCalledTimes(2);
  });

  it('sends the Coming soon window it lists by, and no later start when every waiting event is listed', async () => {
    const { service: management } = service([]);

    const list = await management.listContestEvents('league-1', NFL);

    expect(list).toMatchObject({ comingSoonWithinWeeks: COMING_SOON_WITHIN_WEEKS, nextLaterStartDate: null });
  });
});

describe('ContestManagementService.listOfferingParticipants', () => {
  it('names who a contest on the asked event and slots covers, reading none of the league\'s contests or templates', async () => {
    const { deps } = service([]);
    const teams = [{ participantId: 'team-buf', name: 'Buffalo Bills' }];
    const namesOf = jest.fn(async (_event: Pick<ContestCreateSportEventState, 'id'>, _seasonSlotIds: readonly string[]) => teams);
    const management = new ContestManagementService({ ...deps, offeringParticipants: { ...deps.offeringParticipants, namesOf } });

    await expect(management.listOfferingParticipants('league-1', { sportEventId: 'event-playoffs', seasonSlotIds: ['slot-super-bowl'] })).resolves.toEqual(teams);

    expect(namesOf).toHaveBeenCalledWith(expect.objectContaining({ id: 'event-playoffs' }), ['slot-super-bowl']);
    expect(deps.contests.findRunningShapesByLeague).not.toHaveBeenCalled();
    expect(deps.contestSetups.findActiveSetupsOfLeagues).not.toHaveBeenCalled();
  });

  it('refuses an event that does not exist with 404 SPORT_EVENT_NOT_FOUND, naming nobody', async () => {
    const { deps } = service([]);
    const management = new ContestManagementService({ ...deps, sportEventReader: { ...deps.sportEventReader, findById: async () => null } });

    await expect(management.listOfferingParticipants('league-1', { sportEventId: 'event-gone', seasonSlotIds: ['slot-super-bowl'] }))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_FOUND' });
  });
});
