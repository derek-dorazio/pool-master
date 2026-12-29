import { Prisma } from '@prisma/client';
import { InvitationStatus, InviteType, type LeagueInvitation } from '@poolmaster/shared/domain';
import { PrismaLeagueInvitationRepository } from '../../../packages/core-api/src/adapters/prisma-league-invitation-repository';
import { asOwnerClient } from '../../support/prisma-double';

// Counting a league invitation's use (#2405): one conditional update against the row as last
// seen. A taker that finds no match (another taker's use committed first) reads the row again and
// tries once more, so a used-up link refuses it and an open link counts it. The race itself is
// pinned against Postgres in league-join-atomicity.integration.

const AT = new Date('2026-12-02T12:00:00.000Z');
const USE = { acceptedBy: 'user-2', acceptedAt: AT };

function invitationRow(overrides: Partial<{ status: InvitationStatus; maxUses: number; currentUses: number }> = {}) {
  return {
    id: 'inv-1',
    leagueId: 'league-1',
    email: null,
    inviteCode: 'CODE1',
    inviteType: InviteType.LINK,
    status: InvitationStatus.PENDING,
    maxUses: 1,
    currentUses: 0,
    invitedBy: 'user-1',
    expiresAt: null,
    acceptedAt: null,
    acceptedBy: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

function asInvitation(row: ReturnType<typeof invitationRow>): LeagueInvitation {
  return {
    ...row,
    email: undefined,
    expiresAt: undefined,
    acceptedAt: undefined,
    acceptedBy: undefined,
  };
}

/** The update's arguments as the repository sends them. */
interface UpdateArgs { where: { id: string; status: string; maxUses: number; currentUses: number }; data: Record<string, unknown> }

const noMatch = () => new Prisma.PrismaClientKnownRequestError('No record was found for an update.', {
  code: 'P2025',
  clientVersion: Prisma.prismaVersion.client,
});

function repositoryOver(update: jest.Mock, findUnique: jest.Mock = jest.fn()) {
  const prisma = asOwnerClient<'leagues'>({ leagueInvitation: { update, findUnique } });
  return new PrismaLeagueInvitationRepository(prisma);
}

describe('PrismaLeagueInvitationRepository.recordUse — counting a use against the row as read', () => {
  it('counts the last use of a one-use link and marks it ACCEPTED in the same statement', async () => {
    const update = jest.fn((args: { data: Record<string, unknown> }) => Promise.resolve(invitationRow({ ...args.data })));
    const repository = repositoryOver(update);

    const used = await repository.recordUse(asInvitation(invitationRow()), USE);

    expect(used?.status).toBe(InvitationStatus.ACCEPTED);
    expect(update).toHaveBeenCalledWith({
      where: { id: 'inv-1', status: { in: [InvitationStatus.PENDING] }, maxUses: 1, currentUses: 0 },
      data: { currentUses: 1, acceptedAt: AT, acceptedBy: 'user-2', status: InvitationStatus.ACCEPTED },
    });
  });

  it('counts a use of an unlimited link and leaves it PENDING', async () => {
    const update = jest.fn((args: { data: Record<string, unknown> }) => Promise.resolve(invitationRow({ maxUses: 0, ...args.data })));
    const repository = repositoryOver(update);

    const used = await repository.recordUse(asInvitation(invitationRow({ maxUses: 0, currentUses: 5 })), USE);

    expect(used).toMatchObject({ status: InvitationStatus.PENDING, currentUses: 6 });
    expect(update.mock.calls[0]?.[0]).not.toHaveProperty('data.status');
  });

  it('refuses, writing nothing, an invitation that is no longer pending or has no uses left', async () => {
    const update = jest.fn();
    const repository = repositoryOver(update);

    await expect(repository.recordUse(asInvitation(invitationRow({ status: InvitationStatus.REVOKED })), USE)).resolves.toBeNull();
    await expect(repository.recordUse(asInvitation(invitationRow({ maxUses: 2, currentUses: 2 })), USE)).resolves.toBeNull();
    expect(update).not.toHaveBeenCalled();
  });

  it('reads the row again after losing the race, and refuses when the other taker used the last use', async () => {
    const update = jest.fn(() => Promise.reject(noMatch()));
    const findUnique = jest.fn(() => Promise.resolve(invitationRow({ currentUses: 1, status: InvitationStatus.ACCEPTED })));
    const repository = repositoryOver(update, findUnique);

    await expect(repository.recordUse(asInvitation(invitationRow()), USE)).resolves.toBeNull();
    expect(update).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('reads the row again after losing the race, and counts its use on top of the other taker\'s when uses remain', async () => {
    const update = jest.fn<Promise<ReturnType<typeof invitationRow>>, [UpdateArgs]>()
      .mockImplementationOnce(() => Promise.reject(noMatch()))
      .mockImplementationOnce((args) => Promise.resolve(invitationRow({ maxUses: 3, ...args.data })));
    const findUnique = jest.fn(() => Promise.resolve(invitationRow({ maxUses: 3, currentUses: 1 })));
    const repository = repositoryOver(update, findUnique);

    const used = await repository.recordUse(asInvitation(invitationRow({ maxUses: 3 })), USE);

    expect(used).toMatchObject({ currentUses: 2, status: InvitationStatus.PENDING });
    expect(update.mock.calls[1]?.[0].where.currentUses).toBe(1);
  });

  it('refuses when the invitation was deleted while it waited', async () => {
    const update = jest.fn(() => Promise.reject(noMatch()));
    const findUnique = jest.fn(() => Promise.resolve(null));
    const repository = repositoryOver(update, findUnique);

    await expect(repository.recordUse(asInvitation(invitationRow()), USE)).resolves.toBeNull();
  });

  it('passes on any other database error rather than retrying', async () => {
    const failure = new Error('connection lost');
    const update = jest.fn(() => Promise.reject(failure));
    const findUnique = jest.fn();
    const repository = repositoryOver(update, findUnique);

    await expect(repository.recordUse(asInvitation(invitationRow()), USE)).rejects.toBe(failure);
    expect(findUnique).not.toHaveBeenCalled();
  });
});
