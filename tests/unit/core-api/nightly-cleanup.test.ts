import { NO_EMAIL_SUBJECT } from '@poolmaster/shared/domain';
import {
  NightlyCleanupScheduler,
  deleteInBatches,
  deleteInPages,
  type NightlyCleanupStep,
  type NightlyCleanupStepName,
} from '../../../packages/core-api/src/core/nightly-cleanup';
import { EmailMessageRetention } from '../../../packages/core-api/src/modules/email';
import {
  SyncRunDetailsRetention,
  SyncRunRetention,
} from '../../../packages/core-api/src/modules/ingestion/persistence/sync-run-retention';
import { ProviderDocumentRetention } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-document-retention';
import { emailTemplateOf } from '../../support/email-template-definitions';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { heldElsewhere, heldHere } from '../../support/job-locks';
import { inMemoryEmailMessages } from '../../support/in-memory-email-messages';
import { TEST_TUNING, testSystemConfig } from '../../support/system-config';

const RUN_HOUR = new Date('2026-10-29T08:05:00.000Z');
const HOUR_MS = 60 * 60_000;

/** A step that records each run's `now` and deletes `count` rows. */
function recordingStep(name: NightlyCleanupStepName, count: number): NightlyCleanupStep & { runs: Date[] } {
  const runs: Date[] = [];
  return {
    name,
    runs,
    purge: (now) => {
      runs.push(now);
      return Promise.resolve(count);
    },
  };
}

function schedulerAt(times: Date[], steps: NightlyCleanupStep[], options: { lockHeld?: boolean } = {}) {
  const logger = fakeLogger();
  let tick = 0;
  const jobLock = options.lockHeld === false ? heldElsewhere() : heldHere();
  const scheduler = new NightlyCleanupScheduler({ tickMs: TEST_TUNING.checkEvery.housekeepingMs,
    steps,
    jobLock,
    logger,
    now: () => times[Math.min(tick++, times.length - 1)],
  });
  return { scheduler, logger, jobLock };
}

describe('nightly cleanup scheduler', () => {
  it('runs every step once in the 08:00 UTC hour and logs one summary line with each step\'s count', async () => {
    const tokens = recordingStep('refreshTokens', 12);
    const emails = recordingStep('emailMessages', 3);
    const { scheduler, logger } = schedulerAt([RUN_HOUR], [tokens, emails]);

    await scheduler.tick();

    expect(tokens.runs).toEqual([RUN_HOUR]);
    expect(emails.runs).toEqual([RUN_HOUR]);
    expect(logger.info).toHaveBeenCalledWith(
      { action: 'nightlyCleanup.completed', data: { deleted: { refreshTokens: 12, emailMessages: 3 }, failed: [] } },
      'Nightly cleanup completed',
    );
  });

  it('starts one timer however often it is started, stops it, and stopping again is harmless', () => {
    jest.useFakeTimers();
    try {
      const logger = fakeLogger();
      const scheduler = new NightlyCleanupScheduler({ tickMs: TEST_TUNING.checkEvery.housekeepingMs, steps: [], jobLock: heldHere(), logger, now: () => new Date() });

      scheduler.start();
      scheduler.start();
      expect(jest.getTimerCount()).toBe(1);
      expect(logger.info).toHaveBeenCalledTimes(1);

      scheduler.stop();
      scheduler.stop();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not run outside the run hour', async () => {
    const step = recordingStep('refreshTokens', 1);
    const { scheduler } = schedulerAt([new Date(RUN_HOUR.getTime() - HOUR_MS), new Date(RUN_HOUR.getTime() + HOUR_MS)], [step]);

    await scheduler.tick();
    await scheduler.tick();

    expect(step.runs).toEqual([]);
  });

  it('runs once a night: later ticks in the run hour skip it, and the next night runs again', async () => {
    const step = recordingStep('refreshTokens', 1);
    const nextNight = new Date(RUN_HOUR.getTime() + 24 * HOUR_MS);
    const { scheduler } = schedulerAt([RUN_HOUR, new Date(RUN_HOUR.getTime() + 15 * 60_000), nextNight], [step]);

    await scheduler.tick();
    await scheduler.tick();
    await scheduler.tick();

    expect(step.runs).toEqual([RUN_HOUR, nextNight]);
  });

  it('skips the run on a task that does not hold the cleanup\'s job lock', async () => {
    const step = recordingStep('refreshTokens', 1);
    const { scheduler, jobLock } = schedulerAt([RUN_HOUR], [step], { lockHeld: false });

    await scheduler.tick();

    expect(step.runs).toEqual([]);
    expect((jobLock as ReturnType<typeof heldElsewhere>).keys).toEqual(['nightly-cleanup']);
  });

  it('still runs the other steps when one fails, and names the failed step in the summary', async () => {
    const failing: NightlyCleanupStep = { name: 'refreshTokens', purge: () => Promise.reject(new Error('lock timeout')) };
    const emails = recordingStep('emailMessages', 4);
    const { scheduler, logger } = schedulerAt([RUN_HOUR], [failing, emails]);

    await scheduler.tick();

    expect(emails.runs).toEqual([RUN_HOUR]);
    expect(logger.error).toHaveBeenCalledWith(
      { action: 'nightlyCleanup.stepFailed', data: { step: 'refreshTokens', error: 'lock timeout' } },
      expect.any(String),
    );
    expect(logger.info).toHaveBeenCalledWith(
      { action: 'nightlyCleanup.completed', data: { deleted: { emailMessages: 4 }, failed: ['refreshTokens'] } },
      'Nightly cleanup completed',
    );
  });
});

describe('deleting in batches', () => {
  it('deletes batch after batch until one comes back short, and returns the total', async () => {
    const batches = [3, 3, 1];
    const limits: number[] = [];

    const total = await deleteInBatches((limit) => {
      limits.push(limit);
      return Promise.resolve(batches.shift() ?? 0);
    }, 3);

    expect(total).toBe(7);
    expect(limits).toEqual([3, 3, 3]);
  });

  it('stops after one empty batch when there is nothing to delete', async () => {
    let calls = 0;

    const total = await deleteInBatches(() => {
      calls++;
      return Promise.resolve(0);
    }, 3);

    expect(total).toBe(0);
    expect(calls).toBe(1);
  });
});

describe('email retention', () => {
  it('deletes emails created more than 30 days ago and keeps newer ones', async () => {
    let now = new Date('2026-09-28T00:00:00.000Z');
    const outbox = inMemoryEmailMessages(() => now);
    const base = {
      templateKey: 'LEAGUE_JOIN_SUCCESS' as const,
      about: NO_EMAIL_SUBJECT,
      recipientEmail: 'member@gmail.com',
      fromName: 'Office League',
      fromAddress: 'office@qa.example.com',
      status: 'QUEUED' as const,
      subject: 'Welcome',
      textBody: 'Hello',
      htmlBody: '<p>Hello</p>',
      dueAt: now,
    };
    await outbox.record({ ...base, subject: 'Old' });
    now = new Date('2026-09-30T00:00:00.000Z');
    await outbox.record({ ...base, subject: 'Kept' });

    const deleted = await new EmailMessageRetention(outbox, TEST_TUNING.kept.operatorRowsDays, TEST_TUNING.size.deleteBatch).purge(new Date('2026-10-29T08:00:00.000Z'));

    expect(deleted).toBe(1);
    expect(outbox.rows.map((row) => row.subject)).toEqual(['Kept']);
  });
});

describe('email retention floor', () => {
  it('keeps outbox rows at least as long as the plan preview\'s first reminder is checked for, so no league is reminded twice', () => {
    // The 30-day reminder's row is read by every daily sweep until the 7-day one is due.
    const [first, second] = emailTemplateOf('LEAGUE_PLAN_PREVIEW_ENDING').reminderDaysBefore;

    expect(TEST_TUNING.kept.operatorRowsDays).toBeGreaterThanOrEqual(expectDefined(first) - expectDefined(second));
    expect(() => testSystemConfig({ SYSTEM_CONFIG_KEPT_OPERATOR_ROWS_DAYS: String(expectDefined(first) - expectDefined(second) - 1) })).toThrow('SYSTEM_CONFIG_KEPT_OPERATOR_ROWS_DAYS');
  });
});

describe('sync-run retention', () => {
  const NOW = new Date('2026-10-29T08:00:00.000Z');

  it('clears the details of every run submitted before 30 days ago, batch by batch', async () => {
    const batches = [1000, 1000, 12];
    const clearDetailsBatchSubmittedBefore = jest.fn((_before: Date, _limit: number) =>
      Promise.resolve(batches.shift() ?? 0));

    const cleared = await new SyncRunDetailsRetention({ clearDetailsBatchSubmittedBefore }, TEST_TUNING.kept.operatorRowsDays, TEST_TUNING.size.deleteBatch).purge(NOW);

    expect(cleared).toBe(2012);
    expect(clearDetailsBatchSubmittedBefore).toHaveBeenCalledTimes(3);
    expect(clearDetailsBatchSubmittedBefore).toHaveBeenCalledWith(new Date('2026-09-29T08:00:00.000Z'), TEST_TUNING.size.deleteBatch);
  });

  it('deletes runs submitted before the same day a year ago', async () => {
    const deleteBatchSubmittedBefore = jest.fn((_before: Date, _limit: number) => Promise.resolve(0));

    const deleted = await new SyncRunRetention({ deleteBatchSubmittedBefore }, TEST_TUNING.kept.syncRunMonths, TEST_TUNING.size.deleteBatch).purge(NOW);

    expect(deleted).toBe(0);
    expect(deleteBatchSubmittedBefore).toHaveBeenCalledWith(new Date('2025-10-29T08:00:00.000Z'), TEST_TUNING.size.deleteBatch);
  });
});

describe('provider document retention (#3372)', () => {
  const NOW = new Date('2026-10-29T08:00:00.000Z');

  it('reads every page of documents loaded before 30 days ago, each starting where the last ended, even a page that deleted nothing, and counts what each deleted', async () => {
    const cursor = (id: string) => ({ loadedAt: new Date('2026-09-01T00:00:00.000Z'), id });
    const pages = [{ deleted: 0, next: cursor('a') }, { deleted: 7, next: cursor('b') }, { deleted: 2, next: null }];
    const deleteReplacedPageLoadedBefore = jest.fn((_before: Date, _limit: number, _after: ReturnType<typeof cursor> | null) =>
      Promise.resolve(pages.shift() ?? { deleted: 0, next: null }));

    const deleted = await new ProviderDocumentRetention({ deleteReplacedPageLoadedBefore }, TEST_TUNING.kept.operatorRowsDays, TEST_TUNING.size.deleteBatch).purge(NOW);

    expect(deleted).toBe(9);
    expect(deleteReplacedPageLoadedBefore.mock.calls).toEqual([
      [new Date('2026-09-29T08:00:00.000Z'), TEST_TUNING.size.deleteBatch, null],
      [new Date('2026-09-29T08:00:00.000Z'), TEST_TUNING.size.deleteBatch, cursor('a')],
      [new Date('2026-09-29T08:00:00.000Z'), TEST_TUNING.size.deleteBatch, cursor('b')],
    ]);
  });
});

describe('deleting in pages', () => {
  it('runs every page until one names no next, passing each the one before\'s end, and adds up what each deleted', async () => {
    const pages = [{ deleted: 0, next: 'a' }, { deleted: 4, next: null }];
    const deletePage = jest.fn((_limit: number, _after: string | null) => Promise.resolve(pages.shift() ?? { deleted: 0, next: null }));

    expect(await deleteInPages(deletePage, 10)).toBe(4);
    expect(deletePage.mock.calls).toEqual([[10, null], [10, 'a']]);
  });
});
