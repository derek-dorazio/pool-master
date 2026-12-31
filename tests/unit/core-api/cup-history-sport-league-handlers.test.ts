import { AdminEntryReach } from '@poolmaster/shared/domain';
/**
 * The cup, history and sport league route handlers (#1482), called with a stand-in service: the
 * status each service error is sent with, what the plan hides, and that an error the handler does
 * not own reaches the global error handler unchanged.
 */
import { fakeLogger } from '../../support/fake-logger';
import { expect } from '@jest/globals';
import { AdminOverrideFact, AdminOverrideSubject, CupName, CupStatus, ContestType, PlanFeature, ProviderCode, ProviderSyncKind, SeasonScheduleState, SeasonSlotStatus, SeriesFormat, SlotKind, SlotPairing, Sport, type SportLeagueSeasonSlot, StartPrecision } from '@poolmaster/shared/domain';
import { SyncProviderChangeBlocker, SyncProviderChangeState, SyncSwitchNewProviderValue, SyncSwitchOverrideOutcome } from '@poolmaster/contract';
import type { SportLeagueListResponse } from '@poolmaster/shared/dto/sport-catalog.dto';
import { ReadCache } from '../../../packages/core-api/src/core/read-cache';
import { createCupHandlers } from '../../../packages/core-api/src/modules/cups/handler';
import { CupNotFoundError, type CupProjectionView, type SeasonCupView } from '../../../packages/core-api/src/modules/cups/cup-views';
import { CupCrownedError, CupService, CupSquadNotFoundError } from '../../../packages/core-api/src/modules/cups/service';
import { createHistoryHandlers } from '../../../packages/core-api/src/modules/history/handler';
import type { RecurringSportLeagueView, SquadAllTimeHistoryView, SquadYearHistoryView } from '../../../packages/core-api/src/modules/history/history-views';
import { HistorySquadNotFoundError, HistoryService } from '../../../packages/core-api/src/modules/history/service';
import { SportLeagueService, type SportLeagueSummary } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-service';
import { SportLeagueOverviewService } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-overview';
import { SportLeaguePageService } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-page';
import { SportLeagueSetupChecksService } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-setup-checks';
import { SeasonAdminService } from '../../../packages/core-api/src/modules/sport-catalog/season-admin-service';
import { SeasonScheduleStateService } from '../../../packages/core-api/src/modules/sport-catalog/season-schedule-state-service';
import { ProviderIdentityMappingService } from '../../../packages/core-api/src/modules/ingestion/provider-identity-mapping-service';
import { buildSportLeagueHandlers } from '../../../packages/core-api/src/modules/sport-leagues/handler';
import { buildCup, buildParticipant, buildSportLeague, buildSquad } from '../../factories';
import { mockFn } from '../../support/mock-fn';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { entitlementsWith } from '../../support/plan-entitlements';
import { stubInstance } from '../../support/stub-instance';
import { pageSyncProviders } from '../../support/selected-mapping';

const boom = new Error('database down');
const eagles = buildSquad({ id: 's1', name: 'Eagles' });
const cupView: SeasonCupView = {
  leagueId: 'league-1',
  cup: { id: 'cup-1', championshipYear: 2026, sportLeagueId: 'pga', sportLeagueName: 'PGA Tour', nameKind: CupName.SEASON, properName: null, status: CupStatus.OPEN },
  crownedAt: null,
  standings: [],
  contests: [],
  nextContestToCount: null,
  isSportLeagueDefault: true,
  isShown: true,
  isOver: false,
  expectedCrowning: { at: new Date('2026-08-30T23:00:00.000Z'), lastDay: null, event: { name: 'Tour Championship', weekName: null } },
  isRecentlyCrowned: false,
  isProjectionOffered: false,
};

describe('cup handlers', () => {
  const service = {
    listSeasonCups: jest.fn((..._args: unknown[]) => Promise.resolve([cupView])),
    getSquadPoints: jest.fn((..._args: unknown[]) => Promise.resolve({ cup: cupView.cup, squad: eagles, points: 12, contests: [] })),
    getProjection: jest.fn((..._args: unknown[]) => Promise.resolve<CupProjectionView>({ cup: buildCup({ id: 'cup-1' }), asOf: new Date('2026-08-29T18:00:00.000Z'), contests: [], standings: [] })),
  } satisfies Partial<CupService>;
  const handlers = createCupHandlers(stubInstance(CupService, service));
  const cupParams = { id: 'league-1', cupId: 'cup-1' };

  it('lists a season\'s cups', async () => {
    const cups = await callHandler(handlers.listCups, stubRequest({ params: { id: 'league-1' }, query: { championshipYear: 2026 } }));

    expect(cups.body).toMatchObject({ cups: [{
      id: 'cup-1', name: '2026 PGA Tour Season Cup', nameKind: CupName.SEASON, isShown: true,
      expectedCrowningAt: '2026-08-30T23:00:00.000Z', expectedCrowningDay: null, expectedCrowningEvent: { name: 'Tour Championship', weekName: null },
    }] });
    expect(service.listSeasonCups).toHaveBeenCalledWith('league-1', 2026);
  });

  it('answers a squad\'s points by cup id and a projection with each', async () => {
    const points = await callHandler(handlers.getCupSquadPoints, stubRequest({ params: { ...cupParams, squadId: 's1' } }));
    const projection = await callHandler(handlers.getCupProjection, stubRequest({ params: cupParams }));

    expect(service.getSquadPoints).toHaveBeenCalledWith('league-1', 'cup-1', 's1');
    expect(points.body).toMatchObject({ squadPoints: { cupId: 'cup-1', cupName: '2026 PGA Tour Season Cup', squadId: 's1', points: 12 } });
    expect(projection.body).toEqual({ projection: { cupId: 'cup-1', asOf: '2026-08-29T18:00:00.000Z', contests: [], standings: [] } });
  });

  it.each([
    ['a missing cup with 404', 'getCupProjection', 'getProjection', new CupNotFoundError('No cup'), 404],
    ['a missing squad with 404', 'getCupSquadPoints', 'getSquadPoints', new CupSquadNotFoundError('No squad'), 404],
    ['a projection of a crowned cup with 409', 'getCupProjection', 'getProjection', new CupCrownedError('Crowned'), 409],
  ] as const)('answers %s and the error\'s own code', async (_label, handler, method, error, status) => {
    const failing = createCupHandlers(stubInstance(CupService, { [method]: () => Promise.reject(error) }));

    const reply = await callHandler(failing[handler], stubRequest({ params: { ...cupParams, squadId: 's1' }, query: {} }));

    expect(reply).toMatchObject({ statusCode: status, body: { error: { code: error.code } } });
  });

  it('passes an unexpected cup failure on to the global error handler', async () => {
    const failing = createCupHandlers(stubInstance(CupService, { getProjection: () => Promise.reject(boom) }));

    await expect(callHandler(failing.getCupProjection, stubRequest({ params: cupParams }))).rejects.toBe(boom);
  });
});

describe('history handlers', () => {
  const thisYear = 2026;
  const recurringSportLeague: RecurringSportLeagueView = {
    sportLeagueId: 'pga',
    sportLeagueName: 'PGA Tour',
    recurringContests: [{
      templateId: 'masters-tiered',
      slotDefinitionIds: ['masters'],
      name: 'Masters Tiered',
      contestType: ContestType.TIERED,
      seasons: [{ seasonId: 'season-2026', seasonName: '2026', year: 2026, finishes: [{ id: 'contest-1', contestId: 'contest-1', place: 2, tied: true, rankedEntryCount: 9 }] }],
    }],
  };
  const service = {
    getPerpetualTrophies: jest.fn((..._args: unknown[]) => Promise.resolve([])),
    getRecords: jest.fn((..._args: unknown[]) => Promise.resolve([])),
    getSquadAllTimeHistory: jest.fn((..._args: unknown[]) => Promise.resolve<SquadAllTimeHistoryView>({
      squad: eagles,
      trophyCase: { lockedBy: null, medals: { firsts: 1, seconds: 0, thirds: 0, topTens: 1 }, trophies: [], plates: [] },
      recurringContests: { lockedBy: null, sportLeagues: [recurringSportLeague] },
      records: { lockedBy: PlanFeature.RECORD_BOOK, held: [] },
      years: { lockedBy: PlanFeature.PAST_YEARS, placed: [] },
    })),
    getSquadYearHistory: jest.fn((..._args: unknown[]) => Promise.resolve<SquadYearHistoryView>({
      squad: eagles,
      year: thisYear,
      isOver: false,
      championship: { lockedBy: null, place: null },
      cups: { lockedBy: PlanFeature.CUP_STANDINGS, places: [] },
      contests: { areCounted: true, results: [] },
    })),
    getSummary: jest.fn((..._args: unknown[]) => Promise.resolve({ tiles: [], years: [] })),
    listSquadCountedContests: jest.fn((..._args: unknown[]) => Promise.resolve([])),
    listSquadEnteredContests: jest.fn((..._args: unknown[]) => Promise.resolve([])),
    listContestYears: jest.fn((..._args: unknown[]) => Promise.resolve([2026, 2025])),
    listYearContests: jest.fn((..._args: unknown[]) => Promise.resolve([])),
    listYearFinishedContests: jest.fn((..._args: unknown[]) => Promise.resolve([
      { id: 'saved-1', contestId: null, name: 'Gone Tiers', contestType: ContestType.TIERED, sportLeagueName: 'PGA Tour', completedAt: new Date('2026-04-13T22:00:00.000Z'), rankedEntryCount: 9 },
    ])),
    listSquadLatestContests: jest.fn((..._args: unknown[]) => Promise.resolve({ contests: [], hasMore: true })),
    listRecentlyFinal: jest.fn((..._args: unknown[]) => Promise.resolve([])),
  } satisfies Partial<HistoryService>;
  const plan = (features: PlanFeature[]) => ({ forLeague: () => Promise.resolve(entitlementsWith(features)) });
  const handlers = createHistoryHandlers(stubInstance(HistoryService, service), plan([]));

  it('lists the league\'s perpetual trophies, records and summary', async () => {
    const params = { id: 'league-1' };

    expect((await callHandler(handlers.listPerpetualTrophies, stubRequest({ params }))).body).toEqual({ trophies: [] });
    expect((await callHandler(handlers.listRecords, stubRequest({ params }))).body).toEqual({ records: [] });
    expect((await callHandler(handlers.getHistorySummary, stubRequest({ params }))).body).toEqual({ summary: { tiles: [], years: [] } });
  });

  it('answers a team\'s year on the features the league\'s plan has, each section naming what locks it', async () => {
    const pro = createHistoryHandlers(stubInstance(HistoryService, service), plan([PlanFeature.CHAMPIONSHIP]));

    const year = await callHandler(pro.getSquadYearHistory, stubRequest({ params: { id: 'league-1', squadId: 's1' }, query: { year: thisYear } }));

    expect(service.getSquadYearHistory).toHaveBeenCalledWith('league-1', 's1', thisYear, new Set([PlanFeature.CHAMPIONSHIP]));
    expect(year.body).toEqual({ squadYearHistory: {
      squadId: 's1',
      squadName: 'Eagles',
      year: thisYear,
      isOver: false,
      championship: { lockedBy: null, place: null },
      cups: { lockedBy: PlanFeature.CUP_STANDINGS, places: [] },
      contests: { areCounted: true, results: [] },
    } });
  });

  it('answers a team\'s history over every year on the features the league\'s plan has, its recurring contests by sport league with each Season\'s finishes', async () => {
    const shelf = createHistoryHandlers(stubInstance(HistoryService, service), plan([PlanFeature.TROPHY_SHELF]));

    const allTime = await callHandler(shelf.getSquadAllTimeHistory, stubRequest({ params: { id: 'league-1', squadId: 's1' } }));

    expect(service.getSquadAllTimeHistory).toHaveBeenCalledWith('league-1', 's1', new Set([PlanFeature.TROPHY_SHELF]));
    expect(allTime.body).toEqual({ squadAllTimeHistory: {
      squadId: 's1',
      squadName: 'Eagles',
      trophyCase: { lockedBy: null, medals: { firsts: 1, seconds: 0, thirds: 0, topTens: 1 }, trophies: [], plates: [] },
      recurringContests: { lockedBy: null, sportLeagues: [{
        sportLeagueId: 'pga',
        sportLeagueName: 'PGA Tour',
        recurringContests: [{
          templateId: 'masters-tiered',
          slotDefinitionIds: ['masters'],
          name: 'Masters Tiered',
          contestType: 'TIERED',
          seasons: [{ seasonId: 'season-2026', seasonName: '2026', year: 2026, finishes: [{ id: 'contest-1', contestId: 'contest-1', place: 2, tied: true, rankedEntryCount: 9 }] }],
        }],
      }] },
      records: { lockedBy: PlanFeature.RECORD_BOOK, held: [] },
      years: { lockedBy: PlanFeature.PAST_YEARS, placed: [] },
    } });
  });

  it.each([
    ['getSquadAllTimeHistory', 'getSquadAllTimeHistory'],
    ['getSquadYearHistory', 'getSquadYearHistory'],
    ['listSquadCountedContests', 'listSquadCountedContests'],
    ['listSquadEnteredContests', 'listSquadEnteredContests'],
    ['getSquadLatestContests', 'listSquadLatestContests'],
    ['listRecentlyFinalContests', 'listRecentlyFinal'],
  ] as const)('%s answers a squad that is not in the league with 404 SQUAD_NOT_FOUND and passes anything else on', async (handler, method) => {
    const notFound = createHistoryHandlers(stubInstance(HistoryService, { [method]: () => Promise.reject(new HistorySquadNotFoundError('No squad')) }), plan([]));
    const broken = createHistoryHandlers(stubInstance(HistoryService, { [method]: () => Promise.reject(boom) }), plan([]));
    const request = () => stubRequest({ params: { id: 'league-1', squadId: 's1' }, query: { year: 2026 } });

    expect(await callHandler(notFound[handler], request())).toMatchObject({ statusCode: 404, body: { error: { code: 'SQUAD_NOT_FOUND' } } });
    await expect(callHandler(broken[handler], request())).rejects.toBe(boom);
  });

  it('lists the years the league has finished contests in, newest first', async () => {
    const answer = await callHandler(handlers.listContestFinishedYears, stubRequest({ params: { id: 'league-1' } }));

    expect(service.listContestYears).toHaveBeenCalledWith('league-1');
    expect(answer.body).toEqual({ years: [2026, 2025] });
  });

  it('lists a year\'s contests, a squad\'s counted ones with or without a place, and the ones it entered, each from its own service read', async () => {
    const params = { id: 'league-1', squadId: 's1' };

    const answers = [
      await callHandler(handlers.listYearContests, stubRequest({ params: { id: 'league-1' }, query: { year: 2026 } })),
      await callHandler(handlers.listSquadCountedContests, stubRequest({ params, query: { year: 2026, place: 1 } })),
      await callHandler(handlers.listSquadCountedContests, stubRequest({ params, query: { year: 2026 } })),
      await callHandler(handlers.listSquadEnteredContests, stubRequest({ params, query: { year: 2026 } })),
    ];

    expect(answers.map((answer) => answer.body)).toEqual(answers.map(() => ({ contests: [] })));
    expect(service.listYearContests).toHaveBeenCalledWith('league-1', 2026);
    expect(service.listSquadCountedContests.mock.calls).toEqual([['league-1', 's1', 2026, 1], ['league-1', 's1', 2026, null]]);
    expect(service.listSquadEnteredContests).toHaveBeenCalledWith('league-1', 's1', 2026);
  });

  it('lists a year\'s finished contests with no winners, one that is gone with no contest to link to', async () => {
    const answer = await callHandler(handlers.listYearFinishedContests, stubRequest({ params: { id: 'league-1' }, query: { year: 2026 } }));

    expect(service.listYearFinishedContests).toHaveBeenCalledWith('league-1', 2026);
    expect(answer.body).toEqual({ contests: [
      { id: 'saved-1', contestId: null, name: 'Gone Tiers', contestType: ContestType.TIERED, sportLeagueName: 'PGA Tour', completedAt: '2026-04-13T22:00:00.000Z', rankedEntryCount: 9 },
    ] });
  });

  it('answers a team\'s latest past contests and whether All shows more, and the recently final contests with finishOf\'s finish', async () => {
    const latest = await callHandler(handlers.getSquadLatestContests, stubRequest({ params: { id: 'league-1', squadId: 's1' } }));
    const recent = await callHandler(handlers.listRecentlyFinalContests, stubRequest({ params: { id: 'league-1' }, query: { finishOf: 's1' } }));

    expect(service.listSquadLatestContests).toHaveBeenCalledWith('league-1', 's1');
    expect(latest.body).toEqual({ contests: [], hasMore: true });
    expect(service.listRecentlyFinal).toHaveBeenCalledWith('league-1', 's1');
    expect(recent.body).toEqual({ contests: [] });
  });
});

describe('sport league handlers', () => {
  const AT = new Date('2026-01-01T00:00:00.000Z');
  const sportLeague: SportLeagueSummary = {
    ...buildSportLeague({ id: 'sl1', createdAt: AT, updatedAt: AT }),
    sport: Sport.GOLF, sportUrlSegment: 'golf', sportDisplayOrder: 4, participantCount: 1, sportEventCount: 0, contestTypes: [],
  };
  const participant = buildParticipant({ id: 'p1', sportLeagueId: 'sl1', ranking: 1, name: 'One', createdAt: AT, updatedAt: AT });
  const testSlot = {
    id: 'slot-1', slotDefinitionId: 'def-1', key: 'test-1', slotKind: SlotKind.TOURNAMENT, weekNumber: null, name: null,
    startsAt: AT, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: null, endsAtPrecision: null, locksAt: AT, status: SeasonSlotStatus.SCHEDULED, statusSetAt: null, seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1,
    pairing: SlotPairing.FIXED, isTestData: true, label: 'QA run', window: null,
  } satisfies SportLeagueSeasonSlot;
  const service = {
    listSportLeagues: jest.fn((..._args: unknown[]) => Promise.resolve([sportLeague])),
    getSportLeagueSettings: jest.fn((id: string) => Promise.resolve(id === 'sl1' ? sportLeague : null)),
    updateSportLeague: jest.fn((..._args: unknown[]) => Promise.resolve({ sportLeague, lockProfileChange: { events: 3, adminLocksMovedEarlier: 1 } })),
    deleteSportLeague: jest.fn((..._args: unknown[]) => Promise.resolve()),
    listParticipants: jest.fn((..._args: unknown[]) => Promise.resolve([participant])),
    updateRankings: jest.fn((..._args: unknown[]) => Promise.resolve([participant])),
    createTestSlot: jest.fn((..._args: unknown[]) => Promise.resolve(testSlot)),
    deleteTestSlot: jest.fn((..._args: unknown[]) => Promise.resolve()),
    selectSyncProviders: jest.fn((..._args: unknown[]) => Promise.resolve({ covered: [ProviderSyncKind.EVENTS], uncovered: [ProviderSyncKind.FIELD] })),
    previewSyncProviderChange: jest.fn((..._args: unknown[]) => Promise.resolve({
      state: SyncProviderChangeState.BLOCKED, syncKinds: [ProviderSyncKind.EVENTS], switching: [ProviderSyncKind.EVENTS], covered: [ProviderSyncKind.EVENTS], uncovered: [],
      blockers: [SyncProviderChangeBlocker.RANKED_POLL_TOO_SHORT], openErrorFindings: 0, providersLeft: [], remapOffered: false,
      strandedRankedContests: [{ id: 'contest-1', name: 'Top 25', rankedTopN: 25 }],
      strandedClutchCards: { contests: [], total: 0 },
      overrides: [{ adminOverrideId: 'ov-1', fact: AdminOverrideFact.GAME_KICKOFF, named: { subject: AdminOverrideSubject.GAME, sportEventId: 'e1', gameId: 'g1', sportEventName: { name: 'Opening Night', weekName: null } }, outcome: SyncSwitchOverrideOutcome.FILL_GIVES_WAY_TO_FULL_FEED_VALUE, newProviderValue: SyncSwitchNewProviderValue.AGREES }],
    })),
  } satisfies Partial<SportLeagueService>;
  const overviews = new SportLeagueOverviewService({
    findings: { countNeedingAction: async () => ({ total: 0, sportLeagues: [], withoutSportLeague: 0 }) },
    reader: {
      readFacts: async () => ({
        leagues: [{ id: 'sl1', sport: Sport.GOLF, sportUrlSegment: 'golf', sportDisplayOrder: 4, name: 'PGA Tour', syncProviderCode: ProviderCode.BALLDONTLIE, syncProviderName: 'BALLDONTLIE', syncProviders: [], syncsRoster: false, readsBoxScores: false, isActive: true }],
        leaguesWithSyncRuns: new Set(),
        failedSyncs: [],
        heldEvents: [],
        eventCounts: new Map([['sl1', 2]]),
        currentSeasonSpans: new Map(),
        nextEventStarts: new Map(),
        openFindings: [],
        overdueCandidates: [],
      }),
    },
    now: () => AT,
  });
  const pageLeague = {
    id: 'sl1', sport: Sport.GOLF, isActive: true, timeZone: 'UTC', syncProviders: pageSyncProviders({ providerId: 'provider-1', providerLeagueId: 'provider-league-1', name: 'BALLDONTLIE', startsOnLoad: false, namesOurKeys: false, loadExpectations: [] }), autoReleaseDaysBeforeStart: null,
  };
  const known = <T>(sportLeagueId: string, facts: T) => Promise.resolve(sportLeagueId === 'sl1' ? facts : null);
  const page = new SportLeaguePageService({ ...noSeasonListCounts(), documentDownloads: { downloadsOf: () => Promise.resolve(new Map()) }, now: () => new Date(),
    reader: {
      readSyncFacts: (sportLeagueId) => known(sportLeagueId, { league: pageLeague, latestRuns: [], syncsRoster: false, readsBoxScores: false }),
      readEventPageFacts: () => Promise.resolve(null),
      readEventPlayerField: () => Promise.resolve(null),
      readPositions: (sportLeagueId) => known(sportLeagueId, [{
        id: 'pos1', code: 'QB', displayOrder: 1, isFieldEligible: true,
        providerCodes: [{ providerCode: 'QB', provider: ProviderCode.BALLDONTLIE, providerLeagueCode: 'nfl', providerLeagueName: 'NFL' }],
      }]),
      readStructure: (sportLeagueId) => known(sportLeagueId, []),
      readConferences: (sportLeagueId) => known(sportLeagueId, [{
        id: 'conf1', code: 'AFC', name: 'American Football Conference', description: 'One of the NFL\'s two conferences.', displayOrder: 1,
        providerCodes: [{ providerCode: 'AFC', provider: ProviderCode.BALLDONTLIE, providerLeagueCode: 'nfl', providerLeagueName: 'NFL' }],
        divisions: [{ id: 'div1', code: 'EAST', name: 'AFC East', description: 'A division of the AFC.', displayOrder: 1, providerCodes: [] }],
      }]),
      readSlotEvents: () => Promise.resolve([]),
      readSeasons: (sportLeagueId) => known(sportLeagueId, [{
        id: 'season-2026', sportLeagueId: 'sl1', name: '2026', championshipYear: 2026, startsAt: AT, endsAt: new Date('2026-12-31T23:59:59.999Z'),
        isCurrent: true, readBySync: true, scheduleState: null, providerMappings: [], phases: [],
      }]),
      readEventFacts: (sportLeagueId) => known(sportLeagueId, {
        league: pageLeague,
        events: [{
          id: 'e1', name: 'The Open', weekName: null, sportLeagueSeasonId: 'season-2026', startDate: AT, endDate: null, status: 'SCHEDULED' as const, isTestData: false, slots: [], kindSyncProviders: [], releasedAt: null, lastReleaseCheck: null,
        }],
        fieldSizes: new Map(),
        latestRunsByEvent: new Map(),
        overdueCandidates: [],
      }),
      readParticipants: (sportLeagueId) => known(sportLeagueId, [{
        participant: { id: 'p1', name: 'One', participantType: 'INDIVIDUAL' as const, shortName: null, nationality: null, abbreviation: null, ranking: 1, createdAt: AT },
        mapping: null,
        roster: null,
      }]),
    },
    webhooks: { isOn: () => false },
  });
  const identityMappings = {
    apply: jest.fn((..._args: unknown[]) => Promise.resolve({ slots: 2, positions: 1, conferences: 0, divisions: 0, seedGroups: 0, events: 0, participants: 0, games: 0, seasons: 0 })),
  } satisfies Partial<ProviderIdentityMappingService>;
  const seasonAdmin = {
    propose: mockFn<SeasonAdminService['propose']>(() => Promise.resolve({
      previousName: '2027-28', previousProviderSeasonId: '2027', championshipYear: 2029,
      startsAt: new Date('2028-11-01T04:00:00.000Z'), endsAt: new Date('2029-05-01T03:59:59.999Z'),
    })),
    create: jest.fn((..._args: unknown[]) => Promise.resolve('season-new')),
    addProviderSeasonId: jest.fn((..._args: unknown[]) => Promise.resolve('season-mapping-new')),
  } satisfies Partial<SeasonAdminService>;
  const consequence = { openCupCount: 2, unfinishedSlotCount: 1 };
  const seasonSchedules = {
    read: jest.fn((..._args: unknown[]) => Promise.resolve({ scheduleState: null, adminOverrideId: null, completeConsequence: consequence })),
    enterComplete: jest.fn((..._args: unknown[]) => Promise.resolve({ scheduleState: SeasonScheduleState.COMPLETE, adminOverrideId: 'ov-9', entry: { reach: AdminEntryReach.SEASON_SCHEDULE, ...consequence } })),
  } satisfies Partial<SeasonScheduleStateService>;
  const cancelled = { toStatus: SeasonSlotStatus.CANCELLED, settles: { contests: 1, leagues: 1 }, finishes: { contests: 0, leagues: 0 }, eventMayStillBeMade: true, eventBecomes: null, undoable: false } as const;
  const slotStatuses = {
    unplayedSlotMoves: jest.fn((..._args: unknown[]) => Promise.resolve([cancelled])),
    setUnplayedSlotStatus: jest.fn((..._args: unknown[]) => Promise.resolve({ changedCount: 1, consequence: cancelled })),
  };
  const handlers = buildSportLeagueHandlers(stubInstance(SportLeagueService, service), new ReadCache<SportLeagueListResponse>(60_000), overviews, page, stubInstance(SeasonAdminService, seasonAdmin), stubInstance(ProviderIdentityMappingService, identityMappings), stubInstance(SportLeagueSetupChecksService, {}), stubInstance(SeasonScheduleStateService, seasonSchedules), slotStatuses, () => new Date());
  const params = { sportLeagueId: 'sl1' };

  it('answers the root admin\'s overview with every sport league mapped to its row', async () => {
    const listed = await callHandler(handlers.listSportLeagueOverviews, stubRequest({}));

    expect(listed.body).toEqual({
      sportLeagues: [{
        id: 'sl1', sport: Sport.GOLF, sportUrlSegment: 'golf', sportDisplayOrder: 4, name: 'PGA Tour', providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', isActive: true,
        syncHealth: 'NOT_RUN_YET', syncProviders: [], hasOneSyncProvider: false, issues: [], issueCount: 0, season: null, nextEventStartsAt: null, nextEventStartsAtPrecision: null, eventCount: 2,
      }],
    });
  });

  it('keeps the public list by sport, an omitted sport read as blank', async () => {
    await callHandler(handlers.listSportLeagues, stubRequest({ query: {} }));
    await callHandler(handlers.listSportLeagues, stubRequest({ query: {} }));
    const filtered = await callHandler(handlers.listSportLeagues, stubRequest({ query: { sport: Sport.GOLF } }));

    expect(service.listSportLeagues.mock.calls).toEqual([[{ sport: undefined }], [{ sport: Sport.GOLF }]]);
    expect(filtered.body).toMatchObject({ sportLeagues: [{ id: 'sl1' }] });
  });

  it('answers a list request that adds a field the query does not name from the same kept read as the one without it (#3244)', async () => {
    await callHandler(handlers.listSportLeagues, stubRequest({ query: { sport: Sport.GOLF } }));
    const readsAfterFirst = service.listSportLeagues.mock.calls.length;
    await callHandler(handlers.listSportLeagues, stubRequest({ query: { sport: Sport.GOLF, page: '2' } }));

    expect(service.listSportLeagues.mock.calls.length).toBe(readsAfterFirst);
  });

  it('answers a sport league\'s settings, and one that does not exist with 404 SPORT_LEAGUE_NOT_FOUND', async () => {
    const found = await callHandler(handlers.getSportLeagueSettings, stubRequest({ params }));
    const missing = await callHandler(handlers.getSportLeagueSettings, stubRequest({ params: { sportLeagueId: 'nope' } }));

    expect(found.body).toMatchObject({ sportLeague: { id: 'sl1' } });
    expect(missing).toMatchObject({ statusCode: 404, body: { error: { code: 'SPORT_LEAGUE_NOT_FOUND' } } });
  });

  it('creates a test slot with 201, its dates read from the request\'s strings and an omitted end as none, and deletes one with 204', async () => {
    const created = await callHandler(handlers.createTestSlot, stubRequest({ params, body: { slotDefinitionId: 'def-1', label: 'QA run', start: { at: AT.toISOString(), precision: StartPrecision.DATE_TIME } } }));
    const deleted = await callHandler(handlers.deleteTestSlot, stubRequest({ params: { sportLeagueId: 'sl1', seasonSlotId: 'slot-1' } }));

    expect(created.statusCode).toBe(201);
    expect(created.body).toMatchObject({ slot: { id: 'slot-1', isTestData: true, startsAt: AT.toISOString(), endsAt: null } });
    expect(service.createTestSlot).toHaveBeenCalledWith('sl1', { slotDefinitionId: 'def-1', label: 'QA run', start: { at: AT, precision: StartPrecision.DATE_TIME }, end: null });
    expect(deleted.statusCode).toBe(204);
    expect(service.deleteTestSlot).toHaveBeenCalledWith('sl1', 'slot-1');
  });

  it('updates a sport league, answering what its new lock profile moves, and deletes one with 204', async () => {
    const updated = await callHandler(handlers.updateSportLeague, stubRequest({ params, body: { name: 'PGA' } }));
    const deleted = await callHandler(handlers.deleteSportLeague, stubRequest({ params }));

    expect(updated.body).toMatchObject({ sportLeague: { id: 'sl1' }, lockProfileChange: { events: 3, adminLocksMovedEarlier: 1 } });
    expect(deleted.statusCode).toBe(204);
  });

  it('chooses the provider of the syncs asked, answering which read one, and previews a change of the syncs asked, each override naming its event, or of every sync turned off when no provider league is named (#3288)', async () => {
    const selected = await callHandler(handlers.selectSyncProviders, stubRequest({ params, body: { providerLeagueId: 'pl-1', syncKinds: [ProviderSyncKind.EVENTS] } }));
    const preview = await callHandler(handlers.previewSyncProviderChange, stubRequest({ params, query: { providerLeagueId: 'pl-1', syncKinds: [ProviderSyncKind.EVENTS] } }));
    await callHandler(handlers.previewSyncProviderChange, stubRequest({ params, query: {} }));

    expect(service.selectSyncProviders).toHaveBeenCalledWith('sl1', { providerLeagueId: 'pl-1', syncKinds: [ProviderSyncKind.EVENTS] });
    expect(selected.body).toEqual({ covered: [ProviderSyncKind.EVENTS], uncovered: [ProviderSyncKind.FIELD] });
    expect(service.previewSyncProviderChange).toHaveBeenNthCalledWith(1, 'sl1', { providerLeagueId: 'pl-1', syncKinds: [ProviderSyncKind.EVENTS] });
    expect(service.previewSyncProviderChange).toHaveBeenNthCalledWith(2, 'sl1', { providerLeagueId: null, syncKinds: undefined });
    expect(preview.body).toMatchObject({
      state: SyncProviderChangeState.BLOCKED, blockers: [SyncProviderChangeBlocker.RANKED_POLL_TOO_SHORT],
      strandedRankedContests: [{ contestId: 'contest-1', name: 'Top 25', rankedTopN: 25 }],
      strandedClutchCards: [],
      strandedClutchCardTotal: 0,
      overrides: [{ adminOverrideId: 'ov-1', where: { subject: AdminOverrideSubject.GAME, sportEvent: { id: 'e1', name: 'Opening Night', weekName: null }, gameId: 'g1' }, outcome: SyncSwitchOverrideOutcome.FILL_GIVES_WAY_TO_FULL_FEED_VALUE, newProviderValue: SyncSwitchNewProviderValue.AGREES }],
      remapOffered: false,
    });
  });

  it('lists a sport league\'s roster and re-ranks its participants', async () => {
    const listed = await callHandler(handlers.listParticipants, stubRequest({ params }));
    const ranked = await callHandler(handlers.updateParticipantRankings, stubRequest({ params, body: { rankings: [{ participantId: 'p1', ranking: 1 }] } }));

    expect(listed.body).toMatchObject({ participants: [{ id: 'p1', sportLeagueId: 'sl1' }] });
    expect(service.listParticipants).toHaveBeenCalledWith('sl1');
    expect(service.updateRankings).toHaveBeenCalledWith('sl1', [{ participantId: 'p1', ranking: 1 }]);
    expect(ranked.body).toMatchObject({ participants: [{ ranking: 1 }] });
  });

  it('answers a sport league\'s structure and its Seasons with their current flag, and either read of one that does not exist with 404 SPORT_LEAGUE_NOT_FOUND', async () => {
    const structure = await callHandler(handlers.getStructure, stubRequest({ params }));
    const seasons = await callHandler(handlers.listSeasons, stubRequest({ params }));
    const missingStructure = await callHandler(handlers.getStructure, stubRequest({ params: { sportLeagueId: 'nope' } }));
    const missingSeasons = await callHandler(handlers.listSeasons, stubRequest({ params: { sportLeagueId: 'nope' } }));

    expect(structure.body).toEqual({ phases: [] });
    expect(seasons.body).toEqual({
      seasons: [{
        id: 'season-2026', name: '2026', championshipYear: 2026, startsAt: AT.toISOString(), endsAt: '2026-12-31T23:59:59.999Z',
        isCurrent: true, providerMappings: [], phases: [], slotsNeedingDates: 0, scheduleState: null,
      }],
    });
    for (const missing of [missingStructure, missingSeasons]) {
      expect(missing.statusCode).toBe(404);
      expect(missing.body).toMatchObject({ error: { code: 'SPORT_LEAGUE_NOT_FOUND' } });
    }
  });

  it('answers the League page\'s syncs, structure, positions, conferences, events and participants of a sport league, and each read of one that does not exist with 404 SPORT_LEAGUE_NOT_FOUND', async () => {
    const syncs = await callHandler(handlers.listSyncs, stubRequest({ params }));
    const structure = await callHandler(handlers.getStructure, stubRequest({ params }));
    const positions = await callHandler(handlers.listPositions, stubRequest({ params }));
    const conferences = await callHandler(handlers.listConferences, stubRequest({ params }));
    const events = await callHandler(handlers.listEventOverviews, stubRequest({ params }));
    const participants = await callHandler(handlers.listParticipantOverviews, stubRequest({ params }));
    const missing = { params: { sportLeagueId: 'nope' } };

    expect(syncs.body).toMatchObject({ provider: { providerId: 'provider-1', providerLeagueId: 'provider-league-1', name: 'BALLDONTLIE', offersIdentityMappings: false }, syncs: [{ kind: 'EVENTS', health: 'NOT_RUN_YET' }, { kind: 'FIELD' }, { kind: 'SCORES' }] });
    expect(events.body).toMatchObject({ events: [{ id: 'e1', releaseMode: 'MANUAL', releaseAt: null, fieldSize: null, issues: [] }] });
    expect(participants.body).toMatchObject({ participants: [{ id: 'p1', addedBy: 'ADMIN', feedId: null }] });
    expect(structure.body).toEqual({ phases: [] });
    expect(positions.body).toEqual({
      positions: [{ id: 'pos1', code: 'QB', displayOrder: 1, isFieldEligible: true, providerCodes: [{ providerCode: 'QB', provider: 'BALLDONTLIE', providerLeagueCode: 'nfl', providerLeagueName: 'NFL' }] }],
    });
    expect(conferences.body).toEqual({
      conferences: [{
        id: 'conf1', code: 'AFC', name: 'American Football Conference', description: 'One of the NFL\'s two conferences.', displayOrder: 1,
        providerCodes: [{ providerCode: 'AFC', provider: 'BALLDONTLIE', providerLeagueCode: 'nfl', providerLeagueName: 'NFL' }],
        divisions: [{ id: 'div1', code: 'EAST', name: 'AFC East', description: 'A division of the AFC.', displayOrder: 1, providerCodes: [] }],
      }],
    });
    for (const read of [handlers.listSyncs, handlers.listEventOverviews, handlers.listParticipantOverviews, handlers.getStructure, handlers.listPositions, handlers.listConferences]) {
      expect(await callHandler(read, stubRequest(missing))).toMatchObject({ statusCode: 404, body: { error: { code: 'SPORT_LEAGUE_NOT_FOUND' } } });
    }
  });

  it('answers the next Season proposal with its dates as instants, and a blank one as nulls', async () => {
    const proposed = await callHandler(handlers.getNextSeasonProposal, stubRequest({ params }));
    seasonAdmin.propose.mockResolvedValueOnce({ previousName: null, previousProviderSeasonId: null, championshipYear: null, startsAt: null, endsAt: null });
    const blank = await callHandler(handlers.getNextSeasonProposal, stubRequest({ params }));

    expect(proposed.body).toEqual({
      previousName: '2027-28', previousProviderSeasonId: '2027', championshipYear: 2029,
      startsAt: '2028-11-01T04:00:00.000Z', endsAt: '2029-05-01T03:59:59.999Z',
    });
    expect(blank.body).toEqual({ previousName: null, previousProviderSeasonId: null, championshipYear: null, startsAt: null, endsAt: null });
  });

  it('adds the next Season as the signed-in admin with its dates read as instants, answering 201 with its id', async () => {
    const body = { name: '2028-29', championshipYear: 2029, startsAt: '2028-11-01T04:00:00.000Z', endsAt: '2029-05-01T03:59:59.999Z', providerSeasonId: '2028' };
    const created = await callHandler(handlers.createSeason, stubRequest({ params, body, authUser: authUser('admin-1', { isRootAdmin: true }) }));

    expect(created).toMatchObject({ statusCode: 201, body: { sportLeagueSeasonId: 'season-new' } });
    expect(seasonAdmin.create).toHaveBeenCalledWith('sl1', { ...body, startsAt: new Date(body.startsAt), endsAt: new Date(body.endsAt) }, 'admin-1');
  });

  it('enters a Season\'s id at another provider league as the signed-in admin, answering 201 with the new row\'s id (#2596)', async () => {
    const body = { providerLeagueId: 'pl-2', providerSeasonId: '2028' };
    const added = await callHandler(handlers.addSeasonProviderId, stubRequest({ params: { sportLeagueId: 'sl1', sportLeagueSeasonId: 's1' }, body, authUser: authUser('admin-1', { isRootAdmin: true }) }));

    expect(added).toMatchObject({ statusCode: 201, body: { sportLeagueSeasonProviderMappingId: 'season-mapping-new' } });
    expect(seasonAdmin.addProviderSeasonId).toHaveBeenCalledWith('sl1', 's1', body, 'admin-1');
  });

  it('answers a Season\'s schedule state with what stating it complete would do, and states it complete as the signed-in admin with their note, answering the entry and its consequence (#2644)', async () => {
    const seasonParams = { sportLeagueId: 'sl1', sportLeagueSeasonId: 's1' };
    const read = await callHandler(handlers.getSeasonScheduleState, stubRequest({ params: seasonParams }));
    const body = { scheduleState: SeasonScheduleState.COMPLETE, note: 'The league published its last event.' };
    const entered = await callHandler(handlers.setSeasonScheduleState, stubRequest({ params: seasonParams, body, authUser: authUser('admin-1', { isRootAdmin: true }) }));

    expect(read.body).toEqual({ scheduleState: null, adminOverrideId: null, completeConsequence: consequence });
    expect(seasonSchedules.read).toHaveBeenCalledWith('sl1', 's1');
    expect(entered.body).toEqual({ scheduleState: SeasonScheduleState.COMPLETE, adminOverrideId: 'ov-9', entry: { reach: AdminEntryReach.SEASON_SCHEDULE, ...consequence } });
    expect(seasonSchedules.enterComplete).toHaveBeenCalledWith('sl1', 's1', { kind: 'ADMIN', userId: 'admin-1', note: body.note });
  });

  it('lists a Season slot\'s moves and sets its status as the signed-in admin, answering the slot and what the move did (#2644)', async () => {
    const slotParams = { sportLeagueId: 'sl1', sportLeagueSeasonId: 's1', seasonSlotId: 'slot-1' };
    const listed = await callHandler(handlers.listSeasonSlotStatusMoves, stubRequest({ params: slotParams }));
    const set = await callHandler(handlers.setSeasonSlotStatus, stubRequest({ params: slotParams, body: { toStatus: SeasonSlotStatus.CANCELLED }, authUser: authUser('admin-1', { isRootAdmin: true }) }));

    expect(listed.body).toEqual({ seasonSlotId: 'slot-1', moves: [cancelled] });
    expect(slotStatuses.unplayedSlotMoves).toHaveBeenCalledWith(slotParams);
    expect(set.body).toEqual({ seasonSlotId: 'slot-1', consequence: cancelled });
    expect(slotStatuses.setUnplayedSlotStatus).toHaveBeenCalledWith({ ...slotParams, toStatus: SeasonSlotStatus.CANCELLED, actorUserId: 'admin-1' });
  });
});

/** A Season list's counts with nothing to count: no contests, no findings (#3409). */
function noSeasonListCounts() {
  return {
    eventContests: { findContestIdsOnSlots: async () => new Map<string, readonly string[]>() },
    findings: { countNeedingActionBySubject: async () => ({ bySeasonSlot: new Map<string, number>(), bySportEvent: new Map<string, number>() }) },
    logger: fakeLogger(),
  };
}
