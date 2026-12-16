import { expect } from '@jest/globals';
import { ACTIVITY_ATTENTION, BackgroundJobKind, BackgroundJobStatus, BackgroundJobType, JobTrigger, BACKGROUND_JOB_KINDS, type BackgroundJob, type SportLeague } from '@poolmaster/shared/domain';
import type { BackgroundJobRequeue } from '@poolmaster/shared/db';
import { ActivityService } from '../../../packages/core-api/src/modules/activity/activity-service';
import { SCHEDULED_SCORES_RUN } from '../../support/sync-run-fixtures';

// What Activity asks the job table for (#1819): the window a read gets when it names none, the
// job types a kind means, and each job's sync runs. The read itself is tested against Postgres
// in background-jobs.integration.ts.

const NOW = new Date('2026-11-18T12:00:00.000Z');
const HOUR = 60 * 60_000;

function job(id: string, scope: Pick<BackgroundJob, 'sportLeagueId' | 'sportEventId'> = {}): BackgroundJob {
  return { id, type: BackgroundJobType.SYNC_LEAGUE_EVENTS, payload: {}, status: BackgroundJobStatus.SUCCEEDED, runAt: NOW, attempts: 1, trigger: JobTrigger.SCHEDULE, createdAt: NOW, ...scope };
}

function build(jobs: BackgroundJob[] = [], requeue: BackgroundJobRequeue = { outcome: 'NOT_FOUND' }) {
  const findActivity = jest.fn().mockResolvedValue(jobs);
  const findAttentionActivity = jest.fn().mockResolvedValue(jobs);
  const requeueFailed = jest.fn().mockResolvedValue(requeue);
  const findByBackgroundJobIds = jest.fn().mockResolvedValue([
    { id: 'run-2', providerId: 'p', sport: 'GOLF', eventId: null, ...SCHEDULED_SCORES_RUN, backgroundJobId: 'job-1', status: 'COMPLETED', startedAt: null, completedAt: null, createdAt: NOW, payload: {} },
    { id: 'run-3', providerId: 'p', sport: 'GOLF', eventId: null, ...SCHEDULED_SCORES_RUN, backgroundJobId: 'job-1', status: 'FAILED', startedAt: null, completedAt: null, createdAt: NOW, payload: {} },
  ]);
  const findEvents = jest.fn((ids: readonly string[]) => Promise.resolve(
    [{ id: 'event-1', name: 'The Sentry', weekName: null, sportLeagueId: 'league-2', providerId: 'p' }].filter((event) => ids.includes(event.id)),
  ));
  const findLeagues = jest.fn((ids: readonly string[]) => Promise.resolve(
    [{ id: 'league-1', name: 'NBA' }, { id: 'league-2', name: 'PGA Tour' }].filter((league) => ids.includes(league.id)) as SportLeague[],
  ));
  const service = new ActivityService({
    jobs: { findActivity, findAttentionActivity },
    retries: { requeueFailed },
    syncRuns: { findByBackgroundJobIds },
    sportEvents: { findLinks: findEvents },
    sportLeagues: { findByIds: findLeagues },
    now: () => NOW,
  });
  return { service, findActivity, findAttentionActivity, findByBackgroundJobIds, findEvents, findLeagues, requeueFailed };
}

describe('ActivityService', () => {
  it('reads what a root admin acts on through the attention read, with the one rule (failed, syncs, started by a person) and the same window', async () => {
    const { service, findActivity, findAttentionActivity } = build([job('job-1')]);

    const listed = await service.listAttention({ sportLeagueId: 'league-1' });

    expect(findActivity).not.toHaveBeenCalled();
    expect(findAttentionActivity).toHaveBeenCalledWith(
      { sportLeagueId: 'league-1', sportEventId: undefined, createdFrom: new Date(NOW.getTime() - 30 * 24 * HOUR), createdTo: NOW },
      ACTIVITY_ATTENTION,
    );
    expect(ACTIVITY_ATTENTION.statuses).toEqual([BackgroundJobStatus.FAILED]);
    expect(ACTIVITY_ATTENTION.types).toEqual((Object.keys(BACKGROUND_JOB_KINDS) as BackgroundJobType[]).filter((type) => BACKGROUND_JOB_KINDS[type] === BackgroundJobKind.SYNC));
    expect(ACTIVITY_ATTENTION.triggers).toEqual([JobTrigger.ADMIN, JobTrigger.COMMISSIONER]);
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

  it('keeps a window the caller gives', async () => {
    const { service, findActivity } = build();
    const from = new Date('2026-11-01T00:00:00.000Z');
    const to = new Date('2026-11-02T00:00:00.000Z');

    await service.list({ from, to });

    expect(findActivity).toHaveBeenCalledWith({
      sportLeagueId: undefined,
      sportEventId: undefined,
      createdFrom: from,
      createdTo: to,
    });
  });

  it('refuses a window whose from is after its to with ACTIVITY_WINDOW_INVALID, reading nothing', async () => {
    const { service, findActivity } = build();

    await expect(service.list({ from: NOW, to: new Date(NOW.getTime() - HOUR) })).rejects.toMatchObject({ statusCode: 400, code: 'ACTIVITY_WINDOW_INVALID' });
    expect(findActivity).not.toHaveBeenCalled();
  });

  it('names each job\'s sync runs, read in one call for every job, and none for a job that ran none', async () => {
    const { service, findByBackgroundJobIds } = build([job('job-1'), job('job-2')]);

    const listed = await service.list({});

    expect(findByBackgroundJobIds).toHaveBeenCalledTimes(1);
    expect(findByBackgroundJobIds).toHaveBeenCalledWith(['job-1', 'job-2']);
    expect(listed.map(({ job: listedJob, syncRunIds }) => [listedJob.id, syncRunIds])).toEqual([['job-1', ['run-2', 'run-3']], ['job-2', []]]);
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

  it('lets a root admin retry a FAILED job and no other, deciding it once for every row (#2432)', async () => {
    const { service } = build();
    const statuses = [BackgroundJobStatus.QUEUED, BackgroundJobStatus.RUNNING, BackgroundJobStatus.SUCCEEDED, BackgroundJobStatus.FAILED];

    const rows = await service.present(statuses.map((status) => ({ ...job(`job-${status}`), status })));

    expect(rows.map((row) => [row.job.status, row.canRetry])).toEqual([
      [BackgroundJobStatus.QUEUED, false], [BackgroundJobStatus.RUNNING, false], [BackgroundJobStatus.SUCCEEDED, false], [BackgroundJobStatus.FAILED, true],
    ]);
  });

  it('answers a retried job as its Activity row, queued again (#2432)', async () => {
    const requeued = { ...job('job-1', { sportLeagueId: 'league-1' }), status: BackgroundJobStatus.QUEUED, attempts: 0 };
    const { service, requeueFailed } = build([], { outcome: 'REQUEUED', job: requeued });

    const retried = await service.retry('job-1');

    expect(requeueFailed).toHaveBeenCalledWith('job-1');
    expect(retried).toMatchObject({ job: requeued, sportLeague: { id: 'league-1', name: 'NBA' }, canRetry: false });
  });

  it('refuses to retry a job that is not FAILED with 409 ACTIVITY_JOB_NOT_FAILED, and one that does not exist with 404 ACTIVITY_JOB_NOT_FOUND (#2432)', async () => {
    await expect(build([], { outcome: 'NOT_FAILED' }).service.retry('job-1')).rejects.toMatchObject({ statusCode: 409, code: 'ACTIVITY_JOB_NOT_FAILED' });
    await expect(build([], { outcome: 'NOT_FOUND' }).service.retry('job-1')).rejects.toMatchObject({ statusCode: 404, code: 'ACTIVITY_JOB_NOT_FOUND' });
  });

  it('answers a job whose league or event is gone with no name rather than failing', async () => {
    const { service } = build([job('job-1', { sportLeagueId: 'league-gone', sportEventId: 'event-gone' })]);

    const [listed] = await service.present([job('job-1', { sportLeagueId: 'league-gone', sportEventId: 'event-gone' })]);

    expect(listed).toMatchObject({ sportLeague: null, sportEvent: null });
  });
});
