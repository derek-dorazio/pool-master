/**
 * The email and cup jobs that follow a season's settlement run twice (rules/testing-rules.md §8A):
 * a season of two weeks is settled, or settled and re-settled, through the app's own routes and
 * job runner, then each job that ran is queued again, as a second writer or a sweep would, and its
 * second run sends, queues and writes nothing more. The outbox is one of the tables compared.
 */
import { BackgroundJobType } from '@poolmaster/shared/domain';
import { cleanupTestData, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectJobQueuedAgainWritesNothing } from '../run-twice';
import { seasonResettled, seasonSettled } from '../season-of-two-weeks';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('CONTEST_STARTED_EMAILS job', () => {
  it('[run-twice] queued again after the season\'s contest went live, it sends no second "contest started" email', async () => {
    await seasonSettled();

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.CONTEST_STARTED_EMAILS, {});
  });
});

describe('CONTEST_SETTLED_EMAILS job', () => {
  it('[run-twice] queued again after the season settled, it sends no second final results email', async () => {
    await seasonSettled();

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.CONTEST_SETTLED_EMAILS, {});
  });
});

describe('CROWN_DUE_CUPS job', () => {
  it('[run-twice] queued again after the settled season\'s cup was crowned, it crowns nothing again and sends nothing', async () => {
    await seasonSettled();

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.CROWN_DUE_CUPS, {});
  });
});

describe('CONTEST_RESULTS_CORRECTED_EMAILS job', () => {
  it('[run-twice] queued again after a re-settle, it sends no second "Results corrected" email', async () => {
    await seasonResettled();

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS, {});
  });
});

describe('FLAG_CROWNED_CUP_CORRECTION job', () => {
  it('[run-twice] queued again after a re-settle flagged the crowned cup, it flags nothing again', async () => {
    await seasonResettled();

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION, {});
  });
});
