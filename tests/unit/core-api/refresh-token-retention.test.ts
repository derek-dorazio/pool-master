import { RefreshTokenRetention } from '../../../packages/core-api/src/modules/auth/refresh-token-retention';
import { fakeRefreshTokenRepo } from '../../support/repo-fakes';

// The nightly refresh-token purge (#1175): rows expired longer than the kept days go,
// a batch at a time, until a batch comes back short.

const NOW = new Date('2026-11-09T08:00:00.000Z');
const KEPT_DAYS = 12;

describe('RefreshTokenRetention.purge', () => {
  it('deletes the tokens expired before the kept days, and answers how many went', async () => {
    const deleteBatchExpiredBefore = jest.fn().mockResolvedValueOnce(2);

    const purged = await new RefreshTokenRetention(fakeRefreshTokenRepo({ deleteBatchExpiredBefore }), KEPT_DAYS).purge(NOW);

    expect(purged).toBe(2);
    const cutoff = new Date(NOW.getTime() - KEPT_DAYS * 24 * 60 * 60_000);
    expect(deleteBatchExpiredBefore).toHaveBeenCalledTimes(1);
    expect(deleteBatchExpiredBefore).toHaveBeenCalledWith(cutoff, expect.any(Number));
  });

  it('deletes nothing when no token is old enough', async () => {
    const deleteBatchExpiredBefore = jest.fn().mockResolvedValue(0);

    const purged = await new RefreshTokenRetention(fakeRefreshTokenRepo({ deleteBatchExpiredBefore }), KEPT_DAYS).purge(NOW);

    expect(purged).toBe(0);
    expect(deleteBatchExpiredBefore).toHaveBeenCalledTimes(1);
  });
});
