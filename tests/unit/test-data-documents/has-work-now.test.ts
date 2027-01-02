import { hasWorkNow } from '../../../packages/test-data-documents/src/idle';

// The one rule for waiting until jobs are idle (#4552): the sender and the season harness both ask it.

const NOW = Date.parse('2027-01-02T12:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

describe('hasWorkNow', () => {
  it('says a queued job has work once its run time has come, and none while it is queued for later', () => {
    expect(hasWorkNow({ status: 'QUEUED', runAt: at(0), waitingUntil: null }, NOW)).toBe(true);
    expect(hasWorkNow({ status: 'QUEUED', runAt: at(-60_000), waitingUntil: null }, NOW)).toBe(true);
    expect(hasWorkNow({ status: 'QUEUED', runAt: at(1), waitingUntil: null }, NOW)).toBe(false);
  });

  it('says a running job has work, unless the API says its items all wait until later', () => {
    expect(hasWorkNow({ status: 'RUNNING', runAt: at(-60_000), waitingUntil: null }, NOW)).toBe(true);
    expect(hasWorkNow({ status: 'RUNNING', runAt: at(-60_000), waitingUntil: at(60_000) }, NOW)).toBe(false);
  });

  it('says a running job has work again once the time its items waited for has come', () => {
    expect(hasWorkNow({ status: 'RUNNING', runAt: at(-60_000), waitingUntil: at(0) }, NOW)).toBe(true);
  });

  it('says a job that has ended has no work, however it ended', () => {
    for (const status of ['SUCCEEDED', 'COMPLETED_WITH_ITEM_ERRORS', 'FAILED', 'CLOSED'] as const) {
      expect(hasWorkNow({ status, runAt: at(-60_000), waitingUntil: null }, NOW)).toBe(false);
    }
  });
});
