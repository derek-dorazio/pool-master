/**
 * The short route handlers (#1482), each called with a stand-in service and a stub request: what
 * the request becomes as a service call, the status each service error is sent with, and that an
 * error the handler does not own reaches the global error handler unchanged.
 */
import { legacyMatch } from '../../support/match-sides';
import { expect } from '@jest/globals';
import { ContestEntryStatus, ContestStatus, ContestType, PeriodUnit, SelectionStatus, Sport } from '@poolmaster/shared/domain';
import { ReadCache } from '../../../packages/core-api/src/core/read-cache';
import { ChampionshipCalendarService } from '../../../packages/core-api/src/modules/championship/calendar-service';
import { createChampionshipHandlers } from '../../../packages/core-api/src/modules/championship/handler';
import { ChampionshipLeagueNotFoundError, ChampionshipService } from '../../../packages/core-api/src/modules/championship/service';
import { createContestConfigTemplateHandlers } from '../../../packages/core-api/src/modules/contest-config-templates/handler';
import {
  ContestConfigTemplateListQueryError,
  ContestConfigTemplateNotFoundError,
  ContestConfigTemplateRulesMismatchError,
  ContestConfigTemplateRankedTopNError,
  ContestConfigTemplateScoringMismatchError,
  ContestConfigTemplateService,
} from '../../../packages/core-api/src/modules/contest-config-templates/service';
import { createEventPageHandlers } from '../../../packages/core-api/src/modules/event-pages/handler';
import { EventPageNotFoundError, EventPageService, type EventPageView } from '../../../packages/core-api/src/modules/event-pages/service';
import { createBulkHandlers } from '../../../packages/core-api/src/modules/leagues/bulk-handler';
import { BulkOperationError, BulkService, type CsvImportResult } from '../../../packages/core-api/src/modules/leagues/bulk-service';
import { createLeagueEventEmailSettingsHandlers } from '../../../packages/core-api/src/modules/leagues/event-email-settings-handler';
import { LeagueEventEmailSettingsService } from '../../../packages/core-api/src/modules/leagues/event-email-settings-service';
import { LeagueNotFoundError, LeagueOperationError } from '../../../packages/core-api/src/modules/leagues/service';
import { createSelectionHandlers } from '../../../packages/core-api/src/modules/selections/handler';
import { PredictionService, type GamePicksView } from '../../../packages/core-api/src/modules/selections/prediction-service';
import type { SelectionPickResult, SelectionView } from '../../../packages/core-api/src/modules/selections/types';
import { SelectionService } from '../../../packages/core-api/src/modules/selections/service';
import { createSquaresHandlers } from '../../../packages/core-api/src/modules/selections/squares-handler';
import { SquaresService, type SquaresBoard } from '../../../packages/core-api/src/modules/selections/squares-service';
import { buildContest, buildContestConfigTemplateDto, buildLeague } from '../../factories';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { platinumEntitlements } from '../../support/plan-entitlements';
import { CUP_CONTESTS_PROFILE, FIELD_BEATEN_PROFILE, TOP_TEN_PROFILE } from '../../support/points-profiles';
import { weekRoundSlot } from '../../support/round-slots';
import { stubInstance } from '../../support/stub-instance';

const boom = new Error('database down');

describe('championship handlers', () => {
  const service = (getYear: ChampionshipService['getYear']) => stubInstance(ChampionshipService, {
    listYears: jest.fn((..._args: unknown[]) => Promise.resolve([])),
    getYear,
  });
  const calendar = new ChampionshipCalendarService({
    years: { readCalendarInput: () => Promise.resolve({ contestYears: [], unfinishedContests: [], closedYears: [2025], unfinishedSlots: [], currentSeasonYears: [2026] }) },
    settleSeasons: { readSettleSeasons: () => Promise.resolve(new Map()) },
  });

  it('answers a league\'s championship calendar with its current year and each year open or closed', async () => {
    const handlers = createChampionshipHandlers(service(jest.fn()), calendar);

    const reply = await callHandler(handlers.getChampionshipCalendar, stubRequest({ params: { id: 'league-1' } }));

    expect(reply).toMatchObject({ statusCode: 200, body: { currentYear: 2026, years: [{ championshipYear: 2026, isClosed: false }, { championshipYear: 2025, isClosed: true }] } });
  });

  it('lists a league\'s championship years', async () => {
    const handlers = createChampionshipHandlers(service(jest.fn()), calendar);

    const reply = await callHandler(handlers.listChampionshipYears, stubRequest({ params: { id: 'league-1' } }));

    expect(reply).toMatchObject({ statusCode: 200, body: { years: [] } });
  });

  it('answers a league\'s championship year with it', async () => {
    const year = { leagueId: 'league-1', year: 2026, cupName: 'Cup', isOver: false, contestsCounted: 2, contestsToGo: 1, standings: [], tiles: [] };
    const handlers = createChampionshipHandlers(service(() => Promise.resolve(year)), calendar);

    const reply = await callHandler(handlers.getChampionship, stubRequest({ params: { id: 'league-1', year: 2026 } }));

    expect(reply).toMatchObject({ statusCode: 200, body: { championship: { leagueId: 'league-1', year: 2026, contestsToGo: 1 } } });
  });

  it('answers a championship year of a league that does not exist with 404 LEAGUE_NOT_FOUND', async () => {
    const handlers = createChampionshipHandlers(service(() => Promise.reject(new ChampionshipLeagueNotFoundError('League not found'))), calendar);

    const reply = await callHandler(handlers.getChampionship, stubRequest({ params: { id: 'league-1', year: 2026 } }));

    expect(reply).toMatchObject({ statusCode: 404, body: { error: { code: 'LEAGUE_NOT_FOUND' } } });
  });

  const profilesService = (listProfiles: ChampionshipService['listProfiles']) => stubInstance(ChampionshipService, { listProfiles });

  it('answers a league\'s championship profiles with each profile, how many contests it counts, and the custom points bounds', async () => {
    const view = { pointsProfiles: [TOP_TEN_PROFILE, FIELD_BEATEN_PROFILE], championshipProfiles: [{ profile: CUP_CONTESTS_PROFILE, countedContestCount: 2 }], finalContestCount: 3 };
    const handlers = createChampionshipHandlers(profilesService(() => Promise.resolve(view)), calendar);

    const reply = await callHandler(handlers.listChampionshipProfiles, stubRequest({ params: { id: 'league-1' }, query: { year: 2026 } }));

    expect(reply).toMatchObject({
      statusCode: 200,
      body: {
        pointsProfiles: [{ id: TOP_TEN_PROFILE.id, code: 'TOP_TEN', preview: expect.arrayContaining([{ place: 1, points: 25 }, { place: 2, points: 18 }]) }, { id: FIELD_BEATEN_PROFILE.id, places: [] }],
        championshipProfiles: [{ id: CUP_CONTESTS_PROFILE.id, code: 'CUP_CONTESTS', countedContestCount: 2 }],
        finalContestCount: 3,
        customPointsMax: expect.any(Number),
        customPointsMaxPlaces: expect.any(Number),
      },
    });
  });

  it('answers the championship profiles of a league that does not exist with 404 LEAGUE_NOT_FOUND', async () => {
    const handlers = createChampionshipHandlers(profilesService(() => Promise.reject(new ChampionshipLeagueNotFoundError('League not found'))), calendar);

    const reply = await callHandler(handlers.listChampionshipProfiles, stubRequest({ params: { id: 'league-1' }, query: { year: 2026 } }));

    expect(reply).toMatchObject({ statusCode: 404, body: { error: { code: 'LEAGUE_NOT_FOUND' } } });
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

describe('bulk member import handler', () => {
  const handlersFailingWith = (error: Error) => createBulkHandlers(stubInstance(BulkService, {
    importMembersFromCsv: () => Promise.reject(error),
  }));
  const request = () => stubRequest({ params: { id: 'league-1' }, body: { rows: [] }, authUser: authUser('commish') });

  it('answers an import with 201 and what it did, as the signed-in commissioner', async () => {
    const importMembersFromCsv = jest.fn((..._args: unknown[]) => Promise.resolve<CsvImportResult>({ total: 1, sent: 1, failed: [], duplicates: [] }));
    const handlers = createBulkHandlers(stubInstance(BulkService, { importMembersFromCsv }));

    const reply = await callHandler(handlers.importMembers, request());

    expect(reply).toMatchObject({ statusCode: 201, body: { total: 1, sent: 1 } });
    expect(importMembersFromCsv).toHaveBeenCalledWith('league-1', 'commish', []);
  });

  it('answers an import into a missing league with 404 and the error\'s own code', async () => {
    const reply = await callHandler(handlersFailingWith(new BulkOperationError('No league', 'LEAGUE_NOT_FOUND')).importMembers, request());

    expect(reply).toMatchObject({ statusCode: 404, body: { error: { code: 'LEAGUE_NOT_FOUND' } } });
  });

  it('answers any other refused import with 400 and the error\'s own code', async () => {
    const reply = await callHandler(handlersFailingWith(new BulkOperationError('Bad row', 'LEAGUE_MEMBERSHIP_REQUIRED')).importMembers, request());

    expect(reply).toMatchObject({ statusCode: 400, body: { error: { code: 'LEAGUE_MEMBERSHIP_REQUIRED' } } });
  });

  it('passes an unexpected import failure on to the global error handler', async () => {
    await expect(callHandler(handlersFailingWith(boom).importMembers, request())).rejects.toBe(boom);
  });
});

describe('league event email settings handler', () => {
  const league = buildLeague({ id: 'league-1' });
  const handlersWith = (update: LeagueEventEmailSettingsService['update'], favoritesOf: LeagueEventEmailSettingsService['favoritesOf'] = () => Promise.resolve([])) => createLeagueEventEmailSettingsHandlers(
    stubInstance(LeagueEventEmailSettingsService, { update, favoritesOf }),
    platinumEntitlements(),
    { countActivityFor: () => Promise.resolve({ memberCount: 3, activeContestCount: 1 }) },
  );
  const handlerWith = (update: LeagueEventEmailSettingsService['update']) => handlersWith(update).updateLeagueEventEmailSettings;
  const request = () => stubRequest({ params: { id: 'league-1' }, body: {} });

  it('answers a saved setting with the league and its counts', async () => {
    const reply = await callHandler(handlerWith(() => Promise.resolve(league)), request());

    expect(reply).toMatchObject({ statusCode: 200, body: { league: { id: 'league-1', memberCount: 3, activeContestCount: 1 } } });
  });

  it('leaves a missing league, with its own 404 LEAGUE_NOT_FOUND, to the global error handler', async () => {
    await expect(callHandler(handlerWith(() => Promise.reject(new LeagueNotFoundError('league-1'))), request()))
      .rejects.toMatchObject({ statusCode: 404, code: 'LEAGUE_NOT_FOUND' });
  });

  it('leaves a refused setting, with the error\'s own status and code, to the global error handler', async () => {
    await expect(callHandler(handlerWith(() => Promise.reject(new LeagueOperationError('Not allowed', 'PLAN_FEATURE_NOT_INCLUDED', 403))), request()))
      .rejects.toMatchObject({ statusCode: 403, code: 'PLAN_FEATURE_NOT_INCLUDED' });
  });

  it('passes an unexpected failure on to the global error handler', async () => {
    await expect(callHandler(handlerWith(() => Promise.reject(boom)), request())).rejects.toBe(boom);
  });

  it('answers the favorites read with their ids in order and the first one\'s sport, and no sport with no favorites (#2709)', async () => {
    const favorites = [{ sportLeagueId: 'sl-nfl', sport: Sport.FOOTBALL }, { sportLeagueId: 'sl-pga', sport: Sport.GOLF }];
    const read = handlersWith(() => Promise.resolve(league), () => Promise.resolve(favorites)).getLeagueFavoriteSportLeagues;
    expect((await callHandler(read, stubRequest({ params: { id: 'league-1' } }))).body).toEqual({ favoriteSportLeagueIds: ['sl-nfl', 'sl-pga'], preferredSport: Sport.FOOTBALL });

    const none = handlersWith(() => Promise.resolve(league)).getLeagueFavoriteSportLeagues;
    expect((await callHandler(none, stubRequest({ params: { id: 'league-1' } }))).body).toEqual({ favoriteSportLeagueIds: [], preferredSport: null });
  });
});

describe('contest config template handlers', () => {
  const template = buildContestConfigTemplateDto({ id: 't1' });

  it('keeps the public list by its filters, an omitted filter read as blank, and reads the service once per filter set', async () => {
    const listTemplates = jest.fn((..._args: unknown[]) => Promise.resolve([template]));
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { listTemplates }), new ReadCache(60_000));
    const query = { sport: Sport.GOLF };

    const first = await callHandler(handlers.listTemplates, stubRequest({ query }));
    await callHandler(handlers.listTemplates, stubRequest({ query }));
    await callHandler(handlers.listTemplates, stubRequest({ query: { sport: Sport.GOLF, active: true } }));

    expect(first.body).toEqual({ templates: [template] });
    expect(listTemplates).toHaveBeenCalledTimes(2);
  });

  it('clears the kept lists once an update lands, so the next list reads afresh', async () => {
    const listTemplates = jest.fn((..._args: unknown[]) => Promise.resolve([template]));
    const updateTemplate = jest.fn((..._args: unknown[]) => Promise.resolve(template));
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { listTemplates, updateTemplate }), new ReadCache(60_000));
    await callHandler(handlers.listTemplates, stubRequest({ query: {} }));

    const reply = await callHandler(handlers.updateTemplate, stubRequest({ params: { templateId: 't1' }, body: {} }));
    await callHandler(handlers.listTemplates, stubRequest({ query: {} }));

    expect(reply.body).toEqual({ template });
    expect(listTemplates).toHaveBeenCalledTimes(2);
  });

  it('refuses a list query that asks none of the three questions with 400 CONTEST_CONFIG_TEMPLATE_LIST_QUERY_UNSUPPORTED', async () => {
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { listTemplates: () => Promise.reject(new ContestConfigTemplateListQueryError()) }), new ReadCache(60_000));

    const reply = await callHandler(handlers.listTemplates, stubRequest({ query: {} }));

    expect(reply).toMatchObject({ statusCode: 400, body: { error: { code: 'CONTEST_CONFIG_TEMPLATE_LIST_QUERY_UNSUPPORTED' } } });
  });

  it('passes an unexpected list failure on to the global error handler', async () => {
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { listTemplates: () => Promise.reject(boom) }), new ReadCache(60_000));

    await expect(callHandler(handlers.listTemplates, stubRequest({ query: { active: true } }))).rejects.toBe(boom);
  });

  it.each<[string, Error, number, string]>([
    ['a missing template with 404 CONTEST_CONFIG_TEMPLATE_NOT_FOUND', new ContestConfigTemplateNotFoundError('t1'), 404, 'CONTEST_CONFIG_TEMPLATE_NOT_FOUND'],
    ['rules of another contest type with 422 CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH', new ContestConfigTemplateRulesMismatchError('TIERED', 'DRAFT'), 422, 'CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH'],
    ['scoring settings of another definition with 422 CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH', new ContestConfigTemplateScoringMismatchError('KNOCKOUT_ROUND_POINTS', 'FINISH_POSITION_POINTS'), 422, 'CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH'],
    ['a ranked top N its league\'s poll cannot take with 422 PICK_EM_RANKED_TOP_N_UNAVAILABLE', new ContestConfigTemplateRankedTopNError(25), 422, 'PICK_EM_RANKED_TOP_N_UNAVAILABLE'],
  ])('answers an update of %s', async (_label, error, status, code) => {
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { updateTemplate: () => Promise.reject(error) }), new ReadCache(60_000));

    const reply = await callHandler(handlers.updateTemplate, stubRequest({ params: { templateId: 't1' }, body: {} }));

    expect(reply).toMatchObject({ statusCode: status, body: { error: { code } } });
  });

  it('passes an unexpected update failure on to the global error handler', async () => {
    const handlers = createContestConfigTemplateHandlers(stubInstance(ContestConfigTemplateService, { updateTemplate: () => Promise.reject(boom) }), new ReadCache(60_000));

    await expect(callHandler(handlers.updateTemplate, stubRequest({ params: { templateId: 't1' }, body: {} }))).rejects.toBe(boom);
  });
});

describe('event page handler errors', () => {
  const handlersWith = (getPage: EventPageService['getPage']) => createEventPageHandlers(
    stubInstance(EventPageService, { getPage }),
    { lists: new ReadCache<EventPageView[]>(60_000), pages: new ReadCache<EventPageView>(60_000) },
  );

  it('answers an address with no page with 404 EVENT_PAGE_NOT_FOUND', async () => {
    const handlers = handlersWith(() => Promise.reject(new EventPageNotFoundError('No page')));

    const reply = await callHandler(handlers.getEventPage, stubRequest({ params: { sport: Sport.GOLF, pageSlug: 'nope' } }));

    expect(reply).toMatchObject({ statusCode: 404, body: { error: { code: 'EVENT_PAGE_NOT_FOUND' } } });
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
    boxes: [],
    digits: null,
    periods: { unit: PeriodUnit.QUARTER, count: 4 },
    winners: [],
    entries: [],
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
      .rejects.toMatchObject({ statusCode: 401, code: 'AUTH_SESSION_REQUIRED' });
  });
});

describe('selection handlers', () => {
  const view: SelectionView = {
    contest: buildContest({ id: 'c1', name: 'Pool' }),
    sportEventId: 'ev1',
    acceptsPicks: true,
    drawOpen: false,
    rosterSize: 6,
    status: SelectionStatus.LIVE,
    entries: [],
    picks: [],
    selectionGroups: [],
    availableSportEventParticipantIds: [],
    myEntryId: null,
    selectedEntryId: null,
    selectedEntryName: null,
    tiebreakerValue: null,
    tiebreaker: null,
    isComplete: false,
    lineupSummary: null,
  };
  const pickResult: SelectionPickResult = { contestId: 'c1', entryId: 'e1', sportEventId: 'ev1', entryStatus: ContestEntryStatus.DRAFT, picks: [], lineupSummary: null };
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
    status: ContestEntryStatus.DRAFT,
    submittedAt: null,
    picksCloseAt: null,
    picksCloseInRound: null,
    ownEntry: true,
    canSubmit: false,
    missedWeek: false,
    canEdit: true,
    pickedCount: 0,
    gameCount: 0,
    confidenceCount: null,
    confidenceValues: [],
    tiebreakerMatchId: null,
    tiebreakerValue: null,
    tiebreaker: null,
    points: null,
    maxPossiblePoints: null,
    games: [],
    voidedPicks: [],
  };
  const service = {
    getSelectionState: jest.fn((..._args: unknown[]) => Promise.resolve(view)),
    selectPick: jest.fn((..._args: unknown[]) => Promise.resolve(pickResult)),
    unselectPick: jest.fn((..._args: unknown[]) => Promise.resolve(pickResult)),
    submitEntry: jest.fn((..._args: unknown[]) => Promise.resolve(view)),
    runDraw: jest.fn((..._args: unknown[]) => Promise.resolve(view)),
  };
  const predictions = {
    getGamePicks: jest.fn((..._args: unknown[]) => Promise.resolve(gamePicks)),
    saveGamePicks: jest.fn((..._args: unknown[]) => Promise.resolve(gamePicks)),
    submitGamePicks: jest.fn((..._args: unknown[]) => Promise.resolve(gamePicks)),
  };
  const handlers = createSelectionHandlers(stubInstance(SelectionService, service), stubInstance(PredictionService, predictions));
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

    expect(picked.body).toEqual({ contestId: 'c1', entryId: 'e1', sportEventId: 'ev1', entryStatus: 'DRAFT', picks: [], lineupSummary: null });
    expect(service.selectPick).toHaveBeenCalledWith({ ...params, actorUserId: 'user-1' });
    expect(service.unselectPick).toHaveBeenCalledWith({ ...params, actorUserId: undefined });
  });

  it('submits an entry\'s slot and runs a draw as the caller, answering with the room', async () => {
    await callHandler(handlers.submitContestEntry, stubRequest({ params: entryEvent, authUser: authUser() }));
    await callHandler(handlers.runContestDraw, stubRequest({ params: { contestId: 'c1' } }));

    expect(service.submitEntry).toHaveBeenCalledWith({ ...entryEvent, actorUserId: 'user-1' });
    expect(service.runDraw).toHaveBeenCalledWith({ contestId: 'c1', actorUserId: undefined });
  });

  it('refuses with 400 FST_ERR_VALIDATION a game pick naming neither a team nor a fed seat, or both, before the service is called', async () => {
    const callsBefore = predictions.saveGamePicks.mock.calls.length;
    const game = '00000000-0000-4000-8000-000000000001';
    const id = '00000000-0000-4000-8000-000000000002';

    for (const pick of [{ sportEventRoundMatchId: game }, { sportEventRoundMatchId: game, sportEventParticipantId: id, fedSeasonSeatId: id }]) {
      await expect(callHandler(handlers.saveGamePicks, stubRequest({ params: entryEvent, body: { picks: [pick] }, authUser: authUser() })))
        .rejects.toMatchObject({ code: 'FST_ERR_VALIDATION', statusCode: 400 });
    }
    expect(predictions.saveGamePicks.mock.calls.length).toBe(callsBefore);
  });

  it('reads, saves and submits game picks for the entry and slot the path names', async () => {
    const actor = { ...entryEvent, actorUserId: 'user-1' };

    await callHandler(handlers.getGamePicks, stubRequest({ params: entryEvent, authUser: authUser() }));
    await callHandler(handlers.saveGamePicks, stubRequest({ params: entryEvent, body: { picks: [], tiebreakerValue: 41 }, authUser: authUser() }));
    const submitted = await callHandler(handlers.submitGamePicks, stubRequest({ params: entryEvent }));

    expect(predictions.getGamePicks).toHaveBeenCalledWith(actor);
    expect(predictions.saveGamePicks).toHaveBeenCalledWith({ ...actor, picks: [], tiebreakerValue: 41 });
    expect(predictions.submitGamePicks).toHaveBeenCalledWith({ ...entryEvent, actorUserId: undefined });
    expect(submitted.body).toMatchObject({ submittedAt: null, games: [] });
  });
});
