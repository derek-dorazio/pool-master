import { answeringAsRepeat, PendingInvitationTakenError } from '../../../packages/core-api/src/core/pending-invitation-race';

describe('answeringAsRepeat', () => {
  it('answers the first run when it does not lose the race, running it once', async () => {
    const request = jest.fn().mockResolvedValue('sent');

    await expect(answeringAsRepeat(request)).resolves.toBe('sent');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('runs the request again after it loses the race for a pending invitation, and answers what the next run answers', async () => {
    const request = jest.fn()
      .mockRejectedValueOnce(new PendingInvitationTakenError())
      .mockResolvedValueOnce('skipped as a duplicate');

    await expect(answeringAsRepeat(request)).resolves.toBe('skipped as a duplicate');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('raises any other error at once without running the request again', async () => {
    const request = jest.fn().mockRejectedValue(new Error('outbox write failed'));

    await expect(answeringAsRepeat(request)).rejects.toThrow('outbox write failed');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('raises the refusal after three lost runs rather than running without end', async () => {
    const request = jest.fn().mockRejectedValue(new PendingInvitationTakenError());

    await expect(answeringAsRepeat(request)).rejects.toBeInstanceOf(PendingInvitationTakenError);
    expect(request).toHaveBeenCalledTimes(3);
  });
});
