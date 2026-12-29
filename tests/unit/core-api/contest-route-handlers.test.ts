/**
 * The contest route handlers (#1482), called with stand-in contest and contest management
 * services: the reads and writes a contest answers, the ETag a polled leaderboard carries, the
 * status each refusal is sent with, and that an error the handler does not own reaches the global
 * error handler unchanged.
 */
import { expect } from '@jest/globals';
import { ContestStatus, ContestType, EntryReminderBlock, LeaguePlan, ScoringDefinition, SportEventStatus } from '@poolmaster/shared/domain';
import { ContestListResponseSchema, LeaguePlanUsageResponseSchema } from '@poolmaster/shared/dto';
import { ContestManagementService } from '../../../packages/core-api/src/modules/contest-management/service';
import {
  createContestHandlers,
  createCreateContestHandler,
  createGetLeaguePlanUsageHandler,
} from '../../../packages/core-api/src/modules/contests/handler';
import {
  ContestEntryAccessError,
  ContestEntryNotFoundError,
  ContestEntryOperationError,
  ContestNotFoundError,
  ContestOperationError,
  ContestService,
} from '../../../packages/core-api/src/modules/contests/service';
import type { EntryReminderOffer } from '../../../packages/core-api/src/modules/notifications/entry-reminder-sends';
import { buildBracketLeaderboard, buildContest, buildLeague, buildContestEntryDto, buildContestLeaderboard, buildCoveredSlot, buildPickEmLeaderboard, buildSportEvent, buildSurvivorLeaderboard } from '../../factories';
import { expectDefined } from '../../support/expect-defined';
import { planEntitlementsOver } from '../../support/plan-entitlements';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { refusal } from '../../support/refusal';
import { stubInstance } from '../../support/stub-instance';

const AT = new Date('2026-04-10T12:00:00.000Z');
const boom = new Error('database down');
const contest = buildContest({ id: 'contest-1', leagueId: 'league-1', sportEventIds: ['event-1'], coveredSlots: [buildCoveredSlot({ seasonSlotId: 'season-slot-1', sportEventId: 'event-1' })] });
const masters = buildSportEvent({ id: 'event-1', name: 'The Masters', startDate: AT, status: SportEventStatus.SCHEDULED });
const entry = buildContestEntryDto({ id: 'entry-1', contestId: 'contest-1', name: 'Mine' });
/** The entry as the contest's entry list answers it. */
const listed = { id: entry.id, name: entry.name, squad: entry.squad };
/** The entry as the viewer's own entries read it. */
const mine = { id: entry.id, contestId: entry.contestId, name: entry.name, slots: [] };
const MY_PLACE = { entryId: 'entry-1', position: 3, tied: true, displayPosition: 'T3', isOut: false };
const me = authUser('user-1');
const etag = '"lb-board-key-hash"';
const read = <Board>(board: Board) => ({ etag, board });

/** The lock and first start the service computes for contest-1 (#2015, #3079). */
const CONTEST_START = new Date('2026-04-09T11:40:00.000Z');
const CONTEST_LOCK = new Date('2026-04-09T11:35:00.000Z');

function contestService(overrides: Partial<ContestService> = {}) {
  const defaults = {
    listByLeague: jest.fn((..._args: unknown[]) => Promise.resolve([contest])),
    countEntriesByContest: jest.fn((..._args: unknown[]) => Promise.resolve(new Map([['contest-1', 3]]))),
    findEventsForContests: jest.fn((..._args: unknown[]) => Promise.resolve(new Map([['event-1', masters]]))),
    findEntryCaps: jest.fn((..._args: unknown[]) => Promise.resolve(new Map([['contest-1', 50]]))),
    countAllEntriesByContest: jest.fn((..._args: unknown[]) => Promise.resolve(new Map([['contest-1', 5]]))),
    findLiveProgress: jest.fn((..._args: unknown[]) => Promise.resolve(new Map([['contest-1', { played: 2, total: 4, unit: 'WEEKS' }]]))),
    findCurrentSlotIds: jest.fn((..._args: unknown[]) => new Map([['contest-1', 'slot-1']])),
    findContestTimes: jest.fn((..._args: unknown[]) => Promise.resolve(new Map([['contest-1', { locksAt: CONTEST_LOCK, startsAt: CONTEST_START }]]))),
    findCanEnter: jest.fn((..._args: unknown[]) => Promise.resolve(new Map([['contest-1', true]]))),
    filterEntriesOpen: <C>(contests: readonly C[]) => Promise.resolve([...contests]),
    findEntryChoices: jest.fn((..._args: unknown[]) => Promise.resolve({ entriesOpen: true, canEnter: true, canWithdraw: true })),
    canManageContests: jest.fn((..._args: unknown[]) => Promise.resolve(false)),
    findOpenPickSlots: jest.fn((..._args: unknown[]) => Promise.resolve(new Map([['contest-1', 'open-week']]))),
    openPickSlotOf: jest.fn((..._args: unknown[]) => 'open-week'),
    findSlotPickWindows: jest.fn((..._args: unknown[]) => Promise.resolve({
      pickWindows: new Map([[expectDefined(contest.coveredSlots.at(0)).contestSeasonSlotId, { closesAt: CONTEST_START, isOpen: true, isRevealed: false, hasClosed: false }]]),
      isPickingOver: false,
    })),
    listMyLeagueEntries: jest.fn((..._args: unknown[]) => Promise.resolve({ contests: [{ contestId: mine.contestId, entries: [{ entry: mine, place: MY_PLACE }], bestPlace: MY_PLACE }] })),
    getContest: jest.fn((..._args: unknown[]) => Promise.resolve(contest)),
    findMyEntryIds: jest.fn((..._args: unknown[]) => Promise.resolve(['entry-1'])),
    getContestStatus: jest.fn((..._args: unknown[]) => Promise.resolve({
      contestId: 'contest-1', status: ContestStatus.OPEN, locksAt: CONTEST_LOCK, startsAt: CONTEST_START, drawnAt: null, updatedAt: CONTEST_START, answeredAt: CONTEST_LOCK, checkAgainAt: null,
    })),
    findTierSetSeasonSlots: jest.fn((..._args: unknown[]) => Promise.resolve(new Map([['event-1', 'season-slot-1']]))),
    listEntries: jest.fn((..._args: unknown[]) => Promise.resolve({ entries: [{ id: entry.id, name: entry.name, squadId: entry.squad.id, squadName: entry.squad.name }], enteredTeamCount: 1, leagueTeamCount: 4 })),
    getEntryDetail: jest.fn((..._args: unknown[]) => Promise.resolve({ entry })),
    getLeaderboard: jest.fn((..._args: unknown[]) => Promise.resolve({ ...read(buildContestLeaderboard()), times: { answeredAt: CONTEST_START, checkAgainAt: null } })),
    getBracketLeaderboard: jest.fn((..._args: unknown[]) => Promise.resolve({ ...read(buildBracketLeaderboard()), times: { answeredAt: CONTEST_START, checkAgainAt: null } })),
    getPickEmLeaderboard: jest.fn((..._args: unknown[]) => Promise.resolve(read(buildPickEmLeaderboard()))),
    getSurvivorLeaderboard: jest.fn((..._args: unknown[]) => Promise.resolve(read(buildSurvivorLeaderboard()))),
    createEntry: jest.fn((..._args: unknown[]) => Promise.resolve(entry)),
    withdrawEntry: jest.fn((..._args: unknown[]) => Promise.resolve()),
    updateEntry: jest.fn((..._args: unknown[]) => Promise.resolve(entry)),
    deleteContest: jest.fn((..._args: unknown[]) => Promise.resolve()),
    listOpenContestUsage: jest.fn((..._args: unknown[]) => Promise.resolve([{ contestId: 'contest-1', name: 'Masters Pool', entryCount: 3 }])),
  } satisfies Partial<ContestService>;
  return Object.assign(defaults, overrides);
}
function managementService(overrides: Partial<ContestManagementService> = {}) {
  return {
    createContest: jest.fn((..._args: unknown[]) => Promise.resolve('contest-1')),
    listOpenYearSportLeagues: jest.fn((..._args: unknown[]) => Promise.resolve([{ championshipYear: 2025, sportLeagueIds: ['sl-1'] }])),
    ...overrides,
  };
}
/** The commissioner's reminder offer: allowed, unless a test says otherwise. */
const reminderOffers = (offer: EntryReminderOffer = { block: null, availableAgainAt: null }) => ({ offerOf: jest.fn((..._args: unknown[]) => Promise.resolve(offer)) });
const handlersOver = (fake = contestService(), offers = reminderOffers()) => createContestHandlers(asContests(fake), offers);
const asContests = (fake: ReturnType<typeof contestService>) => stubInstance(ContestService, fake);
const asManagement = (fake: ReturnType<typeof managementService>) => stubInstance(ContestManagementService, fake);
/** The real plan entitlements, with league-1 on Pro under the shipped plan settings. */
const proLeagueEntitlements = () => planEntitlementsOver({ findById: async (id) => buildLeague({ id, plan: LeaguePlan.PRO }) });

const contestParams = { contestId: 'contest-1' };
const entryParams = { contestId: 'contest-1', entryId: 'entry-1' };

describe('contest read handlers', () => {
  it('lists a league\'s contests for the reader, with submitted entry counts, events, entry caps, live progress, the week taking picks now and whether each takes entries', async () => {
    const fake = contestService();

    const reply = await callHandler(handlersOver(fake).listContests, stubRequest({ params: { id: 'league-1' }, authUser: me }));

    expect(fake.listByLeague).toHaveBeenCalledWith('league-1', { userId: 'user-1', isRootAdmin: false });
    expect(reply.body).toMatchObject({ contests: [{
      id: 'contest-1', entryCount: 3, entriesPerContest: 50, progress: { played: 2, total: 4, unit: 'WEEKS' }, sportEvents: [{ name: 'The Masters' }], currentSlotId: 'slot-1',
      locksAt: CONTEST_LOCK.toISOString(), startsAt: CONTEST_START.toISOString(), openPickSlotId: 'open-week', canEnter: true, entriesOpen: true,
    }] });
    // canEnter starts from the same read of which contests take entries (#2881).
    expect(fake.findCanEnter).toHaveBeenCalledWith([contest], 'user-1', expect.anything(), [contest]);
    expect(fake.findOpenPickSlots).toHaveBeenCalledWith([contest], new Map([['event-1', masters]]));
    expect(fake.findCurrentSlotIds).toHaveBeenCalledWith([contest]);
    expect(fake.findContestTimes).toHaveBeenCalledWith([contest], new Map([['event-1', masters]]));
    expect(fake.findLiveProgress).toHaveBeenCalledWith([contest]);
  });

  it('answers the current contests Open first, then Live, each by its start, so no client re-sorts them', async () => {
    const live = buildContest({ id: 'live', leagueId: 'league-1', status: ContestStatus.ACTIVE });
    const openLater = buildContest({ id: 'open-later', leagueId: 'league-1', status: ContestStatus.OPEN });
    const openSoon = buildContest({ id: 'open-soon', leagueId: 'league-1', status: ContestStatus.OPEN });
    const read = [live, openLater, openSoon];
    const fake = contestService({
      listByLeague: jest.fn((..._args: unknown[]) => Promise.resolve(read)),
      findContestTimes: jest.fn((..._args: unknown[]) => Promise.resolve(new Map([
        ['live', { locksAt: new Date('2026-04-01T12:00:00.000Z'), startsAt: null }],
        ['open-later', { locksAt: new Date('2026-05-20T12:00:00.000Z'), startsAt: null }],
        ['open-soon', { locksAt: new Date('2026-05-01T12:00:00.000Z'), startsAt: null }],
      ]))),
    });
    const idsOf = (body: unknown) => ContestListResponseSchema.parse(body).contests.map((listed) => listed.id);

    const current = await callHandler(handlersOver(fake).listContests, stubRequest({ params: { id: 'league-1' }, authUser: me }));

    expect(idsOf(current.body)).toEqual(['open-soon', 'open-later', 'live']);
  });

  it('lists the caller\'s own entries in a league\'s contests', async () => {
    const fake = contestService();
    const handlers = handlersOver(fake);

    const answer = await callHandler(handlers.listMyEntries, stubRequest({ params: { id: 'league-1' }, authUser: me }));

    expect(fake.listMyLeagueEntries).toHaveBeenCalledWith('league-1', 'user-1');
    expect(answer.body).toEqual({ contests: [{ contestId: 'contest-1', entries: [{ entry: { id: 'entry-1', name: 'Mine', slots: [] }, place: MY_PLACE }], bestPlace: MY_PLACE }] });
  });

  it('answers a contest with its events, each with the slot whose set it picks from, its entry cap, the reader\'s entry summary, and each covered slot\'s pick window with whether picking is over', async () => {
    const fake = contestService();

    const reply = await callHandler(handlersOver(fake).getContest, stubRequest({ params: contestParams, authUser: me }));

    expect(fake.findMyEntryIds).toHaveBeenCalledWith(contest, 'user-1');
    expect(fake.findTierSetSeasonSlots).toHaveBeenCalledWith(contest);
    expect(fake.findSlotPickWindows).toHaveBeenCalledWith(contest, new Map([['event-1', masters]]));
    expect(reply).toMatchObject({ statusCode: 200, body: { contest: {
      id: 'contest-1', entriesPerContest: 50, sportEvents: [{ sportEventId: 'event-1', tierSetSeasonSlotId: 'season-slot-1' }],
      isPickingOver: false, coveredSlots: [{ closesAt: CONTEST_START.toISOString(), isOpen: true, isRevealed: false }], openPickSlotId: 'open-week', entriesOpen: true, canEnter: true, canWithdraw: true, canManage: false,
    } } });
    expect(fake.canManageContests).toHaveBeenCalledWith('league-1', expect.objectContaining({ userId: 'user-1' }));
    expect(fake.openPickSlotOf).toHaveBeenCalledWith(contest, expect.any(Map));
  });

  it('offers a commissioner the entry reminder with when it is available again, and reads and says nothing about it to a member', async () => {
    const offers = reminderOffers({ block: EntryReminderBlock.SENT_RECENTLY, availableAgainAt: AT });
    const request = () => stubRequest({ params: contestParams, authUser: me });

    const commissioner = await callHandler(handlersOver(contestService({ canManageContests: () => Promise.resolve(true) }), offers).getContest, request());
    expect(commissioner.body).toMatchObject({ contest: { canManage: true, entryReminder: { block: 'SENT_RECENTLY', availableAgainAt: AT.toISOString() } } });
    expect(offers.offerOf).toHaveBeenCalledWith(contest, true);

    offers.offerOf.mockClear();
    const member = await callHandler(handlersOver(contestService(), offers).getContest, request());
    expect(member.body).toMatchObject({ contest: { canManage: false, entryReminder: null } });
    expect(offers.offerOf).not.toHaveBeenCalled();
  });

  it('answers a contest with no entry cap with none', async () => {
    const reply = await callHandler(handlersOver(contestService({ findEntryCaps: () => Promise.resolve(new Map()) })).getContest, stubRequest({ params: contestParams, authUser: me }));

    expect(reply.body).toMatchObject({ contest: { entriesPerContest: null } });
  });

  it('answers a contest\'s status check with its status, times and when to check again, asked as the viewer (#4095)', async () => {
    const fake = contestService();

    const reply = await callHandler(handlersOver(fake).getContestStatus, stubRequest({ params: contestParams, authUser: me }));

    expect(fake.getContestStatus).toHaveBeenCalledWith('contest-1', { userId: 'user-1', isRootAdmin: false });
    expect(reply).toMatchObject({ statusCode: 200, body: { contestStatus: {
      contestId: 'contest-1', status: 'OPEN', locksAt: CONTEST_LOCK.toISOString(), startsAt: CONTEST_START.toISOString(), drawnAt: null, updatedAt: CONTEST_START.toISOString(), answeredAt: CONTEST_LOCK.toISOString(), checkAgainAt: null,
    } } });
  });

  it('answers the status check of a contest the viewer may not see with 404 CONTEST_NOT_FOUND', async () => {
    const reply = await callHandler(handlersOver(contestService({ getContestStatus: () => Promise.resolve(null) })).getContestStatus, stubRequest({ params: contestParams, authUser: me }));

    expect(reply).toMatchObject({ statusCode: 404, body: { error: { code: 'CONTEST_NOT_FOUND' } } });
  });

  it('answers a missing contest with 404 CONTEST_NOT_FOUND', async () => {
    const reply = await callHandler(handlersOver(contestService({ getContest: () => Promise.resolve(null) })).getContest, stubRequest({ params: contestParams, authUser: me }));

    expect(reply).toMatchObject({ statusCode: 404, body: { error: { code: 'CONTEST_NOT_FOUND' } } });
  });

  it('lists a contest\'s entries as the one list of rows with how many of the league\'s teams have entered, and answers one entry whole', async () => {
    const handlers = handlersOver();

    const list = await callHandler(handlers.listEntries, stubRequest({ params: contestParams, authUser: me }));
    const one = await callHandler(handlers.getEntry, stubRequest({ params: entryParams, authUser: me }));

    expect(list.body).toEqual({ entries: [listed], enteredTeamCount: 1, leagueTeamCount: 4 });
    expect(one.body).toEqual({ contestId: 'contest-1', entry });
  });
});

describe.each([
  ['getLeaderboard', 'getLeaderboard'],
  ['getBracketLeaderboard', 'getBracketLeaderboard'],
  ['getPickEmLeaderboard', 'getPickEmLeaderboard'],
  ['getSurvivorLeaderboard', 'getSurvivorLeaderboard'],
] as const)('leaderboard handler %s', (handler, method) => {
  it('answers with the stored board and its ETag', async () => {
    const fake = contestService();

    const reply = await callHandler(handlersOver(fake)[handler], stubRequest({ params: contestParams, query: {}, authUser: me }));

    expect(reply).toMatchObject({ statusCode: 200, headers: { etag }, body: { entries: [] } });
  });

  it('answers a poll that already holds this board with 304 and no body', async () => {
    const reply = await callHandler(handlersOver()[handler], stubRequest({ params: contestParams, query: {}, headers: { 'if-none-match': etag }, authUser: me }));

    expect(reply.statusCode).toBe(304);
    expect(reply.body).toBeUndefined();
  });

  it('answers a missing contest with 404 CONTEST_NOT_FOUND, a refused read with 400 and its code, and passes anything else on', async () => {
    const request = () => stubRequest({ params: contestParams, query: {}, authUser: me });
    const over = (error: Error) => handlersOver(contestService({ [method]: () => Promise.reject(error) }))[handler];

    expect(await callHandler(over(new ContestNotFoundError('contest-1')), request())).toMatchObject({ statusCode: 404, body: { error: { code: 'CONTEST_NOT_FOUND' } } });
    expect(await callHandler(over(new ContestOperationError('Not yet', 'CONTEST_LEADERBOARD_PICKS_HIDDEN')), request())).toMatchObject({ statusCode: 400, body: { error: { code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN' } } });
    await expect(callHandler(over(boom), request())).rejects.toBe(boom);
  });
});

describe('contest leaderboard event filter', () => {
  it('reads the leaderboard for the event the query names, narrowed by the query\'s My entries and search (#3173)', async () => {
    const fake = contestService();

    await callHandler(handlersOver(fake).getLeaderboard, stubRequest({ params: contestParams, query: { sportEventId: 'event-1' }, authUser: me }));
    await callHandler(handlersOver(fake).getLeaderboard, stubRequest({ params: contestParams, query: { mine: true, search: 'kings' }, authUser: me }));

    expect(fake.getLeaderboard).toHaveBeenNthCalledWith(1, 'contest-1', 'user-1', 'event-1', { mine: undefined, search: undefined });
    expect(fake.getLeaderboard).toHaveBeenNthCalledWith(2, 'contest-1', 'user-1', undefined, { mine: true, search: 'kings' });
  });

  it('answers a refused entry read on the leaderboard with 400 and its code', async () => {
    const handlers = handlersOver(contestService({ getLeaderboard: () => Promise.reject(new ContestEntryOperationError('Hidden', 'CONTEST_ENTRY_LOCKED')) }));

    expect(await callHandler(handlers.getLeaderboard, stubRequest({ params: contestParams, query: {}, authUser: me })))
      .toMatchObject({ statusCode: 400, body: { error: { code: 'CONTEST_ENTRY_LOCKED' } } });
  });
});

const entryHandlers = {
  listEntries: { method: 'listEntries', request: () => stubRequest({ params: contestParams, authUser: me }) },
  getEntry: { method: 'getEntryDetail', request: () => stubRequest({ params: entryParams, authUser: me }) },
  createMyEntry: { method: 'createEntry', request: () => stubRequest({ params: contestParams, authUser: me }) },
  withdrawEntry: { method: 'withdrawEntry', request: () => stubRequest({ params: entryParams, authUser: me }) },
  updateEntry: { method: 'updateEntry', request: () => stubRequest({ params: entryParams, body: { name: 'Renamed' }, authUser: me }) },
} as const;
type EntryHandler = keyof typeof entryHandlers;
const notFound = new ContestNotFoundError('contest-1');
const entryNotFound = new ContestEntryNotFoundError('contest-1', 'squad-1');
const denied = new ContestEntryAccessError('Not your squad', 'SQUAD_OWNER_REQUIRED');
const refused = new ContestEntryOperationError('Locked', 'CONTEST_ENTRY_LOCKED');

describe('contest entry handlers', () => {
  it('creates the caller\'s entry with 201, withdraws the entry it names, and renames it', async () => {
    const fake = contestService();
    const handlers = handlersOver(fake);

    const created = await callHandler(handlers.createMyEntry, entryHandlers.createMyEntry.request());
    const deleted = await callHandler(handlers.withdrawEntry, entryHandlers.withdrawEntry.request());
    const updated = await callHandler(handlers.updateEntry, stubRequest({ params: entryParams, body: { name: ' Renamed ', tiebreakerValue: 140 }, authUser: me }));

    expect(created).toMatchObject({ statusCode: 201, body: { contestId: 'contest-1', entry } });
    expect(deleted.body).toEqual({ contestId: 'contest-1', deleted: true });
    expect(fake.withdrawEntry).toHaveBeenCalledWith('contest-1', 'entry-1', 'user-1');
    expect(fake.updateEntry).toHaveBeenCalledWith('contest-1', 'entry-1', 'user-1', { name: 'Renamed', tiebreakerValue: 140 });
    expect(updated.body).toEqual({ contestId: 'contest-1', entry });
  });

  it.each([
    ['listEntries', notFound, 404, 'CONTEST_NOT_FOUND'],
    ['listEntries', refused, 400, 'CONTEST_ENTRY_LOCKED'],
    ['getEntry', notFound, 404, 'CONTEST_ENTRY_NOT_FOUND'],
    ['getEntry', entryNotFound, 404, 'CONTEST_ENTRY_NOT_FOUND'],
    ['getEntry', refused, 400, 'CONTEST_ENTRY_LOCKED'],
    ['createMyEntry', notFound, 404, 'CONTEST_NOT_FOUND'],
    ['createMyEntry', entryNotFound, 404, 'CONTEST_NOT_FOUND'],
    ['createMyEntry', denied, 403, 'SQUAD_OWNER_REQUIRED'],
    ['createMyEntry', refused, 400, 'CONTEST_ENTRY_LOCKED'],
    ['createMyEntry', new ContestEntryOperationError('No more', 'CONTEST_ENTRY_LIMIT_REACHED'), 409, 'CONTEST_ENTRY_LIMIT_REACHED'],
    ['createMyEntry', new ContestEntryOperationError('Full', 'CONTEST_FULL'), 409, 'CONTEST_FULL'],
    ['createMyEntry', new ContestEntryOperationError('Gone', 'SQUAD_NOT_FOUND'), 404, 'SQUAD_NOT_FOUND'],
    ['withdrawEntry', notFound, 404, 'CONTEST_ENTRY_NOT_FOUND'],
    ['withdrawEntry', entryNotFound, 404, 'CONTEST_ENTRY_NOT_FOUND'],
    ['withdrawEntry', denied, 403, 'SQUAD_OWNER_REQUIRED'],
    ['withdrawEntry', refused, 400, 'CONTEST_ENTRY_LOCKED'],
    ['updateEntry', notFound, 404, 'CONTEST_ENTRY_NOT_FOUND'],
    ['updateEntry', entryNotFound, 404, 'CONTEST_ENTRY_NOT_FOUND'],
    ['updateEntry', denied, 403, 'SQUAD_OWNER_REQUIRED'],
    ['updateEntry', refused, 400, 'CONTEST_ENTRY_LOCKED'],
  ] as Array<[EntryHandler, Error, number, string]>)('%s answers %p with %i and code %s', async (handler, error, status, code) => {
    const { method, request } = entryHandlers[handler];
    const handlers = handlersOver(contestService({ [method]: () => Promise.reject(error) }));

    expect(await callHandler(handlers[handler], request())).toMatchObject({ statusCode: status, body: { error: { code } } });
  });

  it.each(Object.keys(entryHandlers) as EntryHandler[])('%s passes an unexpected failure on to the global error handler', async (handler) => {
    const { method, request } = entryHandlers[handler];
    const handlers = handlersOver(contestService({ [method]: () => Promise.reject(boom) }));

    await expect(callHandler(handlers[handler], request())).rejects.toBe(boom);
  });

  it('answers an entry change that names no field with 400 FST_ERR_VALIDATION, changing nothing', async () => {
    const fake = contestService();

    expect(await callHandler(handlersOver(fake).updateEntry, stubRequest({ params: entryParams, body: {}, authUser: me })))
      .toMatchObject({ statusCode: 400, body: { error: { code: 'FST_ERR_VALIDATION' } } });
    expect(fake.updateEntry).not.toHaveBeenCalled();
  });
});

describe('contest delete handler', () => {
  it('deletes a contest with 204 and no body', async () => {
    const reply = await callHandler(handlersOver().deleteContest, stubRequest({ params: contestParams }));

    expect(reply.statusCode).toBe(204);
    expect(reply.body).toBeUndefined();
  });

  it('answers a missing contest with 404, a refused delete with 400 and its code, and passes anything else on', async () => {
    const request = () => stubRequest({ params: contestParams });
    const over = (error: Error) => handlersOver(contestService({ deleteContest: () => Promise.reject(error) })).deleteContest;

    expect(await callHandler(over(notFound), request())).toMatchObject({ statusCode: 404, body: { error: { code: 'CONTEST_NOT_FOUND' } } });
    expect(await callHandler(over(new ContestOperationError('Started', 'CONTEST_DELETE_STATUS_INVALID')), request()))
      .toMatchObject({ statusCode: 400, body: { error: { code: 'CONTEST_DELETE_STATUS_INVALID' } } });
    await expect(callHandler(over(boom), request())).rejects.toBe(boom);
  });
});

describe('contest create handler', () => {
  const valid = {
    name: 'Majors',
    sportEventIds: ['3f1c4a62-9d1e-4b1a-8f7e-2c5d6e7f8a9b'],
    contestType: ContestType.TIERED,
    templateId: '7a2b3c4d-5e6f-4a1b-9c8d-0e1f2a3b4c5d',
  };
  const createOver = (contests = contestService(), management = managementService()) => createCreateContestHandler(asContests(contests), asManagement(management));

  it('creates a contest in the league with 201 and the contest as a read answers it', async () => {
    const management = managementService();

    const reply = await callHandler(createOver(contestService(), management), stubRequest({ params: { id: 'league-1' }, body: valid }));

    expect(management.createContest).toHaveBeenCalledWith({ leagueId: 'league-1' }, valid);
    expect(reply).toMatchObject({ statusCode: 201, body: { contest: { id: 'contest-1', entriesPerContest: 50 } } });
  });

  it('answers a created contest with no entry cap with none', async () => {
    const reply = await callHandler(createOver(contestService({ findEntryCaps: () => Promise.resolve(new Map()) })), stubRequest({ params: { id: 'league-1' }, body: valid }));

    expect(reply.body).toMatchObject({ contest: { entriesPerContest: null } });
  });

  it('refuses a create naming neither a template nor a configuration with 400 CONTEST_CONFIGURATION_REQUIRED, creating nothing', async () => {
    const management = managementService();

    const reply = await callHandler(createOver(contestService(), management), stubRequest({ params: { id: 'league-1' }, body: { ...valid, templateId: undefined } }));

    expect(reply).toMatchObject({ statusCode: 400, body: { error: { code: 'CONTEST_CONFIGURATION_REQUIRED' } } });
    expect(management.createContest).not.toHaveBeenCalled();
  });

  it('refuses a create whose place points rise with 400 FST_ERR_VALIDATION, naming the places so the form shows it there, creating nothing', async () => {
    const management = managementService();
    const configuration = {
      contestType: ContestType.TIERED,
      picksPerTier: 1,
      countedScores: 4,
      maxEntriesPerSquad: null,
      scoring: { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 3 }, { place: 2, points: 5 }], didNotFinishPoints: 0 } },
    };

    const reply = await callHandler(createOver(contestService(), management), stubRequest({ params: { id: 'league-1' }, body: { ...valid, configuration } }));

    expect(reply).toMatchObject({
      statusCode: 400,
      body: { error: { code: 'FST_ERR_VALIDATION', message: 'A better finishing place cannot score fewer points than a worse one.', details: [{ path: ['configuration', 'scoring', 'settings', 'places'] }] } },
    });
    expect(management.createContest).not.toHaveBeenCalled();
  });

  it('refuses a malformed create with 400 FST_ERR_VALIDATION', async () => {
    const reply = await callHandler(createOver(), stubRequest({ params: { id: 'league-1' }, body: { ...valid, name: '' } }));

    expect(reply).toMatchObject({ statusCode: 400, body: { error: { code: 'FST_ERR_VALIDATION' } } });
  });

  it('answers a refused create with the error\'s own status and code', async () => {
    const management = managementService({ createContest: () => Promise.reject(refusal('CONTEST_CONFIGURATION_LOCKED', 409, 'Locked')) });

    await expect(callHandler(createOver(contestService(), management), stubRequest({ params: { id: 'league-1' }, body: valid })))
      .rejects.toMatchObject({ statusCode: 409, code: 'CONTEST_CONFIGURATION_LOCKED' });
  });

  it('passes a created contest that cannot be read back, and any unexpected failure, on to the global error handler', async () => {
    const request = () => stubRequest({ params: { id: 'league-1' }, body: valid });

    await expect(callHandler(createOver(contestService({ getContest: () => Promise.resolve(null) })), request())).rejects.toBeInstanceOf(ContestNotFoundError);
    await expect(callHandler(createOver(contestService(), managementService({ createContest: () => Promise.reject(boom) })), request())).rejects.toBe(boom);
  });
});

describe('league plan usage handlers', () => {
  it('answers a league\'s plan usage with each open championship year\'s sports leagues and its open contests, never the clock\'s year', async () => {
    const management = managementService();

    const reply = await callHandler(createGetLeaguePlanUsageHandler(asContests(contestService()), asManagement(management), proLeagueEntitlements()), stubRequest({ params: { id: 'league-1' } }));

    expect(management.listOpenYearSportLeagues).toHaveBeenCalledWith('league-1');
    expect(reply.body).toMatchObject({
      years: [{ championshipYear: 2025, sportLeagueIds: ['sl-1'] }],
      openContests: [{ contestId: 'contest-1', name: 'Masters Pool', entryCount: 3 }],
      fullestOpenContest: { contestId: 'contest-1', name: 'Masters Pool', entryCount: 3 },
      capUsage: { ENTRIES_PER_CONTEST: 3, SPORTS_LEAGUES_PER_YEAR: 1 },
    });
  });

  it('answers what moving a Pro league to each other plan would do, lowest first, with Platinum selectable by a root admin only (#3134)', async () => {
    const handler = createGetLeaguePlanUsageHandler(asContests(contestService()), asManagement(managementService()), proLeagueEntitlements());

    const asCommissioner = await callHandler(handler, stubRequest({ params: { id: 'league-1' }, authUser: me }));
    const asRootAdmin = await callHandler(handler, stubRequest({ params: { id: 'league-1' }, authUser: authUser('admin-1', { isRootAdmin: true }) }));

    const changes = (reply: typeof asCommissioner) => LeaguePlanUsageResponseSchema.pick({ planChanges: true }).parse(reply.body).planChanges
      .map((change) => [change.plan, change.isUpgrade, change.selectable]);
    expect(changes(asCommissioner)).toEqual([
      [LeaguePlan.FREE, false, true],
      [LeaguePlan.PREMIUM, true, true],
      [LeaguePlan.PLATINUM, true, false],
    ]);
    expect(changes(asRootAdmin)).toEqual([
      [LeaguePlan.FREE, false, true],
      [LeaguePlan.PREMIUM, true, true],
      [LeaguePlan.PLATINUM, true, true],
    ]);
  });
});
