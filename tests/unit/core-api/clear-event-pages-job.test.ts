import { BackgroundJobType, JobTrigger, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { BackgroundJobContext } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { QueuesJobs } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import type { JobRequests } from '../../../packages/core-api/src/modules/background-jobs/background-job-queue';
import { TEST_CDN_TUNING } from '../../support/system-config';
import { PublicReadPath } from '../../../packages/core-api/src/core/public-cache';
import { clearEventPagesJobHandler } from '../../../packages/core-api/src/modules/event-pages/clear-event-pages-job';
import { RecordingCdnInvalidator } from '../../support/recording-cdn-invalidator';

// #3884 — the CLEAR_EVENT_PAGES job: one awaited clear of every event page at the CDN, and after
// the first round its settled round queued as its own next run (audit E1), so no job worker waits.

const tryOf = (attempt: number): BackgroundJobContext => ({ jobId: 'job-1', attempt, renewLease: async () => true, trigger: JobTrigger.SYSTEM });
const NOW = new Date('2026-12-25T12:00:00.000Z');
const requests: JobRequests = { request: (type, payload, options) => ({ type, payload, ...options }) as BackgroundJobRequest };

describe('The CLEAR_EVENT_PAGES job', () => {
  it('clears every event page at the CDN on its first round and answers its settled round, queued once every API task\'s own copy has run out, with no dedupe key (audit E1)', async () => {
    const cdn = new RecordingCdnInvalidator();
    const handler = clearEventPagesJobHandler(cdn, requests, () => NOW, TEST_CDN_TUNING.settleMs);

    const answer = await (await handler.fetch({ round: 'FIRST' }, tryOf(1)))();

    expect(cdn.calls).toEqual([[PublicReadPath.EVENT_PAGES]]);
    expect(answer).toBeInstanceOf(QueuesJobs);
    const queued = answer as QueuesJobs;
    expect(queued.jobs).toEqual([{
      type: BackgroundJobType.CLEAR_EVENT_PAGES,
      payload: { round: 'SETTLED' },
      runAt: new Date(NOW.getTime() + 95_000),
      dedupeKey: null,
    }]);
    expect(queued.end(1)).toEqual({ changedCount: 1 });
  });

  it('clears every event page again on its settled round and queues nothing more, so a run twice clears them twice and writes nothing else', async () => {
    const cdn = new RecordingCdnInvalidator();
    const handler = clearEventPagesJobHandler(cdn, requests, () => NOW, TEST_CDN_TUNING.settleMs);

    const first = await handler.fetch({ round: 'SETTLED' }, tryOf(1));
    const second = await handler.fetch({ round: 'SETTLED' }, tryOf(2));

    expect(cdn.calls).toEqual([[PublicReadPath.EVENT_PAGES], [PublicReadPath.EVENT_PAGES]]);
    await expect(first()).resolves.toEqual({ changedCount: 1 });
    await expect(second()).resolves.toEqual({ changedCount: 1 });
    expect(cdn.calls).toHaveLength(2);
  });

  it('fails when the CDN refuses the clear, before any write, so the runner tries the job again and queues no settled round for the refused one', async () => {
    const handler = clearEventPagesJobHandler({ invalidateNow: () => Promise.reject(new Error('CloudFront unavailable')) }, requests, () => NOW, TEST_CDN_TUNING.settleMs);

    await expect(handler.fetch({ round: 'FIRST' }, tryOf(1))).rejects.toThrow('CloudFront unavailable');
  });
});
