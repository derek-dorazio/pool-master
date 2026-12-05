/**
 * The cup, history and sport league route handlers (#1482), called with a stand-in service: the
 * status each service error is sent with, what the plan hides, and that an error the handler does
 * not own reaches the global error handler unchanged.
 */
import { expect } from '@jest/globals';
import { CupCoverage, CupName, CupStatus, ContestType, PlanFeature, ProviderCode, SeasonSlotStatus, SeriesFormat, SlotKind, SlotPairing, Sport, FieldOrderBasis, type SportLeagueSeasonSlot } from '@poolmaster/shared/domain';
import type { SportLeagueListResponse } from '@poolmaster/shared/dto/sport-catalog.dto';
import { ReadCache } from '../../../packages/core-api/src/core/read-cache';
import { createCupHandlers } from '../../../packages/core-api/src/modules/cups/handler';
import {
  CupCrownedError,
  CupNotFoundError,
  CupSquadNotFoundError,
  type CupService,
} from '../../../packages/core-api/src/modules/cups/service';
import { createHistoryHandlers } from '../../../packages/core-api/src/modules/history/handler';
import { HistorySquadNotFoundError, HistorySquadRequiredError, type HistoryService } from '../../../packages/core-api/src/modules/history/service';
import {
  YearReviewAlreadySentError,
  YearReviewNothingToSendError,
  YearReviewNotOpenError,
  type YearReviewService,
} from '../../../packages/core-api/src/modules/history/year-review-service';
import type { PlanEntitlements } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';
import type { SportLeagueService } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-service';
import { SportLeagueOverviewService } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-overview';
import { SportLeaguePageService } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-page';
import type { SeasonAdminService } from '../../../packages/core-api/src/modules/sport-catalog/season-admin-service';
import { buildSportLeagueHandlers } from '../../../packages/core-api/src/modules/sport-leagues/handler';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';

const boom = new Error('database down');
const definition = {
  id: 'pga-season-cup', sportLeagueId: 'pga', key: 'SEASON', coverage: CupCoverage.ALL_SLOTS, nameKind: CupName.SEASON,
  properName: null, slotDefinitionIds: [], contestTypes: [ContestType.TIERED],
};
const cupView = {
  cup: { id: 'cup-1', leagueId: 'league-1', championshipYear: 2026, sportLeagueId: 'pga', cupDefinitionId: definition.id, status: CupStatus.OPEN, crownedAt: null },
  definition,
  sportLeagueName: 'PGA Tour',
  standings: [],
  contests: [],
  isShown: true,
  isOver: false,
  expectedCrowning: { at: new Date('2026-08-30T23:00:00.000Z'), event: { name: 'Tour Championship', weekName: null } },
  isRecentlyCrowned: false,
};

describe('cup handlers', () => {
  const service = {
    listSeasonCups: jest.fn((..._args: unknown[]) => Promise.resolve([cupView])),
    listChampionshipYears: jest.fn((..._args: unknown[]) => Promise.resolve([2026, 2025])),
    getCup: jest.fn((..._args: unknown[]) => Promise.resolve(cupView)),
    getSquadPoints: jest.fn((..._args: unknown[]) => Promise.resolve({ cup: cupView.cup, definition, sportLeagueName: 'PGA Tour', squad: { id: 's1', name: 'Eagles' }, points: 12, contests: [] })),
    getProjection: jest.fn((..._args: unknown[]) => Promise.resolve({ cup: cupView.cup, contests: [], standings: [] })),
  };
  const handlers = createCupHandlers(service as unknown as CupService);
  const cupParams = { id: 'league-1', cupId: 'cup-1' };

  it('lists a season\'s cups and the seasons that have any', async () => {
    const cups = await callHandler(handlers.listCups, stubRequest({ params: { id: 'league-1' }, query: { championshipYear: 2026 } }));
    const seasons = await callHandler(handlers.listCupSeasons, stubRequest({ params: { id: 'league-1' } }));

    expect(cups.body).toMatchObject({ cups: [{
      id: 'cup-1', name: '2026 PGA Tour Season Cup', nameKind: CupName.SEASON, isShown: true,
      expectedCrowningAt: '2026-08-30T23:00:00.000Z', expectedCrowningEvent: { name: 'Tour Championship', weekName: null },
    }] });
    expect(service.listSeasonCups).toHaveBeenCalledWith('league-1', 2026);
    expect(seasons.body).toEqual({ championshipYears: [2026, 2025] });
  });

  it('answers a cup, a squad\'s points by cup id and a projection with each', async () => {
    const cup = await callHandler(handlers.getCup, stubRequest({ params: cupParams }));
    const points = await callHandler(handlers.getCupSquadPoints, stubRequest({ params: { ...cupParams, squadId: 's1' } }));
    const projection = await callHandler(handlers.getCupProjection, stubRequest({ params: cupParams }));

    expect(cup.body).toMatchObject({ cup: { id: 'cup-1' } });
    expect(service.getSquadPoints).toHaveBeenCalledWith('league-1', 'cup-1', 's1');
    expect(points.body).toMatchObject({ squadPoints: { cupId: 'cup-1', cupName: '2026 PGA Tour Season Cup', squadId: 's1', points: 12 } });
    expect(projection.body).toEqual({ projection: { cupId: 'cup-1', contests: [], standings: [] } });
  });

  it.each([
    ['a missing cup with 404', 'getCup', 'getCup', new CupNotFoundError('No cup'), 404],
    ['a missing squad with 404', 'getCupSquadPoints', 'getSquadPoints', new CupSquadNotFoundError('No squad'), 404],
    ['a projection of a crowned cup with 409', 'getCupProjection', 'getProjection', new CupCrownedError('Crowned'), 409],
  ] as const)('answers %s and the error\'s own code', async (_label, handler, method, error, status) => {
    const failing = createCupHandlers({ [method]: () => Promise.reject(error) } as unknown as CupService);

    const reply = await callHandler(failing[handler], stubRequest({ params: { ...cupParams, squadId: 's1' }, query: {} }));

    expect(reply).toMatchObject({ statusCode: status, body: { error: { code: error.code } } });
  });

  it('passes an unexpected cup failure on to the global error handler', async () => {
    const failing = createCupHandlers({ getCup: () => Promise.reject(boom) } as unknown as CupService);

    await expect(callHandler(failing.getCup, stubRequest({ params: cupParams }))).rejects.toBe(boom);
  });
});

describe('history handlers', () => {
  const thisYear = 2026;
  // A year is over once the league closed it (#2021); 2001 is long closed.
  const squadYear = (year: number) => ({ squad: { id: 's1' }, year, isOver: year < thisYear, championship: null, cups: [] });
  const recurringSportLeague = {
    sportLeagueId: 'pga',
    sportLeagueName: 'PGA Tour',
    recurringContests: [{
      templateId: 'masters-tiered',
      slotDefinitionIds: ['masters'],
      name: 'Masters Tiered',
      contestType: 'TIERED',
      seasons: [{ seasonId: 'season-2026', seasonName: '2026', year: 2026, finishes: [{ contestId: 'contest-1', squadId: 's1', place: 2, tied: true, rankedEntryCount: 9 }] }],
    }],
  };
  const service = {
    getPerpetualTrophies: jest.fn((..._args: unknown[]) => Promise.resolve([])),
    getRecords: jest.fn((..._args: unknown[]) => Promise.resolve([])),
    getSquadHistory: jest.fn((..._args: unknown[]) => Promise.resolve({ squad: { id: 's1' }, medals: [], trophies: [], years: [squadYear(thisYear), squadYear(2001)] })),
    getSquadYear: jest.fn((..._args: unknown[]) => Promise.resolve({ ...squadYear(thisYear), cups: [{ view: cupView, contestsCounted: 1, standing: null }] })),
    getSquadRecurringContests: jest.fn((..._args: unknown[]) => Promise.resolve([recurringSportLeague])),
    getSummary: jest.fn((..._args: unknown[]) => Promise.resolve({ tiles: [], years: [] })),
    listYearContests: jest.fn((..._args: unknown[]) => Promise.resolve([])),
  };
  const yearReviews = {
    getReviewYear: jest.fn((..._args: unknown[]) => Promise.resolve({ year: 2025, status: 'OPEN', sentAt: null, sentBy: null })),
    send: jest.fn((..._args: unknown[]) => Promise.resolve({ year: 2025, status: 'SENT', sentAt: new Date('2026-01-05T00:00:00.000Z'), sentBy: null })),
  };
  const plan = (features: PlanFeature[]) => ({ forLeague: () => Promise.resolve({ features: new Set(features) } as unknown as PlanEntitlements) });
  const handlers = createHistoryHandlers(service as unknown as HistoryService, yearReviews as unknown as YearReviewService, plan([]));

  it('answers last year\'s review, and sends it as the signed-in commissioner', async () => {
    const review = await callHandler(handlers.getYearReview, stubRequest({ params: { id: 'league-1' } }));
    const sent = await callHandler(handlers.sendYearReview, stubRequest({ params: { id: 'league-1', year: 2025 }, authUser: authUser('commish') }));

    expect(review.body).toEqual({ yearReview: { year: 2025, status: 'OPEN', sentAt: null, sentByName: null } });
    expect(yearReviews.send).toHaveBeenCalledWith('league-1', 2025, 'commish');
    expect(sent.body).toMatchObject({ yearReview: { status: 'SENT', sentAt: '2026-01-05T00:00:00.000Z' } });
  });

  it.each([
    ['not open', new YearReviewNotOpenError('Not open')],
    ['with nothing to send', new YearReviewNothingToSendError('Nothing')],
    ['already sent', new YearReviewAlreadySentError('Sent')],
  ])('answers sending a review %s with 409 and its code', async (_label, error) => {
    const failing = createHistoryHandlers(service as unknown as HistoryService, { send: () => Promise.reject(error) } as unknown as YearReviewService, plan([]));

    const reply = await callHandler(failing.sendYearReview, stubRequest({ params: { id: 'league-1', year: 2025 }, authUser: authUser() }));

    expect(reply).toMatchObject({ statusCode: 409, body: { error: { code: error.code } } });
  });

  it('passes an unexpected failure sending a review on to the global error handler', async () => {
    const failing = createHistoryHandlers(service as unknown as HistoryService, { send: () => Promise.reject(boom) } as unknown as YearReviewService, plan([]));

    await expect(callHandler(failing.sendYearReview, stubRequest({ params: { id: 'league-1', year: 2025 } }))).rejects.toBe(boom);
  });

  it('lists the league\'s perpetual trophies, records and summary', async () => {
    const params = { id: 'league-1' };

    expect((await callHandler(handlers.listPerpetualTrophies, stubRequest({ params }))).body).toEqual({ trophies: [] });
    expect((await callHandler(handlers.listRecords, stubRequest({ params }))).body).toEqual({ records: [] });
    expect((await callHandler(handlers.getHistorySummary, stubRequest({ params }))).body).toEqual({ summary: { tiles: [], years: [] } });
  });

  it('leaves out a squad\'s years that are over and its cups when the plan has neither', async () => {
    const history = await callHandler(handlers.getSquadHistory, stubRequest({ params: { id: 'league-1', squadId: 's1' } }));
    const year = await callHandler(handlers.getSquadYear, stubRequest({ params: { id: 'league-1', squadId: 's1' }, query: { year: thisYear } }));

    expect((history.body as { squadHistory: { years: Array<{ year: number }> } }).squadHistory.years.map((row) => row.year)).toEqual([thisYear]);
    expect(year.body).toMatchObject({ squadYear: { year: thisYear, cups: [] } });
  });

  it('keeps a squad\'s earlier years and its cups when the plan has them', async () => {
    const full = createHistoryHandlers(service as unknown as HistoryService, yearReviews as unknown as YearReviewService, plan([PlanFeature.PAST_YEARS, PlanFeature.CUP_STANDINGS]));

    const history = await callHandler(full.getSquadHistory, stubRequest({ params: { id: 'league-1', squadId: 's1' } }));

    expect((history.body as { squadHistory: { years: unknown[] } }).squadHistory.years).toHaveLength(2);
  });

  it('answers a squad\'s recurring contests by sport league, each Season with its finishes', async () => {
    const answer = await callHandler(handlers.getSquadRecurringContests, stubRequest({ params: { id: 'league-1', squadId: 's1' } }));

    expect(service.getSquadRecurringContests).toHaveBeenCalledWith('league-1', 's1');
    expect(answer.body).toEqual({ sportLeagues: [{
      sportLeagueId: 'pga',
      sportLeagueName: 'PGA Tour',
      recurringContests: [{
        templateId: 'masters-tiered',
        slotDefinitionIds: ['masters'],
        name: 'Masters Tiered',
        contestType: 'TIERED',
        seasons: [{ seasonId: 'season-2026', seasonName: '2026', year: 2026, finishes: [{ contestId: 'contest-1', place: 2, tied: true, rankedEntryCount: 9 }] }],
      }],
    }] });
  });

  it.each([
    ['getSquadHistory', 'getSquadHistory'],
    ['getSquadRecurringContests', 'getSquadRecurringContests'],
    ['getSquadYear', 'getSquadYear'],
    ['listContestResults', 'listYearContests'],
  ] as const)('%s answers a squad that is not in the league with 404 SQUAD_NOT_FOUND and passes anything else on', async (handler, method) => {
    const notFound = createHistoryHandlers({ [method]: () => Promise.reject(new HistorySquadNotFoundError('No squad')) } as unknown as HistoryService, yearReviews as unknown as YearReviewService, plan([]));
    const broken = createHistoryHandlers({ [method]: () => Promise.reject(boom) } as unknown as HistoryService, yearReviews as unknown as YearReviewService, plan([]));
    const request = () => stubRequest({ params: { id: 'league-1', squadId: 's1' }, query: { year: 2026 } });

    expect(await callHandler(notFound[handler], request())).toMatchObject({ statusCode: 404, body: { error: { code: 'SQUAD_NOT_FOUND' } } });
    await expect(callHandler(broken[handler], request())).rejects.toBe(boom);
  });

  it('lists a year\'s contest results filtered by squad and place, and refuses a place filter with no squad with 400 SQUAD_ID_REQUIRED', async () => {
    const ok = await callHandler(handlers.listContestResults, stubRequest({ params: { id: 'league-1' }, query: { year: 2026, squadId: 's1', place: 1 } }));
    const failing = createHistoryHandlers({ listYearContests: () => Promise.reject(new HistorySquadRequiredError('Name a squad')) } as unknown as HistoryService, yearReviews as unknown as YearReviewService, plan([]));

    const refused = await callHandler(failing.listContestResults, stubRequest({ params: { id: 'league-1' }, query: { year: 2026, place: 1 } }));

    expect(ok.body).toEqual({ contests: [] });
    expect(service.listYearContests).toHaveBeenCalledWith('league-1', 2026, { squadId: 's1', place: 1, finishOf: undefined, finishedSince: undefined });
    expect(refused).toMatchObject({ statusCode: 400, body: { error: { code: 'SQUAD_ID_REQUIRED' } } });
  });

  it('passes the squad whose finish every listed contest carries, and the moment finals are listed since as a date, on to the service', async () => {
    await callHandler(handlers.listContestResults, stubRequest({ params: { id: 'league-1' }, query: { year: 2026, finishOf: 's1' } }));

    expect(service.listYearContests).toHaveBeenLastCalledWith('league-1', 2026, { squadId: undefined, place: undefined, finishOf: 's1', finishedSince: undefined });

    await callHandler(handlers.listContestResults, stubRequest({ params: { id: 'league-1' }, query: { year: 2026, finishOf: 's1', finishedSince: '2026-11-14T12:00:00.000Z' } }));

    expect(service.listYearContests).toHaveBeenLastCalledWith('league-1', 2026, {
      squadId: undefined, place: undefined, finishOf: 's1', finishedSince: new Date('2026-11-14T12:00:00.000Z'),
    });
  });
});

describe('sport league handlers', () => {
  const AT = new Date('2026-01-01T00:00:00.000Z');
  const sportLeague = { id: 'sl1', sport: Sport.GOLF, contestTypes: [], createdAt: AT, updatedAt: AT };
  const participant = {
    id: 'p1', sportLeagueId: 'sl1', ranking: 1, name: 'One', participantType: 'INDIVIDUAL', status: 'ACTIVE', externalIds: {},
    createdAt: AT, updatedAt: AT,
  };
  const testSlot = {
    id: 'slot-1', slotDefinitionId: 'def-1', key: 'test-1', slotKind: SlotKind.TOURNAMENT, weekNumber: null, name: null,
    startsAt: AT, endsAt: null, status: SeasonSlotStatus.SCHEDULED, statusSetAt: null, seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1,
    pairing: SlotPairing.FIXED, isTestData: true, label: 'QA run', window: null,
  } satisfies SportLeagueSeasonSlot;
  const service = {
    listSportLeagues: jest.fn((..._args: unknown[]) => Promise.resolve([sportLeague])),
    getSportLeague: jest.fn((id: string) => Promise.resolve(id === 'sl1' ? sportLeague : null)),
    updateSportLeague: jest.fn((..._args: unknown[]) => Promise.resolve(sportLeague)),
    deleteSportLeague: jest.fn((..._args: unknown[]) => Promise.resolve()),
    listParticipants: jest.fn((..._args: unknown[]) => Promise.resolve([participant])),
    updateRankings: jest.fn((..._args: unknown[]) => Promise.resolve([participant])),
    createTestSlot: jest.fn((..._args: unknown[]) => Promise.resolve(testSlot)),
    deleteTestSlot: jest.fn((..._args: unknown[]) => Promise.resolve()),
  };
  const overviews = new SportLeagueOverviewService({
    reader: {
      readFacts: async () => ({
        leagues: [{ id: 'sl1', sport: Sport.GOLF, sportUrlSegment: 'golf', sportDisplayOrder: 4, name: 'PGA Tour', syncProviderId: 'balldontlie', syncProviderName: 'BALLDONTLIE', isActive: true }],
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
    id: 'sl1', sport: Sport.GOLF, isActive: true, syncProviderId: 'balldontlie', autoReleaseDaysBeforeStart: null, tierSources: [FieldOrderBasis.ODDS],
  };
  const known = <T>(sportLeagueId: string, facts: T) => Promise.resolve(sportLeagueId === 'sl1' ? facts : null);
  const page = new SportLeaguePageService({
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
      readSeasons: (sportLeagueId) => known(sportLeagueId, [{
        id: 'season-2026', sportLeagueId: 'sl1', name: '2026', championshipYear: 2026, startsAt: AT, endsAt: new Date('2026-12-31T23:59:59.999Z'),
        isCurrent: true, readBySync: true, providerMappings: [], phases: [],
      }]),
      readEventFacts: (sportLeagueId) => known(sportLeagueId, {
        league: pageLeague,
        events: [{
          id: 'e1', name: 'The Open', weekName: null, sportLeagueSeasonId: 'season-2026', startDate: AT, endDate: null, status: 'SCHEDULED' as const, isTestData: false, slots: [], releasedAt: null, lastReleaseCheck: null,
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
    webhookProviderIds: () => [],
  });
  const seasonAdmin = {
    propose: jest.fn((..._args: unknown[]) => Promise.resolve({
      previousName: '2027-28', previousProviderSeasonId: '2027', championshipYear: 2029,
      startsAt: new Date('2028-11-01T04:00:00.000Z'), endsAt: new Date('2029-05-01T03:59:59.999Z'),
    })),
    create: jest.fn((..._args: unknown[]) => Promise.resolve('season-new')),
    addProviderSeasonId: jest.fn((..._args: unknown[]) => Promise.resolve('season-mapping-new')),
  };
  const handlers = buildSportLeagueHandlers(service as unknown as SportLeagueService, new ReadCache<SportLeagueListResponse>(60_000), overviews, page, seasonAdmin as unknown as SeasonAdminService);
  const params = { sportLeagueId: 'sl1' };

  it('answers the root admin\'s overview with every sport league mapped to its row', async () => {
    const listed = await callHandler(handlers.listSportLeagueOverviews, stubRequest({}));

    expect(listed.body).toEqual({
      sportLeagues: [{
        id: 'sl1', sport: Sport.GOLF, sportUrlSegment: 'golf', sportDisplayOrder: 4, name: 'PGA Tour', providerId: 'balldontlie', providerName: 'BALLDONTLIE', isActive: true,
        syncHealth: 'NOT_RUN_YET', issues: [], season: null, nextEventStartsAt: null, eventCount: 2,
      }],
    });
  });

  it('keeps the public list by sport and active filter, an omitted filter read as blank', async () => {
    await callHandler(handlers.listSportLeagues, stubRequest({ query: {} }));
    await callHandler(handlers.listSportLeagues, stubRequest({ query: {} }));
    const filtered = await callHandler(handlers.listSportLeagues, stubRequest({ query: { sport: Sport.GOLF, isActive: true } }));

    expect(service.listSportLeagues.mock.calls).toEqual([[{ sport: undefined, isActive: undefined }], [{ sport: Sport.GOLF, isActive: true }]]);
    expect(filtered.body).toMatchObject({ sportLeagues: [{ id: 'sl1' }] });
  });

  it('answers a sport league, and one that does not exist with 404 SPORT_LEAGUE_NOT_FOUND', async () => {
    const found = await callHandler(handlers.getSportLeague, stubRequest({ params }));
    const missing = await callHandler(handlers.getSportLeague, stubRequest({ params: { sportLeagueId: 'nope' } }));

    expect(found.body).toMatchObject({ sportLeague: { id: 'sl1' } });
    expect(missing).toMatchObject({ statusCode: 404, body: { error: { code: 'SPORT_LEAGUE_NOT_FOUND' } } });
  });

  it('creates a test slot with 201, its dates read from the request\'s strings and an omitted end as none, and deletes one with 204', async () => {
    const created = await callHandler(handlers.createTestSlot, stubRequest({ params, body: { slotDefinitionId: 'def-1', label: 'QA run', startsAt: AT.toISOString() } }));
    const deleted = await callHandler(handlers.deleteTestSlot, stubRequest({ params: { sportLeagueId: 'sl1', seasonSlotId: 'slot-1' } }));

    expect(created.statusCode).toBe(201);
    expect(created.body).toMatchObject({ slot: { id: 'slot-1', isTestData: true, startsAt: AT.toISOString(), endsAt: null } });
    expect(service.createTestSlot).toHaveBeenCalledWith('sl1', { slotDefinitionId: 'def-1', label: 'QA run', startsAt: AT, endsAt: null });
    expect(deleted.statusCode).toBe(204);
    expect(service.deleteTestSlot).toHaveBeenCalledWith('sl1', 'slot-1');
  });

  it('updates a sport league and deletes one with 204', async () => {
    const updated = await callHandler(handlers.updateSportLeague, stubRequest({ params, body: { name: 'PGA' } }));
    const deleted = await callHandler(handlers.deleteSportLeague, stubRequest({ params }));

    expect(updated.body).toMatchObject({ sportLeague: { id: 'sl1' } });
    expect(deleted.statusCode).toBe(204);
  });

  it('lists and re-ranks a sport league\'s own participants', async () => {
    const listed = await callHandler(handlers.listParticipants, stubRequest({ params, query: {} }));
    await callHandler(handlers.listParticipants, stubRequest({ params, query: { testData: true } }));
    const ranked = await callHandler(handlers.updateParticipantRankings, stubRequest({ params, body: { rankings: [{ participantId: 'p1', ranking: 1 }] } }));

    expect(listed.body).toMatchObject({ participants: [{ id: 'p1', sportLeagueId: 'sl1' }] });
    expect(service.listParticipants).toHaveBeenNthCalledWith(1, 'sl1', false);
    expect(service.listParticipants).toHaveBeenNthCalledWith(2, 'sl1', true);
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
        isCurrent: true, providerMappings: [], phases: [], slotsNeedingDates: 0,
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

    expect(syncs.body).toMatchObject({ syncs: [{ kind: 'EVENTS', health: 'NOT_RUN_YET' }, { kind: 'FIELD' }, { kind: 'SCORES' }] });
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
    seasonAdmin.propose.mockResolvedValueOnce({ previousName: null, previousProviderSeasonId: null, championshipYear: null, startsAt: null, endsAt: null } as never);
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
});
