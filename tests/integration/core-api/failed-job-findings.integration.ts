/**
 * Jobs that failed for good on Findings (#3309) against real Postgres, over HTTP: a job of a type
 * whose failure needs a root admin shows as one ERROR row until it is run again, a newer job of its
 * subject succeeds, or a root admin closes it; one whose next run replaces it never shows. The
 * close is the job status owner's move, the count includes the open ones, and retention keeps an
 * open one however old. No mocks.
 */
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  BackgroundJobStatus,
  BackgroundJobSubjectKind,
  BackgroundJobType,
  ProviderCode,
  Sport,
  backgroundJobTypesNeedingAdmin,
  FindingsRowSource,
  JobErrorType,
  type BackgroundJobRequest,
} from '@poolmaster/shared/domain';
import { zActivityJobResponse, zErrorEnvelope, zFindingsListResponse, zProviderSyncFindingCountsResponse } from '@poolmaster/contract/sdk/schemas';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { activateEventContestsJob } from '../../../packages/core-api/src/modules/events/event-contests-job-requests';
import { settleSlotContestsJob } from '../../../packages/core-api/src/modules/contests/settle-slot-job-requests';
import { rateLeaguePlayersRequest } from '../../../packages/core-api/src/modules/player-ratings/rate-league-players-job';
import { asWriteRoute, cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { expectSameStatementCount } from '../query-scaling';
import { failedJob, partlyFailedJob, succeededJob, systemJobRequests } from '../../support/failed-jobs';
import { insertTestSportLeague } from '../../support/test-sport-league';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
  await getPrisma().backgroundJob.deleteMany();
  // The counts include the kinds of email that failed (#4595); another suite may have left some.
  await getPrisma().emailMessage.deleteMany();
});

const DAY_MS = 24 * 60 * 60_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

/** Builds job requests as the app's builders do; the app's client exists once the tests set up. */
const requests = () => systemJobRequests(getAppPrisma());

function repository() {
  return integrationOwners().jobQueue.backgroundJobs;
}

async function golfLeague(): Promise<string> {
  return (await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Failed Jobs Tour ${randomUUID().slice(0, 8)}`, withSeason: false })).id;
}

/** A league's rating job (NEEDS_ADMIN), keyed by its league as the app queues it. */
function rating(sportLeagueId: string): Omit<BackgroundJobRequest, 'runAt'> {
  return rateLeaguePlayersRequest(requests(), sportLeagueId);
}

/** A field sync (NEXT_RUN_REPLACES): the sync tick queues it again. */
function fieldSync(): Omit<BackgroundJobRequest, 'runAt'> {
  return requests().request(BackgroundJobType.SYNC_EVENT_FIELD, { of: EventSyncOf.OWN_RUN, sportEventId: randomUUID() }, { dedupeKey: null });
}

/** A slot's settle (NEEDS_ADMIN), whose contests are its items. */
function slotSettle(seasonSlotId: string = randomUUID()): Omit<BackgroundJobRequest, 'runAt'> {
  return requests().request(BackgroundJobType.SETTLE_SLOT_CONTESTS, { seasonSlotId, settleAt: new Date().toISOString() }, { dedupeKey: null });
}

/** The types whose failure needs a root admin: what Findings asks the job table for. */
const needingAdmin = () => backgroundJobTypesNeedingAdmin(backgroundJobTypeDefinitions.allDefinitions());

/** A sync of a league's events that finished with one of its Seasons failed (NEXT_RUN_REPLACES). */
async function partlyFailedSync(sportLeagueId: string, completedAt: Date = new Date()): Promise<string> {
  const jobId = await succeededJob(getAppPrisma(), { ...fieldSync(), type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId }, completedAt);
  await getPrisma().backgroundJob.update({ where: { id: jobId }, data: { status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, itemErrorCount: 1 } });
  return jobId;
}

async function asRootAdmin(method: 'GET' | 'POST', url: string) {
  const rootAdmin = await createTestUser({ isRootAdmin: true });
  return { rootAdmin, response: await getApp().inject({ method, url, headers: rootAdmin.headers, ...(method === 'POST' ? { payload: {} } : {}) }) };
}

async function failedJobIds(): Promise<string[]> {
  const { response } = await asRootAdmin('GET', '/api/v1/ingestion/findings');
  expect(response.statusCode).toBe(200);
  return zFindingsListResponse.parse(response.json()).rows.flatMap((row) => (row.failedJob === null ? [] : [row.failedJob.id]));
}

describe('GET /api/v1/ingestion/findings', () => {
  it('shows a failed job whose failure needs a root admin as one ERROR row needing action, with Retry and Close, and never one whose next run replaces it', async () => {
    const league = await golfLeague();
    const needsAdmin = await failedJob(getAppPrisma(), rating(league), JobErrorType.BAD_DATA);
    await failedJob(getAppPrisma(), fieldSync(), JobErrorType.BAD_DATA);

    const { response } = await asRootAdmin('GET', '/api/v1/ingestion/findings');
    const rows = zFindingsListResponse.parse(response.json()).rows.filter((row) => row.source === FindingsRowSource.FAILED_JOB);

    expect(rows.map((row) => [row.failedJob?.id, row.severity, row.needsAction, row.failedJob?.canRetry, row.failedJob?.canClose, row.failedJob?.sportLeague?.id])).toEqual([
      [needsAdmin, 'ERROR', true, true, true, league],
    ]);
  });

  it('drops a failed job once it is run again, and once a newer job of the same type and subject succeeds, but keeps it for an older success or another subject', async () => {
    const [retried, superseded, olderSuccess, otherSubject] = [await golfLeague(), await golfLeague(), await golfLeague(), await golfLeague()];
    const retriedId = await failedJob(getAppPrisma(), rating(retried), JobErrorType.BAD_DATA);
    await failedJob(getAppPrisma(), rating(superseded), JobErrorType.BAD_DATA, daysAgo(2));
    await succeededJob(getAppPrisma(), rating(superseded), daysAgo(1));
    await succeededJob(getAppPrisma(), rating(olderSuccess), daysAgo(3));
    const keptId = await failedJob(getAppPrisma(), rating(olderSuccess), JobErrorType.BAD_DATA, daysAgo(2));
    const otherId = await failedJob(getAppPrisma(), rating(otherSubject), JobErrorType.BAD_DATA, daysAgo(2));
    await succeededJob(getAppPrisma(), rating(await golfLeague()), daysAgo(1));

    const { response } = await asRootAdmin('POST', `/api/v1/activity/jobs/${retriedId}/retry`);
    expect(response.statusCode).toBe(200);

    expect((await failedJobIds()).sort()).toEqual([keptId, otherId].sort());
  });

  it('drops a failed job a root admin closed, recording who closed it and when, and refuses a second close with 409 and an unknown job with 404', async () => {
    const jobId = await failedJob(getAppPrisma(), rating(await golfLeague()), JobErrorType.BAD_DATA);

    const { rootAdmin, response } = await asRootAdmin('POST', `/api/v1/activity/jobs/${jobId}/close`);
    const again = await getApp().inject({ method: 'POST', url: `/api/v1/activity/jobs/${jobId}/close`, headers: rootAdmin.headers, payload: {} });
    const missing = await getApp().inject({ method: 'POST', url: `/api/v1/activity/jobs/${randomUUID()}/close`, headers: rootAdmin.headers, payload: {} });

    expect(response.statusCode).toBe(200);
    expect(zActivityJobResponse.parse(response.json()).job).toMatchObject({ id: jobId, status: BackgroundJobStatus.CLOSED, canRetry: false, canClose: false });
    expect(await getPrisma().backgroundJob.findUniqueOrThrow({ where: { id: jobId }, select: { closedByUserId: true, closedAt: true } })).toMatchObject({ closedByUserId: rootAdmin.user.id, closedAt: expect.any(Date) });
    expect([again.statusCode, zErrorEnvelope.parse(again.json()).error.code]).toEqual([409, 'ACTIVITY_JOB_NOT_FAILED']);
    expect([missing.statusCode, zErrorEnvelope.parse(missing.json()).error.code]).toEqual([404, 'ACTIVITY_JOB_NOT_FOUND']);
    expect(await failedJobIds()).toEqual([]);
  });

  it('shows a job that finished with failed items as one WARNING row below the errors, whatever its item count, and never one whose next run replaces it (#4495)', async () => {
    const partly = await partlyFailedJob(getAppPrisma(), slotSettle());
    const failed = await failedJob(getAppPrisma(), rating(await golfLeague()), JobErrorType.BAD_DATA, daysAgo(1));
    await partlyFailedSync(await golfLeague());

    const { response } = await asRootAdmin('GET', '/api/v1/ingestion/findings');
    const rows = zFindingsListResponse.parse(response.json()).rows.filter((row) => row.source === FindingsRowSource.FAILED_JOB);

    expect(rows.map((row) => [row.failedJob?.id, row.severity, row.needsAction, row.failedJob?.itemErrorCount, row.failedJob?.canRetry, row.failedJob?.canClose])).toEqual([
      [failed, 'ERROR', true, 0, true, true],
      [partly, 'WARNING', true, 1, true, true],
    ]);
  });

  it('drops a job that finished with failed items once a newer job of its type and subject succeeds, or once a root admin closes it, its items staying as they ended (#4495)', async () => {
    const slot = randomUUID();
    await partlyFailedJob(getAppPrisma(), slotSettle(slot), daysAgo(2));
    await succeededJob(getAppPrisma(), slotSettle(slot), daysAgo(1));
    const open = await partlyFailedJob(getAppPrisma(), slotSettle(), daysAgo(2));
    expect(await failedJobIds()).toEqual([open]);

    const { response } = await asRootAdmin('POST', `/api/v1/activity/jobs/${open}/close`);

    expect(response.statusCode).toBe(200);
    expect(zActivityJobResponse.parse(response.json()).job).toMatchObject({ id: open, status: BackgroundJobStatus.CLOSED, itemErrorCount: 1, canRetry: false, canClose: false });
    expect(await failedJobIds()).toEqual([]);
    expect((await getPrisma().jobItem.findMany({ where: { jobId: open }, orderBy: { code: 'asc' }, select: { code: true, status: true } }))).toEqual([{ code: 'DONE', status: 'SUCCEEDED' }, { code: 'FAILED', status: 'FAILED' }]);
  });

  it('refuses a caller who is not a root admin with 403, on the list and on a close', async () => {
    const member = await createTestUser();

    const list = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings', headers: member.headers });
    const close = await getApp().inject({ method: 'POST', url: `/api/v1/activity/jobs/${randomUUID()}/close`, headers: member.headers, payload: {} });

    expect([list.statusCode, close.statusCode]).toEqual([403, 403]);
  });
});

describe('a failed job\'s subject, from its typed payload (#3309)', () => {
  it('drops a failed go-live job once a later go-live job of the same event succeeds, though each is keyed to its own run time', async () => {
    const event = randomUUID();
    const failed = await failedJob(getAppPrisma(), activateEventContestsJob(requests(), event, new Date(Date.now() + DAY_MS)), JobErrorType.BAD_DATA, daysAgo(2));
    const otherEvent = await failedJob(getAppPrisma(), activateEventContestsJob(requests(), randomUUID(), new Date(Date.now() + DAY_MS)), JobErrorType.BAD_DATA, daysAgo(2));
    await succeededJob(getAppPrisma(), activateEventContestsJob(requests(), event, new Date(Date.now() + 2 * DAY_MS)), daysAgo(1));

    const shown = await failedJobIds();
    expect([shown.includes(failed), shown.includes(otherEvent)]).toEqual([false, true]);
  });

  it('drops a failed settle of a slot\'s contests once a later settle of the same slot succeeds, whatever queued each: a Re-settle after the failure clears it', async () => {
    const seasonSlotId = randomUUID();
    const sportEventId = randomUUID();
    const failed = await failedJob(getAppPrisma(), settleSlotContestsJob(requests(), { seasonSlotId, sportEventId, settleAt: daysAgo(3) }), JobErrorType.BAD_DATA, daysAgo(2));
    await succeededJob(getAppPrisma(), settleSlotContestsJob(requests(), { seasonSlotId, sportEventId, settleAt: daysAgo(2) }), daysAgo(1));

    expect(await failedJobIds()).not.toContain(failed);
  });

  it('keeps a failed job of a type whose failure nothing replaces, such as resolving mapped participants\' findings, after a later job of the same payload succeeds', async () => {
    const payload = { sportLeagueId: await golfLeague(), provider: { id: randomUUID(), code: ProviderCode.BALLDONTLIE }, externalIds: ['player-1'] };
    const failed = await failedJob(getAppPrisma(), requests().request(BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS, payload, { dedupeKey: null }), JobErrorType.BAD_DATA, daysAgo(2));
    await succeededJob(getAppPrisma(), requests().request(BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS, payload, { dedupeKey: null }), daysAgo(1));

    expect(await failedJobIds()).toContain(failed);
    expect(await getPrisma().backgroundJob.findUniqueOrThrow({ where: { id: failed }, select: { subjectKind: true, subjectId: true } })).toEqual({ subjectKind: null, subjectId: null });
  });

  it('never shows an at-once join email that failed for good, since the next day\'s email tells every join not told at once', async () => {
    const failed = await failedJob(getAppPrisma(), requests().request(BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL, { leagueId: randomUUID(), userId: randomUUID() }, { dedupeKey: null }), JobErrorType.BAD_DATA);

    expect(await failedJobIds()).not.toContain(failed);
  });

  it('shows a next-day joins email that failed for good, since no later sweep covers that day', async () => {
    const leagueId = randomUUID();
    const failed = await failedJob(getAppPrisma(), requests().request(BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS, { leagueId, day: '2026-12-20' }, { dedupeKey: null }), JobErrorType.BAD_DATA);

    expect(await failedJobIds()).toContain(failed);
  });
});

describe('GET /api/v1/ingestion/sync-findings/counts with failed jobs', () => {
  it('counts each open job that failed or finished with failed items and needs a root admin: in its league\'s share when about one, in withoutSportLeague when about none, and in the total', async () => {
    const league = await golfLeague();
    await failedJob(getAppPrisma(), rating(league), JobErrorType.BAD_DATA);
    await failedJob(getAppPrisma(), requests().request(BackgroundJobType.SETTLE_SLOT_CONTESTS, { seasonSlotId: randomUUID(), settleAt: new Date().toISOString() }, { dedupeKey: null }), JobErrorType.BAD_DATA);
    await partlyFailedJob(getAppPrisma(), slotSettle());
    await failedJob(getAppPrisma(), fieldSync(), JobErrorType.BAD_DATA);
    await partlyFailedSync(league);

    const { response } = await asRootAdmin('GET', '/api/v1/ingestion/sync-findings/counts');
    const counts = zProviderSyncFindingCountsResponse.parse(response.json());

    expect(counts.sportLeagues.find((entry) => entry.sportLeagueId === league)?.count).toBe(1);
    expect(counts.withoutSportLeague).toBe(2);
    expect(counts.needsAction).toBe(counts.sportLeagues.reduce((sum, entry) => sum + entry.count, 0) + counts.withoutSportLeague);
  });
});

describe('BackgroundJobRepository.findOpenFailedOfTypes and failed job retention (#3309)', () => {
  it('[open] [leaves-others] findOpenFailedOfTypes answers the open failed jobs of the asked types, newest failure first, leaving other types, other statuses and failures a newer success of their subject did', async () => {
    const [first, second, done] = [await golfLeague(), await golfLeague(), await golfLeague()];
    const older = await failedJob(getAppPrisma(), rating(first), JobErrorType.BAD_DATA, daysAgo(2));
    const newer = await failedJob(getAppPrisma(), rating(second), JobErrorType.BAD_DATA, daysAgo(1));
    await failedJob(getAppPrisma(), rating(done), JobErrorType.BAD_DATA, daysAgo(2));
    await succeededJob(getAppPrisma(), rating(done), daysAgo(1));
    await failedJob(getAppPrisma(), fieldSync(), JobErrorType.BAD_DATA);

    expect((await repository().findOpenFailedOfTypes(backgroundJobTypesNeedingAdmin(backgroundJobTypeDefinitions.allDefinitions()))).map((job) => job.id)).toEqual([newer, older]);
    expect(await repository().findOpenFailedOfTypes([])).toEqual([]);
  });

  it('[open] [leaves-others] BackgroundJobRepository.findSubjectsWithOpenFailure answers the named subjects with an open failed job of the type, leaving a subject not named, one a newer success did and a job of another type', async () => {
    const [open, unnamed, done, none] = [await golfLeague(), await golfLeague(), await golfLeague(), await golfLeague()];
    await failedJob(getAppPrisma(), rating(open), JobErrorType.BAD_DATA, daysAgo(3));
    await failedJob(getAppPrisma(), rating(open), JobErrorType.BAD_DATA, daysAgo(2));
    await failedJob(getAppPrisma(), rating(unnamed), JobErrorType.BAD_DATA, daysAgo(2));
    await failedJob(getAppPrisma(), rating(done), JobErrorType.BAD_DATA, daysAgo(2));
    await succeededJob(getAppPrisma(), rating(done), daysAgo(1));
    const failuresOf = (ids: readonly string[], type: BackgroundJobType = BackgroundJobType.RATE_LEAGUE_PLAYERS) => repository().findSubjectsWithOpenFailure(type, { kind: BackgroundJobSubjectKind.SPORT_LEAGUE, ids });

    expect(await failuresOf([open, done, none])).toEqual(new Set([open]));
    expect(await failuresOf([open], BackgroundJobType.SETTLE_SLOT_CONTESTS)).toEqual(new Set());
    expect(await failuresOf([])).toEqual(new Set());
  });

  it('[item-errors] [leaves-others] findOpenFailedOfTypes, findSubjectsWithOpenFailure and countOpenFailedOfTypesByScope take a job that finished with failed items as they take a failed one, leaving other types and one a newer success of its subject did (#4495)', async () => {
    const [openSlot, doneSlot] = [randomUUID(), randomUUID()];
    const open = await partlyFailedJob(getAppPrisma(), slotSettle(openSlot), daysAgo(2));
    await partlyFailedJob(getAppPrisma(), slotSettle(doneSlot), daysAgo(2));
    await succeededJob(getAppPrisma(), slotSettle(doneSlot), daysAgo(1));
    await partlyFailedSync(await golfLeague(), daysAgo(2));

    expect((await repository().findOpenFailedOfTypes(needingAdmin())).map((job) => job.id)).toEqual([open]);
    expect(await repository().findSubjectsWithOpenFailure(BackgroundJobType.SETTLE_SLOT_CONTESTS, { kind: BackgroundJobSubjectKind.SEASON_SLOT, ids: [openSlot, doneSlot] })).toEqual(new Set([openSlot]));
    expect(await repository().countOpenFailedOfTypesByScope(needingAdmin())).toEqual([{ sportLeagueId: null, sportEventId: null, count: 1 }]);
  });

  it('[leaves-others] retention deletes an old job that finished with failed items by the rules of a failed one: kept while it is open, gone once a newer success did its work or, where the next run replaces it, by age (#4495)', async () => {
    const doneSlot = randomUUID();
    const open = await partlyFailedJob(getAppPrisma(), slotSettle(), daysAgo(90));
    const done = await partlyFailedJob(getAppPrisma(), slotSettle(doneSlot), daysAgo(60));
    const newer = await succeededJob(getAppPrisma(), slotSettle(doneSlot), daysAgo(59));
    const replaced = await partlyFailedSync(await golfLeague(), daysAgo(60));
    const recent = await partlyFailedSync(await golfLeague(), daysAgo(2));

    expect(await asWriteRoute(() => repository().deletePageDoneFailedBefore(needingAdmin(), daysAgo(30), 10, null))).toMatchObject({ deleted: 1 });
    expect(await asWriteRoute(() => repository().deleteBatchFailedOfTypesBefore([BackgroundJobType.SYNC_LEAGUE_EVENTS], daysAgo(30), 10))).toBe(1);

    const kept = (await getPrisma().backgroundJob.findMany({ select: { id: true } })).map((row) => row.id);
    expect(kept.sort()).toEqual([open, newer, recent].sort());
    expect([kept.includes(done), kept.includes(replaced)]).toEqual([false, false]);
  });

  it('BackgroundJobRepository.findSubjectsWithOpenFailure sends the same statements for 2 subjects as for 20', async () => {
    await expectSameStatementCount({
      seed: async (leagues) => {
        const ids = [];
        for (let index = 0; index < leagues; index += 1) {
          const id = await golfLeague();
          await failedJob(getAppPrisma(), rating(id), JobErrorType.BAD_DATA, daysAgo(1));
          ids.push(id);
        }
        return ids;
      },
      call: (ids) => repository().findSubjectsWithOpenFailure(BackgroundJobType.RATE_LEAGUE_PLAYERS, { kind: BackgroundJobSubjectKind.SPORT_LEAGUE, ids }),
      rowsShown: (found) => found.size,
    });
  });

  it('[open] [leaves-others] countOpenFailedOfTypesByScope counts the open failed jobs of the asked types per league and event scope, leaving other types and failures a newer success of their subject did', async () => {
    const [counted, done] = [await golfLeague(), await golfLeague()];
    await failedJob(getAppPrisma(), rating(counted), JobErrorType.BAD_DATA, daysAgo(3));
    await failedJob(getAppPrisma(), rating(counted), JobErrorType.BAD_DATA, daysAgo(2));
    await failedJob(getAppPrisma(), rating(done), JobErrorType.BAD_DATA, daysAgo(2));
    await succeededJob(getAppPrisma(), rating(done), daysAgo(1));
    await failedJob(getAppPrisma(), fieldSync(), JobErrorType.BAD_DATA);

    expect(await repository().countOpenFailedOfTypesByScope(backgroundJobTypesNeedingAdmin(backgroundJobTypeDefinitions.allDefinitions()))).toEqual([{ sportLeagueId: counted, sportEventId: null, count: 2 }]);
    expect(await repository().countOpenFailedOfTypesByScope([])).toEqual([]);
  });

  it('[first-page] [after-cursor] [leaves-others] deletePageDoneFailedBefore deletes, a page at a time, old failures a newer success did and keeps an open one however old, a new done one, and other types', async () => {
    const [open, done, recent] = [await golfLeague(), await golfLeague(), await golfLeague()];
    const openId = await failedJob(getAppPrisma(), rating(open), JobErrorType.BAD_DATA, daysAgo(90));
    const doneId = await failedJob(getAppPrisma(), rating(done), JobErrorType.BAD_DATA, daysAgo(60));
    await succeededJob(getAppPrisma(), rating(done), daysAgo(59));
    const recentId = await failedJob(getAppPrisma(), rating(recent), JobErrorType.BAD_DATA, daysAgo(2));
    await succeededJob(getAppPrisma(), rating(recent), daysAgo(1));
    const otherTypeId = await failedJob(getAppPrisma(), fieldSync(), JobErrorType.BAD_DATA, daysAgo(60));

    const page = await repository().deletePageDoneFailedBefore(backgroundJobTypesNeedingAdmin(backgroundJobTypeDefinitions.allDefinitions()), daysAgo(30), 1, null);
    const rest = await asWriteRoute(() => repository().deletePageDoneFailedBefore(backgroundJobTypesNeedingAdmin(backgroundJobTypeDefinitions.allDefinitions()), daysAgo(30), 1, page.next));

    const kept = (await getPrisma().backgroundJob.findMany({ where: { status: BackgroundJobStatus.FAILED }, select: { id: true } })).map((row) => row.id);
    expect([page.deleted + rest.deleted, kept.sort()]).toEqual([1, [openId, recentId, otherTypeId].sort()]);
    expect(kept).not.toContain(doneId);
  });

  it('[first-page] [leaves-others] deletePageDoneFailedBefore keeps an old failure of a type nothing replaces beside a done one, and answers nothing for no types or no old failures', async () => {
    const league = await golfLeague();
    const resolveMapped = requests().request(BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS, { sportLeagueId: league, provider: { id: randomUUID(), code: ProviderCode.BALLDONTLIE }, externalIds: ['player-1'] }, { dedupeKey: null });
    const nothingReplaces = await failedJob(getAppPrisma(), resolveMapped, JobErrorType.BAD_DATA, daysAgo(60));
    const doneId = await failedJob(getAppPrisma(), rating(league), JobErrorType.BAD_DATA, daysAgo(60));
    await succeededJob(getAppPrisma(), rating(league), daysAgo(59));

    expect(await repository().deletePageDoneFailedBefore([], daysAgo(30), 10, null)).toEqual({ deleted: 0, next: null });
    expect(await repository().deletePageDoneFailedBefore(backgroundJobTypesNeedingAdmin(backgroundJobTypeDefinitions.allDefinitions()), daysAgo(90), 10, null)).toEqual({ deleted: 0, next: null });
    expect(await asWriteRoute(() => repository().deletePageDoneFailedBefore(backgroundJobTypesNeedingAdmin(backgroundJobTypeDefinitions.allDefinitions()), daysAgo(30), 10, null))).toEqual({ deleted: 1, next: null });
    const kept = (await getPrisma().backgroundJob.findMany({ where: { status: BackgroundJobStatus.FAILED }, select: { id: true } })).map((row) => row.id);
    expect([kept.includes(nothingReplaces), kept.includes(doneId)]).toEqual([true, false]);
  });

  it('[leaves-others] deleteBatchFailedOfTypesBefore deletes old failures of the asked types only, keeping newer ones and other types', async () => {
    await failedJob(getAppPrisma(), fieldSync(), JobErrorType.BAD_DATA, daysAgo(60));
    const recent = await failedJob(getAppPrisma(), fieldSync(), JobErrorType.BAD_DATA, daysAgo(2));
    const otherType = await failedJob(getAppPrisma(), rating(await golfLeague()), JobErrorType.BAD_DATA, daysAgo(60));

    expect(await asWriteRoute(() => repository().deleteBatchFailedOfTypesBefore([BackgroundJobType.SYNC_EVENT_FIELD], daysAgo(30), 10))).toBe(1);
    expect((await getPrisma().backgroundJob.findMany({ select: { id: true } })).map((row) => row.id).sort()).toEqual([recent, otherType].sort());
    expect(await repository().deleteBatchFailedOfTypesBefore([BackgroundJobType.SYNC_EVENT_FIELD], daysAgo(30), 10)).toBe(0);
    expect(await repository().deleteBatchFailedOfTypesBefore([], daysAgo(30), 10)).toBe(0);
  });
});
