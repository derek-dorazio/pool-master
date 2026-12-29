/**
 * The account delete against Postgres (#202 step 3.3): `UserRepository.holdForDelete`, the counts
 * each owner answers behind it that block the delete, and each owner's part of the delete (#3997).
 *
 * The FAPI suites already prove the delete PATHS succeed end to end, and because
 * `refresh_tokens` has a foreign key to `users`, a cascade that missed it would fail the
 * delete outright. What they do not assert is that every dependent table is actually
 * cleared, so that is what this does, directly against the repositories.
 */
import { asWriteRoute, integrationAdapters, setupIntegrationTests, teardownIntegrationTests, getPrisma, createTestUser } from '../helpers';
import { hasUserDeleteDependencies } from '../../../packages/core-api/src/modules/users/user-lifecycle';
import { DELETABLE_USER_STATUSES, LeagueIconKey, LeaguePlan, LeaguePlanChangeReason, LeagueRole, LeagueMembershipStatus, SquadMembershipStatus, UserStatus } from '@poolmaster/shared/domain';
import { hashRefreshToken } from '../../../packages/core-api/src/modules/auth/refresh-token-hash';
import { waitUntilBlockedBy } from '../contest-lock';
import { holdMemberLock } from '../member-lock';

const LEAGUE_CODE_PREFIX = 'ULIFE';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  await prisma.leagueMembership.deleteMany({
    where: { league: { leagueCode: { startsWith: LEAGUE_CODE_PREFIX } } },
  });
  await prisma.squadMembership.deleteMany({ where: { league: { leagueCode: { startsWith: LEAGUE_CODE_PREFIX } } } });
  await prisma.squad.deleteMany({ where: { league: { leagueCode: { startsWith: LEAGUE_CODE_PREFIX } } } });
  // An invitation outlives the account that sent it (#2406), so it is cleared with its league.
  await prisma.leagueInvitation.deleteMany({
    where: { league: { leagueCode: { startsWith: LEAGUE_CODE_PREFIX } } },
  });
  await prisma.league.deleteMany({ where: { leagueCode: { startsWith: LEAGUE_CODE_PREFIX } } });
  await teardownIntegrationTests();
});

/**
 * The delete as the account delete route runs it: one unit of work that holds the account, from
 * the statuses it may delete, and deletes it when it has none of the rows that block a delete.
 * Answers whether it deleted.
 */
const deleteAccount = (userId: string) => asWriteRoute(async () => {
  const { users, refreshTokens, passwordResetTokens } = integrationAdapters();
  const hold = await users.holdForDelete(userId, DELETABLE_USER_STATUSES);
  if (hold !== 'HELD' || hasUserDeleteDependencies(await dependenciesOf(userId))) return false;
  await refreshTokens.deleteAllOfUser(userId);
  await passwordResetTokens.deleteAllOfUser(userId);
  await users.deleteHeld(userId, DELETABLE_USER_STATUSES);
  return true;
});

/** What still names the account, as each owner counts it. */
async function dependenciesOf(userId: string) {
  const { leagueMemberships, squadMemberships, squads } = integrationAdapters();
  return { leagueCount: await leagueMemberships.countOfUser(userId), squadMembershipCount: await squadMemberships.countOfUser(userId), createdSquadCount: await squads.countCreatedBy(userId) };
}

/** Takes the account's row lock as the delete takes it. */
const holdForDelete = (userId: string) => asWriteRoute(() => integrationAdapters().users.holdForDelete(userId, DELETABLE_USER_STATUSES));

/** A test user whose account has left ACTIVE, so the delete may remove it. */
async function inactiveTestUser(lastName: string) {
  const { user } = await createTestUser({ lastName });
  await getPrisma().user.update({ where: { id: user.id }, data: { status: UserStatus.INACTIVE } });
  return { user };
}

describe('the account delete, behind UserRepository.holdForDelete', () => {
  it('[leaves-others] clears every dependent row and the user, keeping the invitations they sent and another user\'s tokens', async () => {
    const prisma = getPrisma();
    const { user } = await inactiveTestUser('Cascade');
    const { user: bystander } = await createTestUser({ lastName: 'Bystander' });
    await prisma.refreshToken.create({ data: { tokenHash: hashRefreshToken(`bystander-token-${bystander.id}`), userId: bystander.id, expiresAt: new Date(Date.now() + 60_000) } });
    await prisma.passwordResetToken.create({ data: { tokenHash: `${bystander.id.replaceAll('-', '')}${'1'.repeat(32)}`, userId: bystander.id, expiresAt: new Date(Date.now() + 60_000) } });

    await prisma.refreshToken.create({
      data: {
        tokenHash: hashRefreshToken(`cascade-token-${user.id}`),
        userId: user.id,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    await prisma.passwordResetToken.create({
      data: {
        tokenHash: `${user.id.replaceAll('-', '')}${'0'.repeat(32)}`,
        userId: user.id,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const league = await prisma.league.create({
      data: {
        cupName: 'Test Cup', leagueCode: `${LEAGUE_CODE_PREFIX}1`,
        name: 'Cascade League',
        iconKey: LeagueIconKey.TROPHY,
      },
    });
    const invitation = await prisma.leagueInvitation.create({
      data: {
        leagueId: league.id,
        inviteCode: `cascade-invite-${user.id}`,
        invitedBy: user.id,
      },
    });

    await expect(prisma.refreshToken.count({ where: { userId: user.id } })).resolves.toBe(1);

    await deleteAccount(user.id);

    await expect(prisma.user.findUnique({ where: { id: user.id } })).resolves.toBeNull();
    await expect(prisma.refreshToken.count({ where: { userId: user.id } })).resolves.toBe(0);
    await expect(prisma.passwordResetToken.count({ where: { userId: user.id } })).resolves.toBe(0);
    // The invitation they sent outlives them, naming no sender (#2406).
    await expect(prisma.leagueInvitation.findUnique({ where: { id: invitation.id }, select: { invitedBy: true } }))
      .resolves.toEqual({ invitedBy: null });
    await expect(Promise.all([prisma.refreshToken.count({ where: { userId: bystander.id } }), prisma.passwordResetToken.count({ where: { userId: bystander.id } })])).resolves.toEqual([1, 1]);
  });

  it('waits for a refresh under way on the account before deleting its tokens, so the two cannot deadlock', async () => {
    const prisma = getPrisma();
    const { user } = await inactiveTestUser('MidRefresh');
    const token = await prisma.refreshToken.create({
      data: { tokenHash: hashRefreshToken(`mid-refresh-${user.id}`), userId: user.id, expiresAt: new Date(Date.now() + 60 * 60_000) },
    });
    // A refresh holding the member's lock, about to rotate the account's token.
    const refresh = holdMemberLock(prisma, user.id);
    const holderPid = await refresh.ready;

    const deleting = deleteAccount(user.id);
    await waitUntilBlockedBy(prisma, holderPid);
    await refresh.release((tx) => tx.refreshToken.updateMany({
      where: { id: token.id, revokedAt: null },
      data: { revokedAt: new Date() },
    }));

    await expect(deleting).resolves.toBe(true);
    await expect(prisma.user.findUnique({ where: { id: user.id } })).resolves.toBeNull();
  });

  it('waits for a move back to Active still in flight on the account, then deletes nothing and answers false, keeping its tokens (#3048)', async () => {
    const prisma = getPrisma();
    const { user } = await inactiveTestUser('MidReactivation');
    await prisma.refreshToken.create({
      data: { tokenHash: hashRefreshToken(`mid-reactivation-${user.id}`), userId: user.id, expiresAt: new Date(Date.now() + 60 * 60_000) },
    });
    // A reactivation holding the member's lock, its move to ACTIVE written but not yet committed.
    const reactivation = holdMemberLock(prisma, user.id, (tx) => tx.user.update({ where: { id: user.id }, data: { status: UserStatus.ACTIVE } }));
    const holderPid = await reactivation.ready;

    const deleting = deleteAccount(user.id);
    await waitUntilBlockedBy(prisma, holderPid);
    await reactivation.release();

    await expect(deleting).resolves.toBe(false);
    await expect(prisma.user.findUnique({ where: { id: user.id }, select: { status: true } })).resolves.toEqual({ status: UserStatus.ACTIVE });
    await expect(prisma.refreshToken.count({ where: { userId: user.id } })).resolves.toBe(1);
  });

  it('deletes a user who changed a league\'s plan, keeping the plan change with nobody named as who made it', async () => {
    const prisma = getPrisma();
    const { user } = await inactiveTestUser('PlanChanger');
    const league = await prisma.league.create({
      data: { cupName: 'Test Cup', leagueCode: `${LEAGUE_CODE_PREFIX}3`, name: 'Plan Change League', iconKey: LeagueIconKey.TROPHY },
    });
    const change = await prisma.leaguePlanChange.create({
      data: { leagueId: league.id, fromPlan: LeaguePlan.PLATINUM, toPlan: LeaguePlan.FREE, changeReason: LeaguePlanChangeReason.CHOSEN, changedById: user.id },
    });

    await deleteAccount(user.id);

    await expect(prisma.user.findUnique({ where: { id: user.id } })).resolves.toBeNull();
    await expect(prisma.leaguePlanChange.findUnique({ where: { id: change.id } }))
      .resolves.toMatchObject({ fromPlan: LeaguePlan.PLATINUM, toPlan: LeaguePlan.FREE, changedById: null });
  });

  it('[leaves-others] answers false and writes nothing for an account that is ACTIVE again, keeping its tokens', async () => {
    const prisma = getPrisma();
    const { user } = await createTestUser({ lastName: 'BackActive' });
    await prisma.refreshToken.create({ data: { tokenHash: hashRefreshToken(`back-active-${user.id}`), userId: user.id, expiresAt: new Date(Date.now() + 60_000) } });

    await expect(deleteAccount(user.id)).resolves.toBe(false);

    await expect(prisma.user.findUnique({ where: { id: user.id }, select: { status: true } })).resolves.toEqual({ status: UserStatus.ACTIVE });
    await expect(prisma.refreshToken.count({ where: { userId: user.id } })).resolves.toBe(1);
  });

});

describe('each owner\'s part of the account delete (#3997)', () => {
  /** An inactive account with a session and a reset link, and how many it holds of each. */
  async function accountWithTokens(lastName: string) {
    const prisma = getPrisma();
    const { user } = await inactiveTestUser(lastName);
    const expiresAt = new Date(Date.now() + 60_000);
    await prisma.refreshToken.create({ data: { tokenHash: hashRefreshToken(`owner-part-${user.id}`), userId: user.id, expiresAt } });
    await prisma.passwordResetToken.create({ data: { tokenHash: `${user.id.replaceAll('-', '')}${'2'.repeat(32)}`, userId: user.id, expiresAt } });
    const where = { userId: user.id };
    return {
      userId: user.id,
      held: async () => ({ accounts: await prisma.user.count({ where: { id: user.id } }), sessions: await prisma.refreshToken.count({ where }), links: await prisma.passwordResetToken.count({ where }) }),
    };
  }

  it('[leaves-others] PrismaRefreshTokenRepository.deleteAllOfUser deletes the account\'s sessions alone, keeping its reset link and another account\'s session', async () => {
    const [doomed, other] = [await accountWithTokens('Sessions'), await accountWithTokens('Neighbour')];

    await asWriteRoute(() => integrationAdapters().refreshTokens.deleteAllOfUser(doomed.userId));

    expect([await doomed.held(), await other.held()]).toEqual([{ accounts: 1, sessions: 0, links: 1 }, { accounts: 1, sessions: 1, links: 1 }]);
  });

  it('[leaves-others] PrismaPasswordResetTokenRepository.deleteAllOfUser deletes the account\'s reset links alone, keeping its session and another account\'s link', async () => {
    const [doomed, other] = [await accountWithTokens('Links'), await accountWithTokens('Neighbour')];

    await asWriteRoute(() => integrationAdapters().passwordResetTokens.deleteAllOfUser(doomed.userId));

    expect([await doomed.held(), await other.held()]).toEqual([{ accounts: 1, sessions: 1, links: 0 }, { accounts: 1, sessions: 1, links: 1 }]);
  });

  it('[leaves-others] PrismaUserRepository.deleteHeld deletes the one account, and throws, deleting nothing, for one back in a status the delete may not remove', async () => {
    const [{ user: doomed }, { user: other }] = [await inactiveTestUser('Held'), await inactiveTestUser('Neighbour')];
    const { user: active } = await createTestUser({ lastName: 'Back' });

    await asWriteRoute(() => integrationAdapters().users.deleteHeld(doomed.id, DELETABLE_USER_STATUSES));
    await expect(asWriteRoute(() => integrationAdapters().users.deleteHeld(active.id, DELETABLE_USER_STATUSES))).rejects.toThrow('left a deletable status');

    const left = await getPrisma().user.findMany({ where: { id: { in: [doomed.id, other.id, active.id] } }, select: { id: true } });
    expect(new Set(left.map((row) => row.id))).toEqual(new Set([other.id, active.id]));
  });
});

describe('UserRepository.holdForDelete, and what the other owners count behind it', () => {
  it('LeagueMembershipRepository.countOfUser, SquadMembershipRepository.countOfUser and SquadRepository.countCreatedBy count the rows that must block a delete, and none of another user\'s', async () => {
    const prisma = getPrisma();
    const { user } = await inactiveTestUser('Blocked');
    const league = await prisma.league.create({
      data: {
        cupName: 'Test Cup', leagueCode: `${LEAGUE_CODE_PREFIX}2`,
        name: 'Blocking League',
        iconKey: LeagueIconKey.TROPHY,
      },
    });
    await prisma.leagueMembership.create({
      data: {
        leagueId: league.id,
        userId: user.id,
        role: LeagueRole.MEMBER,
        status: LeagueMembershipStatus.ACTIVE,
      },
    });

    const { user: other } = await createTestUser({ lastName: 'Other' });
    const [created] = await Promise.all([1, 2].map((n) => prisma.squad.create({ data: { leagueId: league.id, name: `Blocking Team ${String(n)}`, createdBy: user.id } })));
    await prisma.squadMembership.create({ data: { squadId: created.id, leagueId: league.id, userId: user.id, status: SquadMembershipStatus.INACTIVE } });

    await expect(holdForDelete(user.id)).resolves.toBe('HELD');
    await expect(dependenciesOf(user.id)).resolves.toEqual({ leagueCount: 1, squadMembershipCount: 1, createdSquadCount: 2 });
    await expect(dependenciesOf(other.id)).resolves.toEqual({ leagueCount: 0, squadMembershipCount: 0, createdSquadCount: 0 });
    await expect(deleteAccount(user.id)).resolves.toBe(false);
  });

  it('reports no dependencies for an unattached user', async () => {
    const { user } = await inactiveTestUser('Unattached');

    await expect(holdForDelete(user.id)).resolves.toBe('HELD');
    await expect(dependenciesOf(user.id)).resolves.toEqual({ leagueCount: 0, squadMembershipCount: 0, createdSquadCount: 0 });
  });

  it('answers GONE for an account a delete that ran first already removed, so the later delete is told it is gone, not that its status moved', async () => {
    const { user } = await inactiveTestUser('Already Gone');
    await getPrisma().user.delete({ where: { id: user.id } });

    await expect(holdForDelete(user.id)).resolves.toBe('GONE');
  });

  it('answers STATUS_CHANGED for an account back in a status the delete may not remove', async () => {
    const { user } = await createTestUser({ lastName: 'Came Back' });

    await expect(holdForDelete(user.id)).resolves.toBe('STATUS_CHANGED');
  });
});
