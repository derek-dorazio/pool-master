import { expect } from '@jest/globals';
import type { BackgroundJobRepository } from '@poolmaster/shared/db';
import { JobItemStatus, JobRetryRuns, JobStartedAs, activityAttention, backgroundJobTypesNeedingAdmin, BackgroundJobKind, BackgroundJobStatus, BackgroundJobType, JobTrigger, type BackgroundJob, type JobItem } from '@poolmaster/shared/domain';
import { ActivityService } from '../../../packages/core-api/src/modules/activity/activity-service';
import { buildSportEvent } from '../../factories';
import { sportEventRowOf } from '../../support/sport-event-reads';
import { SCHEDULED_SCORES_RUN } from '../../support/sync-run-fixtures';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_TUNING } from '../../support/system-config';

// What Activity asks the job table for (#1819): the window a read gets when it names none, the
// job types a kind means, and each job's sync runs. The read itself is tested against Postgres
// in background-jobs.integration.ts.

const NOW = new Date('2026-11-18T12:00:00.000Z');
const HOUR = 60 * 60_000;

function job(id: string, scope: Pick<BackgroundJob, 'sportLeagueId' | 'sportEventId'> = {}): BackgroundJob {
  return { id, type: BackgroundJobType.SYNC_LEAGUE_EVENTS, payload: {}, status: BackgroundJobStatus.SUCCEEDED, runAt: NOW, attempts: 1, itemErrorCount: 0, trigger: JobTrigger.SCHEDULE, startedAs: JobStartedAs.SCHEDULE_RUN, createdAt: NOW, ...scope };
}

/** How the items of a slot's settle stand: 198 contests settled, two not. */
const ITEM_COUNTS = { QUEUED: 0, RUNNING: 0, SUCCEEDED: 198, FAILED: 2 };

/** A slot's settle that ended with two contests not settled. */
const partlyFailed = (): BackgroundJob => ({ ...job('job-1'), type: BackgroundJobType.SETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, itemCount: 200, itemErrorCount: 2 });

const item = (id: string, status: JobItemStatus): JobItem => ({ id, jobId: 'job-1', subject: { code: id }, name: id, status, runAt: NOW, attempts: 1, createdAt: NOW });

function build(jobs: BackgroundJob[] = []) {
  const findActivity = jest.fn().mockResolvedValue(jobs);
  const findAttentionActivity = jest.fn().mockResolvedValue(jobs);
  const findOpenFailedOfTypes = jest.fn().mockResolvedValue(jobs);
  const findItemWaits = jest.fn<ReturnType<BackgroundJobRepository['findItemWaits']>, Parameters<BackgroundJobRepository['findItemWaits']>>().mockResolvedValue(new Map());
  const closeFailed = jest.fn<ReturnType<BackgroundJobRepository['closeFailed']>, Parameters<BackgroundJobRepository['closeFailed']>>();
  const countOpenFailedOfTypesByScope = jest.fn<ReturnType<BackgroundJobRepository['countOpenFailedOfTypesByScope']>, Parameters<BackgroundJobRepository['countOpenFailedOfTypesByScope']>>();
  const findJob = jest.fn((jobId: string) => Promise.resolve(jobs.find((each) => each.id === jobId) ?? null));
  const countItemsByStatus = jest.fn().mockResolvedValue(ITEM_COUNTS);
  const findItems = jest.fn<Promise<JobItem[]>, Parameters<BackgroundJobRepository['findItems']>>();
  const findByBackgroundJobIds = jest.fn().mockResolvedValue([
    { id: 'run-2', providerId: 'p', sport: 'GOLF', eventId: null, ...SCHEDULED_SCORES_RUN, backgroundJobId: 'job-1', status: 'COMPLETED', startedAt: null, completedAt: null, createdAt: NOW, payload: {} },
    { id: 'run-3', providerId: 'p', sport: 'GOLF', eventId: null, ...SCHEDULED_SCORES_RUN, backgroundJobId: 'job-1', status: 'FAILED', startedAt: null, completedAt: null, createdAt: NOW, payload: {} },
  ]);
  const findEvents = jest.fn((ids: readonly string[]) => Promise.resolve(
    [{ id: 'event-1', name: 'The Sentry', weekName: null, sportLeagueId: 'league-2' }].filter((event) => ids.includes(event.id)),
  ));
  const findEventRows = jest.fn((ids: readonly string[]) => Promise.resolve(
    [sportEventRowOf(buildSportEvent({ id: 'event-1', sportLeagueId: 'league-2' }))].filter((event) => ids.includes(event.id)),
  ));
  const findLeagues = jest.fn((ids: readonly string[]) => Promise.resolve(
    new Map([['league-1', 'NBA'] as const, ['league-2', 'PGA Tour'] as const].filter(([id]) => ids.includes(id))),
  ));
  const findIdsOfSportLeague = jest.fn((sportLeagueId: string) => Promise.resolve(sportLeagueId === 'league-1' ? ['event-a', 'event-b'] : []));
  const service = new ActivityService({
    jobs: { findActivity, findAttentionActivity, findItemWaits, findOpenFailedOfTypes, countOpenFailedOfTypesByScope, closeFailed, findJob, countItemsByStatus, findItems },
    backgroundJobTypeDefinitions,
    syncRuns: { findByBackgroundJobIds },
    sportEvents: { findNames: findEvents, findRowsByIds: findEventRows, findIdsOfSportLeague },
    sportLeagues: { findNames: findLeagues },
    now: () => NOW,
    finishedJobsKeptDays: TEST_TUNING.kept.operatorRowsDays,
  });
  return { service, findItemWaits, findActivity, findAttentionActivity, findOpenFailedOfTypes, countOpenFailedOfTypesByScope, closeFailed, countItemsByStatus, findItems, findByBackgroundJobIds, findEvents, findEventRows, findLeagues, findIdsOfSportLeague };
}

describe('ActivityService', () => {
  it('reads what a root admin acts on through the attention read, with the one rule (failed, syncs, started by a person) and the same window', async () => {
    const { service, findActivity, findAttentionActivity } = build([job('job-1')]);

    const attention = activityAttention(backgroundJobTypeDefinitions.allDefinitions());

    const listed = await service.listAttention({ sportLeagueId: 'league-1' });

    expect(findActivity).not.toHaveBeenCalled();
    expect(findAttentionActivity).toHaveBeenCalledWith(
      { sportLeague: { id: 'league-1', sportEventIds: ['event-a', 'event-b'] }, sportEventId: undefined, createdFrom: new Date(NOW.getTime() - 30 * 24 * HOUR), createdTo: NOW },
      attention,
    );
    expect(attention.statuses).toEqual([BackgroundJobStatus.FAILED, BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS]);
    expect(attention.types).toEqual(backgroundJobTypeDefinitions.allDefinitions().filter((definition) => definition.kind === BackgroundJobKind.SYNC).map((definition) => definition.code));
    expect(attention.triggers).toEqual([JobTrigger.ADMIN, JobTrigger.COMMISSIONER]);
    expect(listed.map((row) => row.job.id)).toEqual(['job-1']);
  });

  it('refuses an attention read whose from is after its to with ACTIVITY_WINDOW_INVALID, reading nothing', async () => {
    const { service, findAttentionActivity } = build();

    await expect(service.listAttention({ from: NOW, to: new Date(NOW.getTime() - HOUR) })).rejects.toMatchObject({ code: 'ACTIVITY_WINDOW_INVALID' });
    expect(findAttentionActivity).not.toHaveBeenCalled();
  });

  it('reads the last 24 hours when no league or event narrows the read', async () => {
    const { service, findActivity } = build();

    await service.list({});

    expect(findActivity).toHaveBeenCalledWith(expect.objectContaining({ createdFrom: new Date(NOW.getTime() - 24 * HOUR), createdTo: NOW }));
  });

  it('reads every job kept, 30 days, when a league or an event narrows the read', async () => {
    const { service, findActivity } = build();

    await service.list({ sportLeagueId: 'league-1' });
    await service.list({ sportEventId: 'event-1' });

    for (const [filter] of findActivity.mock.calls) {
      expect(filter).toMatchObject({ createdFrom: new Date(NOW.getTime() - 30 * 24 * HOUR), createdTo: NOW });
    }
  });

  it('reads a league\'s jobs by the league and the ids of its events, asked of the events\' owner, and asks for none when no league narrows the read', async () => {
    const { service, findActivity, findIdsOfSportLeague } = build();

    await service.list({ sportEventId: 'event-1' });
    expect(findIdsOfSportLeague).not.toHaveBeenCalled();
    await service.list({ sportLeagueId: 'league-1' });

    expect(findIdsOfSportLeague.mock.calls).toEqual([['league-1']]);
    expect(findActivity.mock.calls).toEqual([
      [expect.objectContaining({ sportLeague: undefined, sportEventId: 'event-1' })],
      [expect.objectContaining({ sportLeague: { id: 'league-1', sportEventIds: ['event-a', 'event-b'] }, sportEventId: undefined })],
    ]);
  });

  it('keeps a window the caller gives', async () => {
    const { service, findActivity } = build();
    const from = new Date('2026-11-01T00:00:00.000Z');
    const to = new Date('2026-11-02T00:00:00.000Z');

    await service.list({ from, to });

    expect(findActivity).toHaveBeenCalledWith({
      sportLeague: undefined,
      sportEventId: undefined,
      createdFrom: from,
      createdTo: to,
    });
  });

  it('refuses a window whose from is after its to with ACTIVITY_WINDOW_INVALID, reading nothing', async () => {
    const { service, findActivity } = build();

    await expect(service.list({ from: NOW, to: new Date(NOW.getTime() - HOUR) })).rejects.toMatchObject({ code: 'ACTIVITY_WINDOW_INVALID' });
    expect(findActivity).not.toHaveBeenCalled();
  });

  it('names each job\'s sync runs, read in one call for every job, and none for a job that ran none', async () => {
    const { service, findByBackgroundJobIds } = build([job('job-1'), job('job-2')]);

    const listed = await service.list({});

    expect(findByBackgroundJobIds).toHaveBeenCalledTimes(1);
    expect(findByBackgroundJobIds).toHaveBeenCalledWith(['job-1', 'job-2']);
    expect(listed.map(({ job: listedJob, syncRunIds }) => [listedJob.id, syncRunIds])).toEqual([['job-1', ['run-2', 'run-3']], ['job-2', []]]);
  });

  it('says until when a running job only waits on its items, asking in one read for the running jobs alone, and null for every other job', async () => {
    const until = new Date(NOW.getTime() + HOUR);
    const { service, findItemWaits } = build([{ ...job('job-1'), status: BackgroundJobStatus.RUNNING }, { ...job('job-2'), status: BackgroundJobStatus.RUNNING }, job('job-3')]);
    findItemWaits.mockResolvedValue(new Map([['job-1', until]]));

    const listed = await service.list({});

    expect(findItemWaits.mock.calls).toEqual([[['job-1', 'job-2'], NOW]]);
    expect(listed.map(({ job: listedJob, waitingUntil }) => [listedJob.id, waitingUntil])).toEqual([['job-1', until], ['job-2', null], ['job-3', null]]);
  });

  it('names each job\'s league and event in one read of each, a job on an event taking its event\'s league, and reads neither when no job names one', async () => {
    const { service, findEvents, findLeagues } = build([job('job-1', { sportLeagueId: 'league-1' }), job('job-2', { sportEventId: 'event-1' }), job('job-3')]);

    const listed = await service.list({});

    expect(findEvents).toHaveBeenCalledTimes(1);
    expect(findEvents).toHaveBeenCalledWith(['event-1']);
    expect(findLeagues).toHaveBeenCalledTimes(1);
    expect(findLeagues).toHaveBeenCalledWith(['league-1', 'league-2']);
    expect(listed.map(({ sportLeague, sportEvent }) => [sportLeague, sportEvent])).toEqual([
      [{ id: 'league-1', name: 'NBA' }, null],
      [{ id: 'league-2', name: 'PGA Tour' }, { id: 'event-1', name: 'The Sentry', weekName: null }],
      [null, null],
    ]);

    const none = build([job('job-3')]);
    await none.service.list({});
    expect(none.findEvents).not.toHaveBeenCalled();
    expect(none.findLeagues).not.toHaveBeenCalled();
  });

  it('lets a root admin retry a FAILED job and one that ended with failed items it holds, and no other, deciding it once for every row (#2432, #4495)', async () => {
    const { service } = build();
    const statuses = [BackgroundJobStatus.QUEUED, BackgroundJobStatus.RUNNING, BackgroundJobStatus.SUCCEEDED, BackgroundJobStatus.FAILED];

    const rows = await service.present([
      ...statuses.map((status) => ({ ...job(`job-${status}`), status })),
      partlyFailed(),
      // A job in parts keeps no item rows, so there is nothing to run again on it.
      { ...job('job-parts'), status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, itemErrorCount: 1 },
    ]);

    expect(rows.map((row) => [row.job.status, row.canRetry])).toEqual([
      [BackgroundJobStatus.QUEUED, false], [BackgroundJobStatus.RUNNING, false], [BackgroundJobStatus.SUCCEEDED, false], [BackgroundJobStatus.FAILED, true],
      [BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, true], [BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, false],
    ]);
  });

  it('answers a job retried whole as its Activity row, queued again, without counting items (#2432)', async () => {
    const requeued = { ...job('job-1', { sportLeagueId: 'league-1' }), status: BackgroundJobStatus.QUEUED, attempts: 0 };
    const { service, countItemsByStatus } = build([]);

    const retried = await service.retried('job-1', { outcome: 'REQUEUED', job: requeued });

    expect(retried).toMatchObject({ row: { job: requeued, sportLeague: { id: 'league-1', name: 'NBA' }, canRetry: false }, consequence: { runs: JobRetryRuns.WHOLE_JOB } });
    expect(countItemsByStatus).not.toHaveBeenCalled();
  });

  it('answers a retry of failed items, or of one, with how many run again and how many done ones do not (#4495)', async () => {
    const running = { ...partlyFailed(), status: BackgroundJobStatus.RUNNING };
    const { service } = build([]);

    expect(await service.retried('job-1', { outcome: 'REQUEUED', job: running, itemsToRun: 2 })).toMatchObject({ row: { job: running, canRetry: false }, consequence: { runs: JobRetryRuns.FAILED_ITEMS, itemsToRun: 2, itemsDone: 198 } });
    expect(await service.retriedItem('item-1', { outcome: 'REQUEUED', job: running, itemsToRun: 1 })).toMatchObject({ consequence: { runs: JobRetryRuns.FAILED_ITEMS, itemsToRun: 1, itemsDone: 198 } });
  });

  it('refuses to retry an item that is not a failed one of a finished job with 409 ACTIVITY_JOB_ITEM_NOT_FAILED, and one the job does not have with 404 ACTIVITY_JOB_ITEM_NOT_FOUND (#4495)', async () => {
    await expect(build([]).service.retriedItem('item-1', { outcome: 'NOT_FAILED' })).rejects.toMatchObject({ code: 'ACTIVITY_JOB_ITEM_NOT_FAILED' });
    await expect(build([]).service.retriedItem('item-1', { outcome: 'NOT_FOUND' })).rejects.toMatchObject({ code: 'ACTIVITY_JOB_ITEM_NOT_FOUND' });
  });

  it('opens a job with items on how they stand and what a retry would run, and one without items on neither count, offering a retry only where canRetry does (#4495)', async () => {
    const { service, countItemsByStatus } = build([partlyFailed(), { ...job('job-failed'), status: BackgroundJobStatus.FAILED }, job('job-done')]);

    expect(await service.get('job-1')).toMatchObject({ row: { canRetry: true }, items: ITEM_COUNTS, retryConsequence: { runs: JobRetryRuns.FAILED_ITEMS, itemsToRun: 2, itemsDone: 198 } });
    expect(await service.get('job-failed')).toMatchObject({ row: { canRetry: true }, items: null, retryConsequence: { runs: JobRetryRuns.WHOLE_JOB } });
    expect(await service.get('job-done')).toMatchObject({ row: { canRetry: false }, items: null, retryConsequence: null });
    expect(countItemsByStatus.mock.calls).toEqual([['job-1']]);
    await expect(service.get('job-gone')).rejects.toMatchObject({ code: 'ACTIVITY_JOB_NOT_FOUND' });
  });

  it('lists a job\'s items not done, or its done ones, each asked for by status, and offers a retry only of a failed item whose job has ended (#4495)', async () => {
    const ended = build([partlyFailed()]);
    ended.findItems.mockResolvedValueOnce([item('failed', JobItemStatus.FAILED)]).mockResolvedValueOnce([item('done', JobItemStatus.SUCCEEDED)]);
    const running = build([{ ...partlyFailed(), status: BackgroundJobStatus.RUNNING }]);
    running.findItems.mockResolvedValueOnce([item('failed', JobItemStatus.FAILED), item('waiting', JobItemStatus.QUEUED)]);
    const canRetry = (rows: { item: JobItem; canRetry: boolean }[]) => rows.map((row) => [row.item.id, row.canRetry]);

    expect(canRetry(await ended.service.listItemsNotDone('job-1'))).toEqual([['failed', true]]);
    expect(canRetry(await ended.service.listItemsDone('job-1'))).toEqual([['done', false]]);
    expect(canRetry(await running.service.listItemsNotDone('job-1'))).toEqual([['failed', false], ['waiting', false]]);
    expect(ended.findItems.mock.calls.map(([, statuses]) => [...statuses].sort())).toEqual([[JobItemStatus.FAILED, JobItemStatus.QUEUED, JobItemStatus.RUNNING], [JobItemStatus.SUCCEEDED]]);
    await expect(ended.service.listItemsDone('job-gone')).rejects.toMatchObject({ code: 'ACTIVITY_JOB_NOT_FOUND' });
  });

  it('refuses to retry a job that is not FAILED with 409 ACTIVITY_JOB_NOT_FAILED, and one that does not exist with 404 ACTIVITY_JOB_NOT_FOUND (#2432)', async () => {
    await expect(build([]).service.retried('job-1', { outcome: 'NOT_FAILED' })).rejects.toMatchObject({ code: 'ACTIVITY_JOB_NOT_FAILED' });
    await expect(build([]).service.retried('job-1', { outcome: 'NOT_FOUND' })).rejects.toMatchObject({ code: 'ACTIVITY_JOB_NOT_FOUND' });
  });

  it('lets a root admin close a FAILED job, or one that ended with failed items, and no other, deciding it once for every row (#3309)', async () => {
    const { service } = build();
    const statuses = [BackgroundJobStatus.QUEUED, BackgroundJobStatus.RUNNING, BackgroundJobStatus.SUCCEEDED, BackgroundJobStatus.FAILED, BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, BackgroundJobStatus.CLOSED];

    const rows = await service.present(statuses.map((status) => ({ ...job(`job-${status}`), status })));

    expect(rows.map((row) => [row.job.status, row.canClose])).toEqual([
      [BackgroundJobStatus.QUEUED, false], [BackgroundJobStatus.RUNNING, false], [BackgroundJobStatus.SUCCEEDED, false], [BackgroundJobStatus.FAILED, true], [BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, true], [BackgroundJobStatus.CLOSED, false],
    ]);
  });

  it('lists the open failures of the job types whose failure needs a root admin, each as its Activity row (#3309)', async () => {
    const failed = { ...job('job-1', { sportLeagueId: 'league-1' }), status: BackgroundJobStatus.FAILED };
    const { service, findOpenFailedOfTypes } = build([failed]);

    const listed = await service.listOpenFailures();

    expect(findOpenFailedOfTypes).toHaveBeenCalledWith(backgroundJobTypesNeedingAdmin(backgroundJobTypeDefinitions.allDefinitions()));
    expect(listed).toMatchObject([{ job: failed, sportLeague: { id: 'league-1', name: 'NBA' }, canRetry: true, canClose: true }]);
  });

  it('counts the open failures needing a root admin per sport league, a job on an event in its event\'s league and one about neither apart, without reading the jobs whole (#3309)', async () => {
    const { service, countOpenFailedOfTypesByScope, findEventRows, findByBackgroundJobIds } = build();
    countOpenFailedOfTypesByScope.mockResolvedValue([
      { sportLeagueId: 'league-1', sportEventId: null, count: 2 },
      { sportLeagueId: null, sportEventId: 'event-1', count: 1 },
      { sportLeagueId: 'league-2', sportEventId: null, count: 1 },
      { sportLeagueId: null, sportEventId: null, count: 3 },
    ]);

    const counts = await service.countOpenFailuresByLeague();

    expect(countOpenFailedOfTypesByScope).toHaveBeenCalledWith(backgroundJobTypesNeedingAdmin(backgroundJobTypeDefinitions.allDefinitions()));
    expect(findEventRows).toHaveBeenCalledWith(['event-1']);
    expect(findByBackgroundJobIds).not.toHaveBeenCalled();
    expect(counts).toEqual([{ sportLeagueId: 'league-1', count: 2 }, { sportLeagueId: 'league-2', count: 2 }, { sportLeagueId: null, count: 3 }]);
  });

  it('closes a FAILED job as the root admin who asked, now, answering it as its Activity row, and refuses one not FAILED with 409 and a missing one with 404 (#3309)', async () => {
    const closedJob = { ...job('job-1'), status: BackgroundJobStatus.CLOSED, closedAt: NOW };
    const { service, closeFailed } = build([]);
    closeFailed.mockResolvedValueOnce({ outcome: 'CLOSED', job: closedJob }).mockResolvedValueOnce({ outcome: 'NOT_FAILED' }).mockResolvedValueOnce({ outcome: 'NOT_FOUND' });

    expect(await service.close('job-1', 'admin-1')).toMatchObject({ job: closedJob, canRetry: false, canClose: false });
    expect(closeFailed).toHaveBeenCalledWith('job-1', { closedByUserId: 'admin-1', now: NOW });
    await expect(service.close('job-1', 'admin-1')).rejects.toMatchObject({ code: 'ACTIVITY_JOB_NOT_FAILED' });
    await expect(service.close('job-1', 'admin-1')).rejects.toMatchObject({ code: 'ACTIVITY_JOB_NOT_FOUND' });
  });

  it('answers a job whose league or event is gone with no name rather than failing', async () => {
    const { service } = build([job('job-1', { sportLeagueId: 'league-gone', sportEventId: 'event-gone' })]);

    const [listed] = await service.present([job('job-1', { sportLeagueId: 'league-gone', sportEventId: 'event-gone' })]);

    expect(listed).toMatchObject({ sportLeague: null, sportEvent: null });
  });
});
