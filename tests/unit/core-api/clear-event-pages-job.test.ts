import { JobTrigger } from '@poolmaster/shared/domain';
import type { BackgroundJobContext } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { PublicReadPath } from '../../../packages/core-api/src/core/public-cache';
import { clearEventPagesJobHandler } from '../../../packages/core-api/src/modules/event-pages/clear-event-pages-job';
import { RecordingCdnInvalidator } from '../../support/recording-cdn-invalidator';

// #3884 — the CLEAR_EVENT_PAGES job: one awaited clear of every event page at the CDN, with nothing
// written after it.

const tryOf = (attempt: number): BackgroundJobContext => ({ jobId: 'job-1', attempt, renewLease: async () => true, trigger: JobTrigger.SYSTEM });

describe('The CLEAR_EVENT_PAGES job', () => {
  it('clears every event page at the CDN once each time it runs, so a run twice clears them twice and writes nothing else', async () => {
    const cdn = new RecordingCdnInvalidator();
    const handler = clearEventPagesJobHandler(cdn);

    const first = await handler.fetch({}, tryOf(1));
    const second = await handler.fetch({}, tryOf(2));

    expect(cdn.calls).toEqual([[PublicReadPath.EVENT_PAGES], [PublicReadPath.EVENT_PAGES]]);
    await expect(first()).resolves.toEqual({ changedCount: 1 });
    await expect(second()).resolves.toEqual({ changedCount: 1 });
    expect(cdn.calls).toHaveLength(2);
  });

  it('fails when the CDN refuses the clear, before any write, so the runner tries the job again', async () => {
    const handler = clearEventPagesJobHandler({ invalidateNow: () => Promise.reject(new Error('CloudFront unavailable')) });

    await expect(handler.fetch({}, tryOf(1))).rejects.toThrow('CloudFront unavailable');
  });
});
