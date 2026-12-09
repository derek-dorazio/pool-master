import { answeringAsRepeat } from '../../../packages/core-api/src/core/pending-invitation-race';
import { UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import { takenKeyError } from '../../support/unique-key-taken';

describe('answeringAsRepeat', () => {
  it('answers the first run when it does not lose the race, running it once', async () => {
    const request = jest.fn().mockResolvedValue('sent');

    await expect(answeringAsRepeat(request)).resolves.toBe('sent');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('runs the request again after it loses the race for a pending invitation, and answers what the next run answers', async () => {
    const request = jest.fn()
      .mockRejectedValueOnce(await takenKeyError(UniqueKey.PENDING_INVITATION))
      .mockResolvedValueOnce('skipped as a duplicate');

    await expect(answeringAsRepeat(request)).resolves.toBe('skipped as a duplicate');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('raises any other error at once without running the request again, another lost key included', async () => {
    const otherKey = await takenKeyError(UniqueKey.LEAGUE_MEMBERSHIP);
    const request = jest.fn().mockRejectedValue(otherKey);

    await expect(answeringAsRepeat(request)).rejects.toBe(otherKey);
    expect(request).toHaveBeenCalledTimes(1);
    const failing = jest.fn().mockRejectedValue(new Error('outbox write failed'));
    await expect(answeringAsRepeat(failing)).rejects.toThrow('outbox write failed');
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it('raises the refusal after three lost runs rather than running without end', async () => {
    const refusal = await takenKeyError(UniqueKey.PENDING_INVITATION);
    const request = jest.fn().mockRejectedValue(refusal);

    await expect(answeringAsRepeat(request)).rejects.toBe(refusal);
    expect(request).toHaveBeenCalledTimes(3);
  });
});
