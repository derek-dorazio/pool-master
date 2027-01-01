import { RefreshTokenRetention, REFRESH_TOKENS_KEPT_DAYS } from '../../../packages/core-api/src/modules/auth/refresh-token-retention';
import { fakeRefreshTokenRepo } from '../../support/repo-fakes';
import { TEST_TUNING } from '../../support/system-config';

// The nightly refresh-token purge (#1175): rows expired longer than REFRESH_TOKENS_KEPT_DAYS go,
// a batch at a time, until a batch comes back short.

const NOW = new Date('2026-11-09T08:00:00.000Z');

describe('RefreshTokenRetention.purge', () => {
  it('deletes the tokens expired before the kept days, and answers how many went', async () => {
    const deleteBatchExpiredBefore = jest.fn().mockResolvedValueOnce(2);

    const purged = await new RefreshTokenRetention(fakeRefreshTokenRepo({ deleteBatchExpiredBefore }), TEST_TUNING.size.deleteBatch).purge(NOW);

    expect(purged).toBe(2);
    const cutoff = new Date(NOW.getTime() - REFRESH_TOKENS_KEPT_DAYS * 24 * 60 * 60_000);
    expect(deleteBatchExpiredBefore).toHaveBeenCalledTimes(1);
    expect(deleteBatchExpiredBefore).toHaveBeenCalledWith(cutoff, expect.any(Number));
  });

  it('deletes nothing when no token is old enough', async () => {
    const deleteBatchExpiredBefore = jest.fn().mockResolvedValue(0);

    const purged = await new RefreshTokenRetention(fakeRefreshTokenRepo({ deleteBatchExpiredBefore }), TEST_TUNING.size.deleteBatch).purge(NOW);

    expect(purged).toBe(0);
    expect(deleteBatchExpiredBefore).toHaveBeenCalledTimes(1);
  });
});
