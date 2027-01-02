/**
 * The short route handlers (#1482), each called with a stand-in service and a stub request: what
 * the request becomes as a service call, the status each service error is sent with, and that an
 * error the handler does not own reaches the global error handler unchanged.
 */
import { TEST_TUNING } from '../../support/system-config';
import { legacyMatch } from '../../support/match-sides';
import { expect } from '@jest/globals';
import { CodedError, ContestEntryStatus, LeagueDeleteRefusal, PicksSubmitRefusal, ContestStatus, ContestType, PeriodUnit, PointsSource, SelectionStatus, Sport } from '@poolmaster/shared/domain';
import { ReadCache, type KeptRead } from '../../../packages/core-api/src/core/read-cache';
import { ChampionshipCalendarService } from '../../../packages/core-api/src/modules/championship/calendar-service';
import { createChampionshipHandlers } from '../../../packages/core-api/src/modules/championship/handler';
import { ChampionshipService } from '../../../packages/core-api/src/modules/championship/service';
import { createContestConfigTemplateHandlers } from '../../../packages/core-api/src/modules/contest-config-templates/handler';
import { ContestConfigTemplateService, type ContestTypeCatalog } from '../../../packages/core-api/src/modules/contest-config-templates/service';
import { createEventPageHandlers } from '../../../packages/core-api/src/modules/event-pages/handler';
import { EventPageService, type EventPageReadView, type EventPageView } from '../../../packages/core-api/src/modules/event-pages/service';
import { createLeagueEventEmailSettingsHandlers } from '../../../packages/core-api/src/modules/leagues/event-email-settings-handler';
import { LeagueEventEmailSettingsService } from '../../../packages/core-api/src/modules/leagues/event-email-settings-service';
import { LeagueSettingsService } from '../../../packages/core-api/src/modules/leagues/league-settings-service';
import { createSelectionHandlers } from '../../../packages/core-api/src/modules/selections/handler';
import { EntryPickChangeService } from '../../../packages/core-api/src/modules/selections/entry-pick-change-service';
import { PredictionService, type GamePicksView } from '../../../packages/core-api/src/modules/selections/prediction-service';
import type { SelectionPickResult, SelectionView } from '../../../packages/core-api/src/modules/selections/types';
import { SelectionService } from '../../../packages/core-api/src/modules/selections/service';
import { createSquaresHandlers } from '../../../packages/core-api/src/modules/selections/squares-handler';
import { SquaresService, type SquaresBoard } from '../../../packages/core-api/src/modules/selections/squares-service';
import type { ContestConfigTemplateChoiceDto, ContestConfigTemplateDto } from '@poolmaster/shared/dto';
import { buildContest, buildContestConfigTemplateDto, buildLeague } from '../../factories';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { platinumEntitlements } from '../../support/plan-entitlements';
import { CUP_CONTESTS_PROFILE, FIELD_BEATEN_PROFILE, TOP_TEN_PROFILE } from '../../support/points-profiles';
import { weekRoundSlot } from '../../support/round-slots';
import { stubInstance } from '../../support/stub-instance';
import { statusOf } from '../../support/api-error-definitions';
import { leagueNotFoundError } from '../../../packages/core-api/src/modules/leagues/service';

const boom = new Error('database down');

describe('championship handlers', () => {
  const service = (getYear: ChampionshipService['getYear']) => stubInstance(ChampionshipService, {
    getYear,
  });
  const calendar = new ChampionshipCalendarService({
    now: () => new Date(),
    closedYears: { findYearNumbers: () => Promise.resolve([2025]) },
    contestYears: { findOpenYearSeasons: () => Promise.resolve([]), findUnfinished: () => Promise.resolve([]), findOpenYearStatuses: () => Promise.resolve([]) },
    seasons: { findLastUnfinishedSlots: () => Promise.resolve([]), findCurrentYears: () => Promise.resolve([2026]) },
    settleSeasons: { readSettleSeasons: () => Promise.resolve(new Map()) },
    memberships: { findByLeagueAndUser: () => Promise.resolve(null) },
  });

  it('answers a league\'s championship calendar with its current year and each year open or closed', async () => {
    const handlers = createChampionshipHandlers(service(jest.fn()), calendar);

    const reply = await callHandler(handlers.getChampionshipCalendar, stubRequest({ params: { id: 'league-1' } }));

    expect(reply).toMatchObject({ statusCode: 200, body: { currentYear: 2026, years: [{ championshipYear: 2026, isClosed: false }, { championshipYear: 2025, isClosed: true }] } });
  });

  it('answers a league\'s current championship year alone', async () => {
    const handlers = createChampionshipHandlers(service(jest.fn()), calendar);

    expect(await callHandler(handlers.getCurrentChampionshipYear, stubRequest({ params: { id: 'league-1' } }))).toMatchObject({ statusCode: 200, body: { currentYear: 2026 } });
  });

  it('answers a league\'s championship year with it', async () => {
    const year = { leagueId: 'league-1', year: 2026, cupName: 'Cup', isOver: false, contestsCounted: 2, contestsToGo: 1, standings: [], tiles: [] };
    const handlers = createChampionshipHandlers(service(() => Promise.resolve(year)), calendar);

    const reply = await callHandler(handlers.getChampionship, stubRequest({ params: { id: 'league-1', year: 2026 } }));

    expect(reply).toMatchObject({ statusCode: 200, body: { championship: { leagueId: 'league-1', year: 2026, contestsToGo: 1 } } });
  });

  it('passes the service\'s refusal of a league that does not exist on to the error handler when reading a championship year', async () => {
    const refused = new CodedError('LEAGUE_NOT_FOUND', 'League not found');
    const handlers = createChampionshipHandlers(service(() => Promise.reject(refused)), calendar);

    await expect(callHandler(handlers.getChampionship, stubRequest({ params: { id: 'league-1', year: 2026 } }))).rejects.toBe(refused);
  });

  const profilesService = (listProfiles: ChampionshipService['listProfiles']) => stubInstance(ChampionshipService, { listProfiles });

  it('answers a league\'s championship profiles with each profile, how many contests it counts, the points it is on, and the custom points bounds', async () => {
    const view = { pointsProfiles: [TOP_TEN_PROFILE, FIELD_BEATEN_PROFILE], currentPoints: { pointsSource: PointsSource.CUSTOM, customPoints: [10, 6] }, championshipProfiles: [{ profile: CUP_CONTESTS_PROFILE, countedContestCount: 2 }], finalContestCount: 3 };
    const handlers = createChampionshipHandlers(profilesService(() => Promise.resolve(view)), calendar);

    const reply = await callHandler(handlers.listChampionshipProfiles, stubRequest({ params: { id: 'league-1' }, query: { year: 2026 } }));

    expect(reply).toMatchObject({
      statusCode: 200,
      body: {
        pointsProfiles: [{ id: TOP_TEN_PROFILE.id, code: 'TOP_TEN', preview: expect.arrayContaining([{ place: 1, points: 25 }, { place: 2, points: 18 }]) }, { id: FIELD_BEATEN_PROFILE.id, places: [] }],
        currentPoints: { pointsSource: 'CUSTOM', customPoints: [10, 6] },
        championshipProfiles: [{ id: CUP_CONTESTS_PROFILE.id, code: 'CUP_CONTESTS', countedContestCount: 2 }],
        finalContestCount: 3,
        customPointsMax: expect.any(Number),
        customPointsMaxPlaces: expect.any(Number),
      },
    });
  });

  it('passes the service\'s refusal of a league that does not exist on to the error handler when reading the championship profiles', async () => {
    const refused = new CodedError('LEAGUE_NOT_FOUND', 'League not found');
    const handlers = createChampionshipHandlers(profilesService(() => Promise.reject(refused)), calendar);

    await expect(callHandler(handlers.listChampionshipProfiles, stubRequest({ params: { id: 'league-1' }, query: { year: 2026 } }))).rejects.toBe(refused);
  });

  it('passes any other failure reading the championship profiles on to the global error handler', async () => {
    const handlers = createChampionshipHandlers(profilesService(() => Promise.reject(boom)), calendar);

    await expect(callHandler(handlers.listChampionshipProfiles, stubRequest({ params: { id: 'league-1' }, query: { year: 2026 } }))).rejects.toBe(boom);
  });

  it('passes any other failure reading a championship year on to the global error handler', async () => {
    const handlers = createChampionshipHandlers(service(() => Promise.reject(boom)), calendar);

    await expect(callHandler(handlers.getChampionship, stubRequest({ params: { id: 'league-1', year: 2026 } }))).rejects.toBe(boom);
  });
});

describe('league event email settings handler', () => {
  const league = buildLeague({ id: 'league-1' });
  const handlersWith = (update: LeagueEventEmailSettingsService['update'], settingsOf: LeagueSettingsService['settingsOf'] = () => Promise.resolve({ commissioners: [], choosableSportLeagues: [], favoriteSportLeagueIds: [], comingUpEmailLeadDays: 12, deleteRefusal: null })) => createLeagueEventEmailSettingsHandlers(
    stubInstance(LeagueSettingsService, { settingsOf }),
    stubInstance(LeagueEventEmailSettingsService, { update }),
    platinumEntitlements(),
    () => new Date(),
  );
  const saved = { league, favoriteSportLeagueIds: ['sl-pga'] };
  const handlerWith = (update: LeagueEventEmailSettingsService['update']) => handlersWith(update).updateLeagueEventEmailSettings;
  const request = () => stubRequest({ params: { id: 'league-1' }, body: {} });

  it('answers a saved setting with the league and its favorites as saved', async () => {
    const reply = await callHandler(handlerWith(() => Promise.resolve(saved)), request());

    expect(reply).toMatchObject({ statusCode: 200, body: { league: { id: 'league-1' }, favoriteSportLeagueIds: ['sl-pga'] } });
  });

  it('leaves a missing league, LEAGUE_NOT_FOUND, to the global error handler', async () => {
    await expect(callHandler(handlerWith(() => Promise.reject(leagueNotFoundError('league-1'))), request()))
      .rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });

  it('leaves a refused setting, with its own code, to the global error handler', async () => {
    await expect(callHandler(handlerWith(() => Promise.reject(new CodedError('CHAMPIONSHIP_PROFILE_NOT_FOUND', 'Not allowed'))), request()))
      .rejects.toMatchObject({ code: 'CHAMPIONSHIP_PROFILE_NOT_FOUND' });
  });

  it('passes an unexpected failure on to the global error handler', async () => {
    await expect(callHandler(handlerWith(() => Promise.reject(boom)), request())).rejects.toBe(boom);
  });

  it('answers the settings read with each commissioner\'s id and name only, the sport leagues to choose from and the favorites in the order the service gives, and why it cannot be deleted', async () => {
    const settingsOf = jest.fn((_leagueId: string) => Promise.resolve({
      commissioners: [
        { id: 'user-2', firstName: 'Avery', lastName: 'First', username: 'avery', email: 'avery@example.test' },
        { id: 'user-1', firstName: '', lastName: '', username: 'casey', email: 'casey@example.test' },
      ],
      choosableSportLeagues: [{ id: 'sl-nfl', name: 'NFL' }, { id: 'sl-pga', name: 'PGA Tour' }],
      favoriteSportLeagueIds: ['sl-nfl', 'sl-pga'],
      comingUpEmailLeadDays: 12,
      deleteRefusal: LeagueDeleteRefusal.LEAGUE_ACTIVE,
    }));
    const read = handlersWith(() => Promise.resolve(saved), settingsOf).getLeagueSettings;

    expect((await callHandler(read, stubRequest({ params: { id: 'league-1' } }))).body).toEqual({
      commissioners: [{ id: 'user-2', name: 'Avery First' }, { id: 'user-1', name: 'casey' }],
      choosableSportLeagues: [{ id: 'sl-nfl', name: 'NFL' }, { id: 'sl-pga', name: 'PGA Tour' }],
      favoriteSportLeagueIds: ['sl-nfl', 'sl-pga'],
      comingUpEmailLeadDays: 12,
      deleteRefusal: 'LEAGUE_ACTIVE',
    });
    expect(settingsOf).toHaveBeenCalledWith('league-1');
  });
});

describe('contest config template handlers', () => {
  const template = buildContestConfigTemplateDto({ id: 't1' });

  const caches = () => ({ lists: new ReadCache<ContestConfigTemplateDto[]>(60_000), choices: new ReadCache<ContestConfigTemplateChoiceDto[]>(60_000), catalog: new ReadCache<ContestTypeCatalog>(60_000) });
  const setup = { id: 'pga-tiered', templateKey: 'golf-tiered', name: 'Pick 6, count 4', description: 'Tiered golf', sportLeagueId: 'pga' };
  const tile = { contestType: ContestType.TIERED, featured: setup, variations: [] };
  const catalog: ContestTypeCatalog = {
    sports: [{ sport: Sport.GOLF, name: 'Golf', urlSegment: 'golf', tiles: [tile], tileCount: 1, leagues: [{ sportLeagueId: 'pga', name: 'PGA TOUR', urlSegment: 'pga-tour', tiles: [tile] }, { sportLeagueId: 'lpga', name: 'LPGA Tour', urlSegment: 'lpga-tour', tiles: [tile] }], leagueTileCount: 2 }],
    waysToPlay: [{ contestType: ContestType.TIERED, featured: setup, sports: [{ sport: Sport.GOLF, name: 'Golf', urlSegment: 'golf', leagueNames: ['PGA TOUR', 'LPGA Tour'] }] }],
  };
  // Create contest's choices carry no slots.
  const choice: ContestConfigTemplateChoiceDto & { slots?: unknown } = { ...template };
  delete choice.slots;

  it('keeps the root admin\'s list by sport league, and reads the service once per sport league', async () => {
    const listSportLeagueTemplates = jest.fn((..._args: unknown[]) => Promise.resolve([template]));
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { listSportLeagueTemplates }), caches(), () => new Date());

    const first = await callHandler(handlers.listTemplates, stubRequest({ query: { sportLeagueId: 'sl-1' } }));
    await callHandler(handlers.listTemplates, stubRequest({ query: { sportLeagueId: 'sl-1' } }));
    await callHandler(handlers.listTemplates, stubRequest({ query: { sportLeagueId: 'sl-2' } }));

    expect(first.body).toEqual({ templates: [template] });
    expect(listSportLeagueTemplates).toHaveBeenCalledTimes(2);
  });

  it('answers two choices requests that differ only in the order of their slot definitions, or in a field the query does not name, from one kept read (#3244)', async () => {
    const listChoices = jest.fn((..._args: unknown[]) => Promise.resolve([choice]));
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { listChoices }), caches(), () => new Date());

    await callHandler(handlers.listChoices, stubRequest({ query: { sportLeagueId: 'sl-1', slotDefinitionIds: ['def-a', 'def-b'] } }));
    await callHandler(handlers.listChoices, stubRequest({ query: { slotDefinitionIds: ['def-b', 'def-a'], sportLeagueId: 'sl-1' } }));
    await callHandler(handlers.listChoices, stubRequest({ query: { sportLeagueId: 'sl-1', slotDefinitionIds: ['def-a', 'def-b'], retiredFilter: 'x' } }));

    expect(listChoices).toHaveBeenCalledTimes(1);
    expect(listChoices).toHaveBeenCalledWith('sl-1', ['def-a', 'def-b']);
  });

  it('answers How to Play and Contest types both from one kept grouping, read once for everyone', async () => {
    const contestTypeCatalog = jest.fn(() => Promise.resolve(catalog));
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { contestTypeCatalog }), caches(), () => new Date());

    const howToPlay = await callHandler(handlers.getHowToPlayCatalog, stubRequest({}));
    const contestTypes = await callHandler(handlers.getContestTypesCatalog, stubRequest({}));
    await callHandler(handlers.getContestTypesCatalog, stubRequest({}));

    const golf = { sport: Sport.GOLF, name: 'Golf', urlSegment: 'golf' };
    const howToPlayTile = { contestType: ContestType.TIERED, featured: setup };
    const leaguesWith = (tiles: unknown[]) => [{ sportLeagueId: 'pga', name: 'PGA TOUR', urlSegment: 'pga-tour', tiles }, { sportLeagueId: 'lpga', name: 'LPGA Tour', urlSegment: 'lpga-tour', tiles }];
    expect(howToPlay.body).toEqual({
      waysToPlay: [{ contestType: ContestType.TIERED, featured: setup, sports: [{ ...golf, leagueNames: ['PGA TOUR', 'LPGA Tour'] }] }],
      sports: [{ ...golf, contestTypeCount: 1, tiles: [howToPlayTile], leagues: leaguesWith([howToPlayTile]) }],
    });
    expect(contestTypes.body).toEqual({ sports: [{ ...golf, contestTypeCount: 2, leagues: leaguesWith([tile]) }] });
    expect(contestTypeCatalog).toHaveBeenCalledTimes(1);
  });

  it('clears the kept lists, choices and contest types grouping once an update lands, so the next reads go afresh', async () => {
    const listSportLeagueTemplates = jest.fn((..._args: unknown[]) => Promise.resolve([template]));
    const listChoices = jest.fn((..._args: unknown[]) => Promise.resolve([choice]));
    const contestTypeCatalog = jest.fn(() => Promise.resolve(catalog));
    const updateTemplate = jest.fn((..._args: unknown[]) => Promise.resolve(template));
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { listSportLeagueTemplates, listChoices, contestTypeCatalog, updateTemplate }), caches(), () => new Date());
    const choicesQuery = { query: { sportLeagueId: 'sl-1', slotDefinitionIds: ['def-a'] } };
    await callHandler(handlers.listTemplates, stubRequest({ query: { sportLeagueId: 'sl-1' } }));
    await callHandler(handlers.listChoices, stubRequest(choicesQuery));
    await callHandler(handlers.getHowToPlayCatalog, stubRequest({}));

    const reply = await callHandler(handlers.updateTemplate, stubRequest({ params: { templateId: 't1' }, body: {} }));
    await callHandler(handlers.listTemplates, stubRequest({ query: { sportLeagueId: 'sl-1' } }));
    await callHandler(handlers.listChoices, stubRequest(choicesQuery));
    await callHandler(handlers.getContestTypesCatalog, stubRequest({}));

    expect(reply.body).toEqual({ template });
    expect([listSportLeagueTemplates.mock.calls.length, listChoices.mock.calls.length, contestTypeCatalog.mock.calls.length]).toEqual([2, 2, 2]);
  });

  it('passes an unexpected list failure on to the global error handler', async () => {
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { listSportLeagueTemplates: () => Promise.reject(boom) }), caches(), () => new Date());

    await expect(callHandler(handlers.listTemplates, stubRequest({ query: { sportLeagueId: 'sl-1' } }))).rejects.toBe(boom);
  });

  it.each<[string, CodedError, number, string]>([
    ['a missing template with 404 CONTEST_CONFIG_TEMPLATE_NOT_FOUND', new CodedError('CONTEST_CONFIG_TEMPLATE_NOT_FOUND', 'CONTEST_CONFIG_TEMPLATE_NOT_FOUND'), 404, 'CONTEST_CONFIG_TEMPLATE_NOT_FOUND'],
    ['rules of another contest type with 422 CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH', new CodedError('CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH', 'CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH'), 422, 'CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH'],
    ['scoring settings of another definition with 422 CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH', new CodedError('CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH', 'CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH'), 422, 'CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH'],
    ['a ranked top N its league\'s poll cannot take with 422 PICK_EM_RANKED_TOP_N_UNAVAILABLE', new CodedError('PICK_EM_RANKED_TOP_N_UNAVAILABLE', 'PICK_EM_RANKED_TOP_N_UNAVAILABLE'), 422, 'PICK_EM_RANKED_TOP_N_UNAVAILABLE'],
  ])('answers an update of %s', async (_label, error, status, code) => {
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { updateTemplate: () => Promise.reject(error) }), caches(), () => new Date());

    await expect(callHandler(handlers.updateTemplate, stubRequest({ params: { templateId: 't1' }, body: {} }))).rejects.toBe(error);
    expect([statusOf(error.code), error.code]).toEqual([status, code]);
  });

  it('passes an unexpected update failure on to the global error handler', async () => {
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { updateTemplate: () => Promise.reject(boom) }), caches(), () => new Date());

    await expect(callHandler(handlers.updateTemplate, stubRequest({ params: { templateId: 't1' }, body: {} }))).rejects.toBe(boom);
  });
});

describe('event page handler errors', () => {
  const handlersWith = (getPage: EventPageService['getPage']) => createEventPageHandlers(
    stubInstance(EventPageService, { getPage }),
    { next: new ReadCache<KeptRead<EventPageView[]>>(60_000), lists: new ReadCache<KeptRead<EventPageView[]>>(60_000), pages: new ReadCache<KeptRead<EventPageReadView>>(60_000) }, () => new Date(), TEST_TUNING.cache.public.browserMs,
  );

  it('answers an address with no page with 404 EVENT_PAGE_NOT_FOUND', async () => {
    const handlers = handlersWith(() => Promise.reject(new CodedError('EVENT_PAGE_NOT_FOUND', 'No page')));

    await expect(callHandler(handlers.getEventPage, stubRequest({ params: { sport: Sport.GOLF, pageSlug: 'nope' } }))).rejects.toMatchObject({ code: 'EVENT_PAGE_NOT_FOUND' });
  });

  it('passes an unexpected failure reading a page on to the global error handler', async () => {
    const handlers = handlersWith(() => Promise.reject(boom));

    await expect(callHandler(handlers.getEventPage, stubRequest({ params: { sport: Sport.GOLF, pageSlug: 'x' } }))).rejects.toBe(boom);
  });
});

describe('squares handlers', () => {
  const match = legacyMatch({ id: 'game-1', slot: weekRoundSlot() });
  const board: SquaresBoard = {
    contest: buildContest({ id: 'c1', status: ContestStatus.OPEN }),
    maxSquaresPerEntry: 10,
    match,
    game: match.games[0],
    scoreLines: { row: { periods: [null, null, null, null], total: null }, column: { periods: [null, null, null, null], total: null }, livePeriodNumber: null },
    liveBox: null,
    rowTeamName: null,
    columnTeamName: null,
    claimsOpen: true,
    drawOpen: false,
    claimOpensOnEntryId: null,
    boxes: [],
    digits: null,
    periods: { unit: PeriodUnit.QUARTER, count: 4 },
    scoringMoments: [1, 2, 3, 4].map((periodNumber) => ({ periodNumber, isFinal: periodNumber === 4 })),
    winners: [],
    entries: [],
    times: { answeredAt: new Date('2027-01-20T00:00:00.000Z'), checkAgainAt: null },
  };
  const service = {
    getBoard: jest.fn((..._args: unknown[]) => Promise.resolve(board)),
    claim: jest.fn((..._args: unknown[]) => Promise.resolve(board)),
    clear: jest.fn((..._args: unknown[]) => Promise.resolve(board)),
    draw: jest.fn((..._args: unknown[]) => Promise.resolve(board)),
  };
  const handlers = createSquaresHandlers(stubInstance(SquaresService, service));
  const actor = { userId: 'user-1', isRootAdmin: false };
  const box = { contestId: 'c1', rowIndex: 2, columnIndex: 3 };

  it('reads the board as the signed-in caller and answers with it', async () => {
    const reply = await callHandler(handlers.getSquaresBoard, stubRequest({ params: { contestId: 'c1' }, authUser: authUser() }));

    expect(reply.body).toMatchObject({ contestId: 'c1', digits: null });
    expect(service.getBoard).toHaveBeenCalledWith('c1', actor);
  });

  it('claims a box for the entry the body names, and clears and draws as the caller', async () => {
    await callHandler(handlers.claimSquaresBox, stubRequest({ params: box, body: { contestEntryId: 'entry-1' }, authUser: authUser() }));
    await callHandler(handlers.clearSquaresBox, stubRequest({ params: box, authUser: authUser() }));
    await callHandler(handlers.drawSquaresNumbers, stubRequest({ params: { contestId: 'c1' }, authUser: authUser('admin', { isRootAdmin: true }) }));

    expect(service.claim).toHaveBeenCalledWith('c1', 2, 3, 'entry-1', actor);
    expect(service.clear).toHaveBeenCalledWith('c1', 2, 3, actor);
    expect(service.draw).toHaveBeenCalledWith('c1', { userId: 'admin', isRootAdmin: true });
  });

  it('refuses a caller with no session with 401 AUTH_SESSION_REQUIRED', async () => {
    await expect(callHandler(handlers.getSquaresBoard, stubRequest({ params: { contestId: 'c1' } })))
      .rejects.toMatchObject({ code: 'AUTH_SESSION_REQUIRED' });
  });
});

describe('selection handlers', () => {
  const view: SelectionView = {
    contest: buildContest({ id: 'c1', name: 'Pool' }),
    contestType: ContestType.TIERED,
    sportEventId: 'ev1',
    acceptsPicks: true,
    drawOpen: false,
    rosterSize: 6,
    status: SelectionStatus.LIVE,
    entries: [],
    picks: [],
    selectionGroups: [],
    myEntryId: null,
    selectedEntryId: null,
    askedEntryHidden: false,
    selectedEntryName: null,
    submitRefusal: PicksSubmitRefusal.PICKS_CLOSED,
    tiebreakerValue: null,
    tiebreaker: null,
    isComplete: false,
    lineupSummary: null,
  };
  const pickResult: SelectionPickResult = { contestId: 'c1', entryId: 'e1', sportEventId: 'ev1', entryStatus: ContestEntryStatus.DRAFT, returnedToDraft: false, submitRefusal: PicksSubmitRefusal.PICKS_INCOMPLETE, picks: [], lineupSummary: null };
  const gamePicks: GamePicksView = {
    contestId: 'c1',
    entryId: 'e1',
    entryName: 'Mine',
    sportEventId: 'ev1',
    contestSeasonSlotId: 'slot-1',
    contestType: ContestType.PICK_EM,
    mode: null,
    againstTheSpread: false,
    slate: null,
    survivor: null,
    bracket: null,
    status: ContestEntryStatus.DRAFT,
    submittedAt: null,
    picksCloseAt: null,
    ownEntry: true,
    submitRefusal: 'PICKS_CLOSED',
    missedWeek: false,
    canEdit: true,
    pickedCount: 0,
    gameCount: 0,
    confidenceCount: null,
    confidenceValues: [],
    tiebreakerMatchId: null,
    tiebreakerSeriesFormat: null,
    tiebreakerValue: null,
    tiebreaker: null,
    tiebreakerRefusal: 'NO_TIEBREAKER',
    points: null,
    maxPossiblePoints: null,
    games: [],
    voidedPicks: [],
    times: { answeredAt: new Date('2027-01-20T00:00:00.000Z'), checkAgainAt: null },
  };
  const service = {
    getSelectionState: jest.fn((..._args: unknown[]) => Promise.resolve(view)),
    submitEntry: jest.fn((..._args: unknown[]) => Promise.resolve(view)),
    runDraw: jest.fn((..._args: unknown[]) => Promise.resolve(view)),
  };
  const predictions = {
    getGamePicks: jest.fn((..._args: unknown[]) => Promise.resolve(gamePicks)),
    saveGamePicks: jest.fn((..._args: unknown[]) => Promise.resolve({ ...gamePicks, returnedToDraft: false })),
    submitGamePicks: jest.fn((..._args: unknown[]) => Promise.resolve(gamePicks)),
  };
  const pickChanges = {
    selectPick: jest.fn((..._args: unknown[]) => Promise.resolve(pickResult)),
    unselectPick: jest.fn((..._args: unknown[]) => Promise.resolve(pickResult)),
  };
  const handlers = createSelectionHandlers(stubInstance(SelectionService, service), stubInstance(EntryPickChangeService, pickChanges), stubInstance(PredictionService, predictions));
  const entryEvent = { contestId: 'c1', entryId: 'e1', contestSeasonSlotId: 'slot-1' };

  it('reads the room for a signed-out caller with no actor, and for a root admin as one', async () => {
    await callHandler(handlers.getSelectionState, stubRequest({ params: { contestId: 'c1' }, query: {} }));
    const reply = await callHandler(handlers.getSelectionState, stubRequest({
      params: { contestId: 'c1' }, query: { entryId: 'e1', sportEventId: 'ev1' }, authUser: authUser('admin', { isRootAdmin: true }),
    }));

    expect(service.getSelectionState.mock.calls).toEqual([
      [{ contestId: 'c1', selectedEntryId: undefined, sportEventId: undefined, actorUserId: undefined, actorIsRootAdmin: false }],
      [{ contestId: 'c1', selectedEntryId: 'e1', sportEventId: 'ev1', actorUserId: 'admin', actorIsRootAdmin: true }],
    ]);
    expect(reply.body).toMatchObject({ contestId: 'c1', contestName: 'Pool', drawnAt: null });
  });

  it('answers a pick and an unpick with what changed on the entry only', async () => {
    const params = { contestId: 'c1', entryId: 'e1', sportEventParticipantId: 'sep-1' };

    const picked = await callHandler(handlers.selectContestPick, stubRequest({ params, authUser: authUser() }));
    await callHandler(handlers.unselectContestPick, stubRequest({ params }));

    expect(picked.body).toEqual({ contestId: 'c1', entryId: 'e1', sportEventId: 'ev1', entryStatus: 'DRAFT', returnedToDraft: false, submitRefusal: 'PICKS_INCOMPLETE', picks: [], lineupSummary: null });
    expect(pickChanges.selectPick).toHaveBeenCalledWith({ ...params, actorUserId: 'user-1' });
    expect(pickChanges.unselectPick).toHaveBeenCalledWith({ ...params, actorUserId: undefined });
  });

  it('submits an entry\'s slot and runs a draw as the caller, answering with the room', async () => {
    await callHandler(handlers.submitContestEntry, stubRequest({ params: entryEvent, authUser: authUser() }));
    await callHandler(handlers.runContestDraw, stubRequest({ params: { contestId: 'c1' } }));

    expect(service.submitEntry).toHaveBeenCalledWith({ ...entryEvent, actorUserId: 'user-1' });
    expect(service.runDraw).toHaveBeenCalledWith({ contestId: 'c1', actorUserId: undefined });
  });

  it('refuses with 400 FST_ERR_VALIDATION a game pick with no holder, or a holder naming both a team and a seat\'s id under no kind, before the service is called', async () => {
    const callsBefore = predictions.saveGamePicks.mock.calls.length;
    const game = '00000000-0000-4000-8000-000000000001';
    const id = '00000000-0000-4000-8000-000000000002';

    for (const pick of [{ sportEventRoundMatchId: game }, { sportEventRoundMatchId: game, holder: { sportEventParticipantId: id, seasonSeatId: id } }]) {
      await expect(callHandler(handlers.saveGamePicks, stubRequest({ params: entryEvent, body: { picks: [pick] }, authUser: authUser() })))
        .rejects.toMatchObject({ code: 'FST_ERR_VALIDATION' });
    }
    expect(predictions.saveGamePicks.mock.calls.length).toBe(callsBefore);
  });

  it('reads, saves and submits game picks for the entry and slot the path names', async () => {
    const actor = { ...entryEvent, actorUserId: 'user-1' };

    await callHandler(handlers.getGamePicks, stubRequest({ params: entryEvent, authUser: authUser() }));
    await callHandler(handlers.saveGamePicks, stubRequest({ params: entryEvent, body: { picks: [], tiebreakerValue: 41 }, authUser: authUser() }));
    const submitted = await callHandler(handlers.submitGamePicks, stubRequest({ params: entryEvent }));
    await callHandler(handlers.submitGamePicks, stubRequest({ params: entryEvent, body: { entryName: ' Sunday Charge ', tiebreakerValue: 41 } }));

    expect(predictions.getGamePicks).toHaveBeenCalledWith(actor);
    expect(predictions.saveGamePicks).toHaveBeenCalledWith({ ...actor, picks: [], tiebreakerValue: 41 });
    expect(predictions.submitGamePicks).toHaveBeenNthCalledWith(1, { ...entryEvent, actorUserId: undefined });
    expect(predictions.submitGamePicks).toHaveBeenNthCalledWith(2, { ...entryEvent, actorUserId: undefined, entryName: 'Sunday Charge', tiebreakerValue: 41 });
    expect(submitted.body).toMatchObject({ games: [] });
  });
});
