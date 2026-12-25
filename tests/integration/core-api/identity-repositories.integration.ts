/**
 * #202 step 3.2 — the identity-cluster repository ports added because their absence is
 * what sent `admin/user-service.ts` and `account/service.ts` to raw Prisma (§2y).
 *
 * `UserRepository` had NO implementation at all before this: the port was declared and
 * exported with zero adapters and zero consumers. These are the first tests it has had.
 *
 * Each access rule from docs/DOMAIN-OPERATIONS.md that motivated a method is asserted
 * here, because "the port exists" was exactly the state that produced the problem.
 */
import { randomUUID } from 'node:crypto';
import {
  asWriteRoute,
  createTestUser,
  getAppPrisma,
  getPrisma,
  leagueMembershipCache,
  setupIntegrationTests,
  teardownIntegrationTests,
  eachCallAsWriteRoute,
} from '../helpers';
import {
  PrismaLeagueInvitationRepository,
  PrismaLeagueMembershipRepository,
  PrismaLeagueRepository,
  PrismaUserRepository,
} from '../../../packages/core-api/src/adapters';
import { recordStatements } from '../statement-log';
import {
  InvitationStatus,
  InviteType,
  LeagueIconKey,
  LeaguePlan,
  LeagueRole,
  LeagueMembershipStatus,
  TimeFormat,
  ColorScheme,
} from '@poolmaster/shared/domain';
import { rowLocksOver } from '../../support/lock-code';

const LEAGUE_CODE_PREFIX = 'IDREPO';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  await prisma.leagueInvitation.deleteMany({
    where: { league: { leagueCode: { startsWith: LEAGUE_CODE_PREFIX } } },
  });
  await prisma.leagueMembership.deleteMany({
    where: { league: { leagueCode: { startsWith: LEAGUE_CODE_PREFIX } } },
  });
  await prisma.league.deleteMany({
    where: { leagueCode: { startsWith: LEAGUE_CODE_PREFIX } },
  });
  await teardownIntegrationTests();
});

async function createLeague(prisma: ReturnType<typeof getPrisma>, code: string, name: string, isActive = true) {
  const league = await prisma.league.create({
    data: {
      cupName: 'Test Cup', leagueCode: code,
      name,
      iconKey: LeagueIconKey.TROPHY,
    },
  });
  // Inactivated through its owner's move, as a league is (testing-rules §1B).
  if (!isActive) await eachCallAsWriteRoute(new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['inactivate', 'replaceCupSettings', 'replaceDetails', 'create']).inactivate(league.id);
  return league;
}

describe('identity cluster repositories (#202)', () => {
  describe('UserRepository user mapping', () => {
    it('never returns a password hash on the domain user', async () => {
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);
      const created = await createTestUser({ password: 'TestPass123' });

      const users = await repo.findByIds([created.user.id]);

      expect(users).toHaveLength(1);
      expect(users[0]).not.toHaveProperty('passwordHash');
    });
  });

  describe('UserRepository.findActiveRootAdmins (#1313)', () => {
    it('finds the active root admins, leaving out a disabled root admin and everyone else', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);
      const marker = `admins${Date.now().toString(36)}`;
      const active = await createTestUser({ lastName: marker });
      const disabled = await createTestUser({ lastName: marker });
      const member = await createTestUser({ lastName: marker });
      await prisma.user.update({ where: { id: active.user.id }, data: { isRootAdmin: true } });
      await prisma.user.update({ where: { id: disabled.user.id }, data: { isRootAdmin: true, status: 'INACTIVE' } });

      const ids = (await repo.findActiveRootAdmins()).map((user) => user.id);

      expect(ids).toContain(active.user.id);
      expect(ids).not.toContain(disabled.user.id);
      expect(ids).not.toContain(member.user.id);
    });
  });

  describe('UserRepository.findActiveByLeague — the scoped peer read (A4 + A6)', () => {
    it('returns only users sharing the given league', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);

      const insider = await createTestUser({ lastName: 'Insider' });
      const peer = await createTestUser({ lastName: 'Peer' });
      const outsider = await createTestUser({ lastName: 'Outsider' });

      const league = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}A1`, 'Scoped Read League');
      const otherLeague = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}A2`, 'Other League');

      for (const userId of [insider.user.id, peer.user.id]) {
        await prisma.leagueMembership.create({
          data: {
            leagueId: league.id,
            userId,
            role: LeagueRole.MEMBER,
            status: LeagueMembershipStatus.ACTIVE,
          },
        });
      }
      await prisma.leagueMembership.create({
        data: {
          leagueId: otherLeague.id,
          userId: outsider.user.id,
          role: LeagueRole.MEMBER,
          status: LeagueMembershipStatus.ACTIVE,
        },
      });

      const users = await repo.findActiveByLeague(league.id);
      const ids = users.map((user) => user.id);

      expect(ids).toContain(insider.user.id);
      expect(ids).toContain(peer.user.id);
      // This is the scoping guarantee A6 depends on.
      expect(ids).not.toContain(outsider.user.id);
    });

    it('carries the fields a member roster needs', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);
      const member = await createTestUser({ firstName: 'Roster', lastName: 'Member' });
      const league = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}A3`, 'Roster League');
      await prisma.leagueMembership.create({
        data: {
          leagueId: league.id,
          userId: member.user.id,
          role: LeagueRole.MEMBER,
          status: LeagueMembershipStatus.ACTIVE,
        },
      });

      const [user] = await repo.findActiveByLeague(league.id);

      expect(user).toMatchObject({
        id: member.user.id,
        email: member.user.email,
        firstName: 'Roster',
        lastName: 'Member',
      });
    });

    it('leaves out a member removed from the league, whose membership is INACTIVE, keeping the active one (#1182)', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);
      const former = await createTestUser({ lastName: 'Former' });
      const current = await createTestUser({ lastName: 'Current' });
      const league = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}A4`, 'Inactive Membership League');
      for (const [userId, status] of [
        [former.user.id, LeagueMembershipStatus.INACTIVE],
        [current.user.id, LeagueMembershipStatus.ACTIVE],
      ] as const) {
        await prisma.leagueMembership.create({ data: { leagueId: league.id, userId, role: LeagueRole.MEMBER, status } });
      }

      const users = await repo.findActiveByLeague(league.id);

      expect(users.map((user) => user.id)).toEqual([current.user.id]);
    });
  });

  // #202 step 3.3 — the identifier lookup that was written out by hand FOUR times: login,
  // the registration collision check, and the two near-identical availability checks in
  // `account/service.ts`.
  describe('UserRepository.findByIdentifier', () => {
    it('resolves the same user by either email or username', async () => {
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);
      const marker = `ident${Date.now().toString(36)}`;
      const created = await createTestUser({ email: `${marker}@integration.test` });

      const byEmail = await repo.findByIdentifier(created.user.email);
      const byUsername = await repo.findByIdentifier(created.user.username);

      expect(byEmail?.id).toBe(created.user.id);
      expect(byUsername?.id).toBe(created.user.id);
    });

    it('finds a user whose USERNAME matches a string offered as an email, and vice versa', async () => {
      // This cross-column match is the whole point. Login accepts either, so a username
      // colliding with somebody else's email is just as unusable as a duplicate username —
      // which is why the availability check is one question, not two.
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);
      const marker = `cross${Date.now().toString(36)}`;
      const created = await createTestUser({ email: `${marker}@integration.test` });
      await prisma.user.update({
        where: { id: created.user.id },
        data: { username: `${marker}-name@integration.test` },
      });

      const found = await repo.findByIdentifier(`${marker}-name@integration.test`);

      expect(found?.id).toBe(created.user.id);
    });

    it.each([
      ['the email holder was created first', 'email-first'],
      ['the username holder was created first', 'username-first'],
    ] as const)('returns the account whose EMAIL the identifier is, not the one whose username it is, when %s', async (_order, order) => {
      // Both orders, so the answer can't come from the order Postgres happens to return rows in.
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);
      const shared = `both${order}${Date.now().toString(36)}@integration.test`;
      const createEmailHolder = () => createTestUser({ email: shared, username: `email-holder-${shared}` });
      const createUsernameHolder = () => createTestUser({ username: shared });
      const [first, second] = order === 'email-first'
        ? [createEmailHolder, createUsernameHolder]
        : [createUsernameHolder, createEmailHolder];
      const firstCreated = await first();
      const secondCreated = await second();
      const emailHolder = order === 'email-first' ? firstCreated : secondCreated;

      await expect(repo.findByIdentifier(shared)).resolves.toMatchObject({ id: emailHolder.user.id });
    });

    it('returns null for an identifier nobody holds', async () => {
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);

      await expect(repo.findByIdentifier(`nobody-${Date.now()}@integration.test`))
        .resolves.toBeNull();
    });
  });

  describe('UserRepository.findHolderOtherThan', () => {
    it("finds another account holding the identifier in either column, even when the subject's own row matches too", async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);
      const shared = `held${Date.now().toString(36)}@integration.test`;
      const subject = await createTestUser();
      const other = await createTestUser();
      await prisma.user.update({ where: { id: subject.user.id }, data: { username: shared } });
      await prisma.user.update({ where: { id: other.user.id }, data: { email: shared } });

      await expect(repo.findHolderOtherThan(shared, subject.user.id)).resolves.toMatchObject({ id: other.user.id });
      await expect(repo.findHolderOtherThan(subject.user.email, subject.user.id)).resolves.toBeNull();
    });
  });

  // #2474 — the last-root-admin rule's lock answers the active root admins it locked.
  describe('UserRepository.lockActiveRootAdmins', () => {
    it('answers every active root admin, in id order, and no plain user or inactive root admin', async () => {
      const prisma = getPrisma();
      const plain = await createTestUser({ lastName: 'NotAnAdmin' });
      const active = await createTestUser({ lastName: 'AnAdmin', isRootAdmin: true });
      const inactive = await createTestUser({ lastName: 'InactiveAdmin', isRootAdmin: true });
      await prisma.user.update({ where: { id: inactive.user.id }, data: { status: 'INACTIVE' } });

      const locked = await asWriteRoute(() => eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']).lockActiveRootAdmins());

      expect(locked).toContain(active.user.id);
      expect(locked).not.toContain(plain.user.id);
      expect(locked).not.toContain(inactive.user.id);
      expect(locked).toEqual([...locked].sort());
      expect(locked).toHaveLength(await prisma.user.count({ where: { isRootAdmin: true, status: 'ACTIVE' } }));
    });
  });

  describe('UserRepository profile, preference and role writes (#3023)', () => {
    it('editProfile writes the address and names, keeps the username when none is given, and leaves preferences and the role alone', async () => {
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);
      const created = await createTestUser({ firstName: 'Before', lastName: 'Change' });
      await repo.setPreferences(created.user.id, { timezone: 'America/Chicago' });

      const updated = await repo.editProfile(created.user.id, { email: created.user.email, firstName: 'After', lastName: 'Changed' });

      expect(updated).toMatchObject({ firstName: 'After', lastName: 'Changed', email: created.user.email, username: created.user.username, timezone: 'America/Chicago' });
      expect(updated.isRootAdmin).toBe(created.user.isRootAdmin);
    });

    it('setRootAdmin gives and takes the role and writes nothing else', async () => {
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);
      const created = await createTestUser({ firstName: 'Role', lastName: 'Holder' });

      await expect(repo.setRootAdmin(created.user.id, true)).resolves.toMatchObject({ isRootAdmin: true, firstName: 'Role' });
      await expect(repo.setRootAdmin(created.user.id, false)).resolves.toMatchObject({ isRootAdmin: false, firstName: 'Role' });
    });

    it('CLEARS a nullable preference passed as null, and leaves one passed as undefined', async () => {
      // This is the case `UserPreferencesWrite` exists for. Under `Partial<User>` the optional
      // preferences are `string | undefined`, so "clear my timezone" was inexpressible — and
      // mapping a null through the enum Record returns undefined, which Prisma reads as "no
      // change", so a clear would have silently done nothing.
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);
      const created = await createTestUser({ lastName: 'Preferences' });

      const set = await repo.setPreferences(created.user.id, {
        timezone: 'America/New_York',
        locale: 'en-US',
        timeFormat: TimeFormat.TWELVE_HOUR,
        colorScheme: ColorScheme.DARK,
      });
      expect(set).toMatchObject({
        timezone: 'America/New_York',
        locale: 'en-US',
        timeFormat: TimeFormat.TWELVE_HOUR,
        colorScheme: ColorScheme.DARK,
      });

      const cleared = await repo.setPreferences(created.user.id, {
        timezone: null,
        timeFormat: null,
        colorScheme: null,
      });

      expect(cleared.timezone).toBeUndefined();
      expect(cleared.timeFormat).toBeUndefined();
      expect(cleared.colorScheme).toBeUndefined();
      // Not named in the update, so untouched.
      expect(cleared.locale).toBe('en-US');
    });

    it('never returns a password hash on the edited user', async () => {
      const repo = eachCallAsWriteRoute(new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['setPreferences', 'setRootAdmin', 'editProfile']);
      const created = await createTestUser({ lastName: 'Hashless', password: 'TestPass123' });

      const updated = await repo.editProfile(created.user.id, { email: created.user.email, firstName: 'Still', lastName: 'Hashless' });

      expect(updated).not.toHaveProperty('passwordHash');
    });
  });

  describe('LeagueRepository.findByUser — the scoped league read (A2)', () => {
    it('[every-league] returns only leagues the user is a member of, newest first, two made at once in id order', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['inactivate', 'replaceCupSettings', 'replaceDetails', 'create']);
      const member = await createTestUser({ lastName: 'LeagueMember' });

      const mine = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}B1`, 'Mine');
      const alsoMine = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}B2`, 'Also Mine');
      const notMine = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}B3`, 'Not Mine');

      for (const leagueId of [mine.id, alsoMine.id]) {
        await prisma.leagueMembership.create({
          data: {
            leagueId,
            userId: member.user.id,
            role: LeagueRole.MEMBER,
            status: LeagueMembershipStatus.ACTIVE,
          },
        });
      }

      const newest = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}B9`, 'Newest');
      await prisma.leagueMembership.create({
        data: { leagueId: newest.id, userId: member.user.id, role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE },
      });
      // Mine and Also Mine made at the same moment, Newest a day later: the list is newest first, a tie in id order.
      const made = new Date('2026-06-01T12:00:00.000Z');
      await prisma.league.updateMany({ where: { id: { in: [mine.id, alsoMine.id] } }, data: { createdAt: made } });
      await prisma.league.update({ where: { id: newest.id }, data: { createdAt: new Date(made.getTime() + 86_400_000) } });

      const leagues = await repo.findByUser(member.user.id);

      expect(leagues.map((league) => league.id)).toEqual([newest.id, ...[mine.id, alsoMine.id].sort()]);
      expect(leagues.map((league) => league.id)).not.toContain(notMine.id);
    });

    it('returns an empty list for a user with no memberships', async () => {
      const repo = eachCallAsWriteRoute(new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['inactivate', 'replaceCupSettings', 'replaceDetails', 'create']);
      const loner = await createTestUser({ lastName: 'Loner' });

      expect(await repo.findByUser(loner.user.id)).toEqual([]);
    });

    it('omits a league the user was removed from, so a removed member no longer sees it in their leagues', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['inactivate', 'replaceCupSettings', 'replaceDetails', 'create']);
      const former = await createTestUser({ lastName: 'FormerMember' });

      const current = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}B4`, 'Current');
      const left = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}B5`, 'Left');
      for (const [leagueId, status] of [
        [current.id, LeagueMembershipStatus.ACTIVE],
        [left.id, LeagueMembershipStatus.INACTIVE],
      ] as const) {
        await prisma.leagueMembership.create({
          data: { leagueId, userId: former.user.id, role: LeagueRole.MEMBER, status },
        });
      }

      const ids = (await repo.findByUser(former.user.id)).map((league) => league.id);

      expect(ids).toEqual([current.id]);
    });

  });

  // #202 — new in step 3.3, backing the admin league list. Asserted against a real
  // database because it is a grouped query: the FAPI suite proves the league list still
  // responds, but asserts nothing about the counts themselves.
  describe('LeagueRepository Hall of Lame setting (#873)', () => {
    it('shows the Hall of Lame on a new league, and stores it hidden and shown again', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['inactivate', 'replaceCupSettings', 'replaceDetails', 'create']);
      const league = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}H1`, 'Lame');

      expect((await repo.findById(league.id))?.hallOfLameVisible).toBe(true);
      const cupSettings = {
        cupName: league.cupName,
        platformPointsProfileId: league.platformPointsProfileId,
        platformChampionshipProfileId: league.platformChampionshipProfileId,
      };
      const replace = (hallOfLameVisible: boolean) => repo.replaceCupSettings(league.id, { ...cupSettings, hallOfLameVisible });
      expect((await replace(false)).hallOfLameVisible).toBe(false);
      expect((await repo.findById(league.id))?.hallOfLameVisible).toBe(false);
      expect((await replace(true)).hallOfLameVisible).toBe(true);
    });
  });

  describe('LeagueRepository.replaceDetails keeps the league code', () => {
    it('leaves the league web address as created when the details given carry a league code', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['inactivate', 'replaceCupSettings', 'replaceDetails', 'create']);
      const league = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}K1`, 'Kept Code');
      const details = { name: 'Renamed', description: league.description, iconKey: league.iconKey, leagueCode: `${LEAGUE_CODE_PREFIX}K2` };

      const updated = await repo.replaceDetails(league.id, details);

      expect(updated.name).toBe('Renamed');
      expect(updated.leagueCode).toBe(`${LEAGUE_CODE_PREFIX}K1`);
      expect((await repo.findById(league.id))?.leagueCode).toBe(`${LEAGUE_CODE_PREFIX}K1`);
    });
  });

  describe('LeagueMembershipRepository.countActiveByLeagues', () => {
    it('counts active members per league and omits leagues with none', async () => {
      const prisma = getPrisma();
      const repo = new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));

      const busy = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}D1`, 'Busy');
      const quiet = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}D2`, 'Quiet');

      const [a, b, c] = await Promise.all([
        createTestUser({ lastName: 'CountA' }),
        createTestUser({ lastName: 'CountB' }),
        createTestUser({ lastName: 'CountC' }),
      ]);

      for (const user of [a, b]) {
        await prisma.leagueMembership.create({
          data: {
            leagueId: busy.id,
            userId: user.user.id,
            role: LeagueRole.MEMBER,
            status: LeagueMembershipStatus.ACTIVE,
          },
        });
      }
      // Inactive membership must NOT be counted.
      await prisma.leagueMembership.create({
        data: {
          leagueId: busy.id,
          userId: c.user.id,
          role: LeagueRole.MEMBER,
          status: LeagueMembershipStatus.INACTIVE,
        },
      });

      const counts = await repo.countActiveByLeagues([busy.id, quiet.id]);

      expect(counts.get(busy.id)).toBe(2);
      // Absent rather than present with 0 — the caller defaults it.
      expect(counts.has(quiet.id)).toBe(false);
    });

    it('returns an empty map for no league ids, without querying', async () => {
      const repo = new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));

      await expect(repo.countActiveByLeagues([])).resolves.toEqual(new Map());
    });
  });

  describe('LeagueMembershipRepository.findActiveJoinedSince (#903)', () => {
    it("finds every league's active memberships joined at or after the time, in the order they joined, leaving out earlier and inactive ones", async () => {
      const prisma = getPrisma();
      const repo = new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));
      const first = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}J1`, 'Joins One');
      const second = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}J2`, 'Joins Two');
      const [early, late, left, before] = await Promise.all([
        createTestUser({ lastName: 'JoinEarly' }),
        createTestUser({ lastName: 'JoinLate' }),
        createTestUser({ lastName: 'JoinLeft' }),
        createTestUser({ lastName: 'JoinBefore' }),
      ]);
      // Far in the future, so no other test's memberships fall in the window.
      const since = new Date('2099-03-01T00:00:00.000Z');
      const rows = [
        { leagueId: second.id, userId: late.user.id, joinedAt: new Date('2099-03-01T12:00:00.000Z'), status: LeagueMembershipStatus.ACTIVE },
        { leagueId: first.id, userId: early.user.id, joinedAt: since, status: LeagueMembershipStatus.ACTIVE },
        { leagueId: first.id, userId: left.user.id, joinedAt: new Date('2099-03-01T06:00:00.000Z'), status: LeagueMembershipStatus.INACTIVE },
        { leagueId: first.id, userId: before.user.id, joinedAt: new Date('2099-02-28T23:59:59.000Z'), status: LeagueMembershipStatus.ACTIVE },
      ];
      for (const row of rows) {
        await prisma.leagueMembership.create({ data: { ...row, role: LeagueRole.MEMBER } });
      }

      const found = await repo.findActiveJoinedSince(since);

      expect(found.map((membership) => [membership.leagueId, membership.userId])).toEqual([
        [first.id, early.user.id],
        [second.id, late.user.id],
      ]);
    });
  });

  describe('LeagueRepository.findPage (#1313, #2825)', () => {
    it('[first-page] [after-league] finds the leagues, active or not, a page at a time in id order', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['inactivate', 'replaceCupSettings', 'replaceDetails', 'create']);
      const marker = `Sweep${Date.now().toString(36)}`;
      const active = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}C4`, `${marker} Active`, true);
      const inactive = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}C5`, `${marker} Inactive`, false);

      const ids = (await repo.findPage(null, 100_000)).map((league) => league.id);

      expect(ids).toEqual(expect.arrayContaining([active.id, inactive.id]));
      expect(ids).toEqual([...ids].sort());
      expect(await repo.findPage(null, 1)).toHaveLength(1);
      const after = (await repo.findPage(active.id, 100_000)).map((league) => league.id);
      expect(after).not.toContain(active.id);
      expect(after.every((id) => id > active.id)).toBe(true);
    });
  });

  describe('LeagueRepository.create — the plan (#944)', () => {
    it('starts a new league on a Premium gift that runs about six months from its creation', async () => {
      const repo = eachCallAsWriteRoute(new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['inactivate', 'replaceCupSettings', 'replaceDetails', 'create']);

      const league = await repo.create({
        leagueCode: `${LEAGUE_CODE_PREFIX}P1`, name: 'Plan Default', iconKey: LeagueIconKey.TROPHY, cupName: 'Plan Default Cup',
      });

      const fiveMonthsOut = Date.now() + 150 * 24 * 60 * 60 * 1000;
      const sevenMonthsOut = Date.now() + 215 * 24 * 60 * 60 * 1000;
      expect(league.plan).toBe(LeaguePlan.PREMIUM);
      expect((await repo.findById(league.id))?.plan).toBe(LeaguePlan.PREMIUM);
      expect(league.planRenewsAt.getTime()).toBeGreaterThan(fiveMonthsOut);
      expect(league.planRenewsAt.getTime()).toBeLessThan(sevenMonthsOut);
    });
  });

  describe('LeagueMembershipRepository.findByUser', () => {
    it('lists a user\'s ACTIVE memberships, most recently joined first', async () => {
      const prisma = getPrisma();
      const repo = new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));
      const { user } = await createTestUser({ lastName: 'Joiner' });
      const [older, newer, left] = await Promise.all([
        createLeague(prisma, `${LEAGUE_CODE_PREFIX}E1`, 'Joined First'),
        createLeague(prisma, `${LEAGUE_CODE_PREFIX}E2`, 'Joined Second'),
        createLeague(prisma, `${LEAGUE_CODE_PREFIX}E3`, 'Left'),
      ]);
      const join = (leagueId: string, joinedAt: string, status: LeagueMembershipStatus) => prisma.leagueMembership.create({
        data: { leagueId, userId: user.id, role: LeagueRole.MEMBER, status, joinedAt: new Date(joinedAt) },
      });
      await join(older.id, '2026-01-01T00:00:00.000Z', LeagueMembershipStatus.ACTIVE);
      await join(newer.id, '2026-02-01T00:00:00.000Z', LeagueMembershipStatus.ACTIVE);
      await join(left.id, '2026-03-01T00:00:00.000Z', LeagueMembershipStatus.INACTIVE);

      const memberships = await repo.findByUser(user.id);

      expect(memberships.map((membership) => membership.leagueId)).toEqual([newer.id, older.id]);
    });
  });

  describe('LeagueInvitationRepository reads', () => {
    it('reads an invitation by id, null for an unknown id, and lists a league\'s invitations newest first', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaLeagueInvitationRepository(getAppPrisma()), ['createMany']);
      const { user } = await createTestUser({ lastName: 'Inviter' });
      const [league, otherLeague] = await Promise.all([
        createLeague(prisma, `${LEAGUE_CODE_PREFIX}F1`, 'Inviting'),
        createLeague(prisma, `${LEAGUE_CODE_PREFIX}F2`, 'Elsewhere'),
      ]);
      const invite = (leagueId: string, code: string, createdAt: string) => prisma.leagueInvitation.create({
        data: { leagueId, inviteCode: `${LEAGUE_CODE_PREFIX}-${code}-${Date.now()}`, invitedBy: user.id, createdAt: new Date(createdAt) },
      });
      const first = await invite(league.id, 'first', '2026-01-01T00:00:00.000Z');
      const second = await invite(league.id, 'second', '2026-01-02T00:00:00.000Z');
      await invite(otherLeague.id, 'other', '2026-01-03T00:00:00.000Z');

      await expect(repo.findById(first.id)).resolves.toEqual(expect.objectContaining({ id: first.id, leagueId: league.id }));
      await expect(repo.findById('00000000-0000-0000-0000-000000000000')).resolves.toBeNull();
      expect((await repo.findOutstandingByLeague(league.id)).map((row) => row.id)).toEqual([second.id, first.id]);
    });

    it('lists every pending invite as outstanding, email or link and past its expiry or not, leaving out accepted and revoked ones', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaLeagueInvitationRepository(getAppPrisma()), ['createMany']);
      const { user } = await createTestUser({ lastName: 'OutstandingInviter' });
      const league = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}F3`, 'Outstanding');
      let day = 0;
      const pastExpiry = new Date(Date.UTC(2026, 0, 1));
      const invite = (inviteType: InviteType, status: InvitationStatus, expiresAt?: Date) => {
        day += 1;
        return prisma.leagueInvitation.create({
          data: {
            leagueId: league.id,
            inviteCode: `${LEAGUE_CODE_PREFIX}-${inviteType}-${status}-${Date.now()}-${day}`,
            invitedBy: user.id,
            inviteType,
            status,
            expiresAt: expiresAt ?? null,
            createdAt: new Date(Date.UTC(2026, 0, day)),
          },
        });
      };
      const pendingEmail = await invite(InviteType.EMAIL, InvitationStatus.PENDING);
      await invite(InviteType.EMAIL, InvitationStatus.ACCEPTED);
      const pendingLink = await invite(InviteType.LINK, InvitationStatus.PENDING);
      await invite(InviteType.EMAIL, InvitationStatus.REVOKED);
      const lateEmail = await invite(InviteType.EMAIL, InvitationStatus.PENDING, pastExpiry);
      const lateLink = await invite(InviteType.LINK, InvitationStatus.PENDING, pastExpiry);

      const outstanding = await repo.findOutstandingByLeague(league.id);

      expect(outstanding.map((row) => row.id)).toEqual([lateLink.id, lateEmail.id, pendingLink.id, pendingEmail.id]);
    });

    it('finds the league\'s pending invitations to any of the addresses in one read, leaving out accepted ones, other addresses and other leagues (#1173)', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaLeagueInvitationRepository(getAppPrisma()), ['createMany']);
      const { user } = await createTestUser({ lastName: 'PendingInviter' });
      const [league, otherLeague] = await Promise.all([
        createLeague(prisma, `${LEAGUE_CODE_PREFIX}F4`, 'Pending'),
        createLeague(prisma, `${LEAGUE_CODE_PREFIX}F5`, 'Pending elsewhere'),
      ]);
      const invite = (leagueId: string, email: string, status: InvitationStatus) => prisma.leagueInvitation.create({
        data: { leagueId, email, status, inviteType: InviteType.EMAIL, inviteCode: `${LEAGUE_CODE_PREFIX}-${email}-${leagueId}-${Date.now()}`, invitedBy: user.id },
      });
      const pending = await invite(league.id, 'pending@integration.test', InvitationStatus.PENDING);
      await invite(league.id, 'accepted@integration.test', InvitationStatus.ACCEPTED);
      await invite(league.id, 'not-asked@integration.test', InvitationStatus.PENDING);
      await invite(otherLeague.id, 'elsewhere@integration.test', InvitationStatus.PENDING);

      const { result, statements } = await recordStatements(() => repo.findPendingByEmails(league.id, [
        'pending@integration.test', 'accepted@integration.test', 'elsewhere@integration.test',
      ]));

      expect(result.map((row) => row.id)).toEqual([pending.id]);
      expect(statements).toHaveLength(1);
      await expect(repo.findPendingByEmails(league.id, [])).resolves.toEqual([]);
    });

    it('creates several invitations in one write under the ids given, answering each in the order given', async () => {
      const prisma = getPrisma();
      const repo = eachCallAsWriteRoute(new PrismaLeagueInvitationRepository(getAppPrisma()), ['createMany']);
      const { user } = await createTestUser({ lastName: 'BatchInviter' });
      const league = await createLeague(prisma, `${LEAGUE_CODE_PREFIX}F6`, 'Batch');
      const expiresAt = new Date('2026-11-06T00:00:00.000Z');
      const invitation = (email: string) => ({
        id: randomUUID(),
        leagueId: league.id,
        email,
        inviteCode: `${LEAGUE_CODE_PREFIX}-${email}-${Date.now()}`,
        inviteType: InviteType.EMAIL,
        status: InvitationStatus.PENDING,
        maxUses: 1,
        currentUses: 0,
        invitedBy: user.id,
        expiresAt,
      });

      const given = [invitation('zed@integration.test'), invitation('amy@integration.test'), invitation('kim@integration.test')];
      const { result, statements } = await recordStatements(() => repo.createMany(given));

      expect(result.map((row) => row.id)).toEqual(given.map((row) => row.id));
      expect(result.map((row) => [row.email, row.status, row.expiresAt])).toEqual([
        ['zed@integration.test', InvitationStatus.PENDING, expiresAt],
        ['amy@integration.test', InvitationStatus.PENDING, expiresAt],
        ['kim@integration.test', InvitationStatus.PENDING, expiresAt],
      ]);
      expect(statements.filter(({ sql }) => sql.startsWith('INSERT'))).toHaveLength(1);
      await expect(prisma.leagueInvitation.count({ where: { leagueId: league.id } })).resolves.toBe(3);
      await expect(repo.createMany([])).resolves.toEqual([]);
    });
  });
});
