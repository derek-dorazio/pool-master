/**
 * The user repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { randomUUID } from 'node:crypto';
import { LeagueMembershipStatus, LeagueRole, UserStatus } from '@poolmaster/shared/domain';
import { PrismaUserRepository } from '../../../packages/core-api/src/adapters';
import { updateUser, updateUsersWhere } from '../../../packages/core-api/src/adapters/prisma-user-repository';
import { cleanupTestData, createTestUser, eachCallAsWriteRoute, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { addMember, createLeague } from '../league-fixture';
import { rowLocksOver } from '../../support/lock-code';
import { recordStatements, statementsOn, StatementVerb } from '../statement-log';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
});

describe('PrismaUserRepository.findActiveByLeagues', () => {
  it('[every-role] reads the leagues\' active members whatever their role, leaving out a removed member and another league\'s member', async () => {
    const { league, commissioner } = await createLeague('Users');
    const other = await createLeague('Other Users');
    const member = await createTestUser();
    const removed = await createTestUser();
    await addMember(league.id, member.user.id, LeagueRole.MEMBER);
    await addMember(league.id, removed.user.id, LeagueRole.MEMBER, LeagueMembershipStatus.INACTIVE);

    const users = await eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'moveStatus']).findActiveByLeagues([league.id]);

    expect(users.map((user) => user.id).sort()).toEqual([commissioner.id, member.user.id].sort());
    expect(users.some((user) => user.id === other.commissioner.id)).toBe(false);
  });

  it('[named-roles] reads only the members holding a named role, leaving out a plain member', async () => {
    const { league, commissioner } = await createLeague('Named Users');
    const member = await createTestUser();
    await addMember(league.id, member.user.id, LeagueRole.MEMBER);

    const users = await eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'moveStatus']).findActiveByLeagues([league.id], [LeagueRole.COMMISSIONER]);

    expect(users.map((user) => user.id)).toEqual([commissioner.id]);
  });
});

describe('PrismaUserRepository create and findByEmail', () => {
  it('creates a user with the fields and password hash given, and finds them by email, null for an email no one has', async () => {
    const users = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'moveStatus']);
    const email = `created-${randomUUID()}@integration.test`;

    const created = await users.create(
      { email, username: email, firstName: 'Cleo', lastName: 'Created', timezone: 'America/Chicago' },
      { passwordHash: 'stored-hash' },
    );

    expect(created).toMatchObject({ email, firstName: 'Cleo', lastName: 'Created', status: UserStatus.ACTIVE, isRootAdmin: false, timezone: 'America/Chicago' });
    expect((await getPrisma().user.findUniqueOrThrow({ where: { id: created.id } })).passwordHash).toBe('stored-hash');
    await expect(users.findByEmail(email)).resolves.toMatchObject({ id: created.id });
    await expect(users.findByEmail(`nobody-${randomUUID()}@integration.test`)).resolves.toBeNull();
  });
});

describe('PrismaUserRepository.findByIds', () => {
  it('reads every user named in one call, leaving out an id with no user, and reads nothing for no ids', async () => {
    const users = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'moveStatus']);
    const [first, second] = await Promise.all([
      createTestUser({ displayName: `Receipt Owner ${randomUUID().slice(0, 8)}` }),
      createTestUser({ displayName: `Receipt Co-owner ${randomUUID().slice(0, 8)}` }),
    ]);

    const found = await users.findByIds([first.user.id, second.user.id, randomUUID()]);

    expect(found.map((user) => user.id).sort()).toEqual([first.user.id, second.user.id].sort());
    await expect(users.findByIds([])).resolves.toEqual([]);
  });
});

describe('PrismaUserRepository reads leave the password hash out (#3992)', () => {
  it('reads an account by id, by ids and by email without selecting its password hash, and answers it without one', async () => {
    const users = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'moveStatus']);
    const email = `hashed-${randomUUID()}@integration.test`;
    const created = await users.create({ email, username: email, firstName: 'Hana', lastName: 'Hashed' }, { passwordHash: 'stored-hash' });

    const { result, statements } = await recordStatements(() => Promise.all([
      users.findById(created.id),
      users.findByIds([created.id]),
      users.findByEmail(email),
    ]));

    const [byId, byIds, byEmail] = result;
    expect([byId?.id, byIds.map((user) => user.id), byEmail?.id]).toEqual([created.id, [created.id], created.id]);
    for (const user of [byId, ...byIds, byEmail]) expect(user).not.toHaveProperty('passwordHash');
    const userReads = statementsOn(statements, StatementVerb.SELECT, 'users');
    expect(userReads.length).toBeGreaterThan(0);
    for (const read of userReads) expect(read.sql).not.toContain('password_hash');
  });
});

describe('PrismaUserRepository.recordSignIn', () => {
  it('stamps the account\'s last sign-in time, leaves another account\'s alone, and is no error for an account that is gone', async () => {
    const users = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'moveStatus', 'recordSignIn']);
    const [signedIn, other] = await Promise.all([createTestUser(), createTestUser()]);
    const at = new Date('2026-12-26T18:00:00Z');

    await users.recordSignIn(signedIn.user.id, at);
    await expect(users.recordSignIn(randomUUID(), at)).resolves.toBeUndefined();

    const rows = await getPrisma().user.findMany({ where: { id: { in: [signedIn.user.id, other.user.id] } }, select: { id: true, lastSignInAt: true } });
    expect(new Map(rows.map((row) => [row.id, row.lastSignInAt]))).toEqual(new Map([[signedIn.user.id, at], [other.user.id, null]]));
  });
});

describe('PrismaUserRepository.moveStatus, through moveUserStatus', () => {
  it('[leaves-others] moves the account from the status named to the new one, leaving another account alone', async () => {
    const member = await createTestUser();
    const other = await createTestUser();

    const moved = await eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'moveStatus']).moveStatus(member.user.id, { from: [UserStatus.ACTIVE], to: UserStatus.SUSPENDED });

    expect(moved).toMatchObject({ id: member.user.id, status: UserStatus.SUSPENDED });
    await expect(getPrisma().user.findUniqueOrThrow({ where: { id: other.user.id } })).resolves.toMatchObject({ status: UserStatus.ACTIVE });
  });

  it('answers null and leaves the account alone when it no longer has the status the move starts from', async () => {
    const member = await createTestUser();
    await getPrisma().user.update({ where: { id: member.user.id }, data: { status: UserStatus.SUSPENDED } });

    await expect(eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create', 'moveStatus']).moveStatus(member.user.id, { from: [UserStatus.INACTIVE], to: UserStatus.ACTIVE })).resolves.toBeNull();

    await expect(getPrisma().user.findUniqueOrThrow({ where: { id: member.user.id } })).resolves.toMatchObject({ status: UserStatus.SUSPENDED });
  });
});

describe('the account column writers (#3223)', () => {
  it('[leaves-others] updateUsersWhere writes the other columns of the accounts its filter matches, leaving their status and another account', async () => {
    const member = await createTestUser();
    const other = await createTestUser();

    const written = await getAppPrisma().$transaction((tx) => updateUsersWhere(tx, { id: member.user.id, lastName: member.user.lastName }, { lastName: 'After' }));

    expect(written).toBe(1);
    await expect(getPrisma().user.findUniqueOrThrow({ where: { id: member.user.id } })).resolves.toMatchObject({ lastName: 'After', status: UserStatus.ACTIVE });
    await expect(getPrisma().user.findUniqueOrThrow({ where: { id: other.user.id } })).resolves.toMatchObject({ lastName: other.user.lastName, status: UserStatus.ACTIVE });
  });

  it('updateUser writes one account\'s other columns and leaves its status', async () => {
    const member = await createTestUser();

    await getAppPrisma().$transaction((tx) => updateUser(tx, member.user.id, { lastName: 'After' }));

    await expect(getPrisma().user.findUniqueOrThrow({ where: { id: member.user.id } })).resolves.toMatchObject({ lastName: 'After', status: UserStatus.ACTIVE });
  });
});
