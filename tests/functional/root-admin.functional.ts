import { BALLDONTLIE_TEST_PROVIDER_ID } from '../support/balldontlie-provider-rows';
import { randomUUID } from 'node:crypto';
import { LeagueStatus, ContestType, ProviderCode } from '@poolmaster/shared/domain';
import {
  deleteUser,
  setUserStatus,
  getIngestionSchedule,
  getProviderSyncRun,
  submitEventSync,
  listContestConfigTemplates,
  listContestConfigTemplateChoices,
  resetUserPassword,
  getUser,
  updateUserProfile,
  updateContestConfigTemplate,
  updateIngestionSchedule,
  deleteLeague,
  inactivateLeague,
  listCustomerLeagues,
  listCustomerUsers,
  loginUser,
  registerUser,
} from '@poolmaster/contract/sdk';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin } from './builders';
import {
  cleanupFunctionalData,
  createFunctionalEmail,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
  getSdkClient,
} from './setup';
import { restoreTemplateRules } from '../support/rules-configuration';

afterEach(async () => {
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

/**
 * Promotes a user AND re-issues their session.
 *
 * #202 step 3.4 — the user routes take the actor from the authenticated request, so
 * `isRootAdmin` comes off the access-token claim. A promotion written straight to the database
 * therefore does not take effect until the next token is issued. That is the real contract of
 * `/api/v1/users/*`, and it is a change: the old `/api/v1/admin/*` prefix sat behind
 * `adminAuth`, which re-read the user row on every request (#195), so a mid-session promotion
 * appeared to take effect immediately.
 *
 * The context is mutated in place so the existing call sites keep using `user.client`.
 */
describe('SDK Functional: Root Admin', () => {
  it('rejects non-root-admin users from root-admin SDK flows', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Root Admin Denial User',
    });

    const response = await listCustomerUsers({
      throwOnError: false,
      client: user.client,
    });

    expectFunctionalError(response, {
      status: 403,
      code: 'ROOT_ADMIN_ACCESS_REQUIRED',
    });

    const providerResponse = await getProviderSyncRun({
      throwOnError: false,
      client: user.client,
      path: { syncRunId: randomUUID() },
    });

    expectFunctionalError(providerResponse, {
      status: 403,
      code: 'ROOT_ADMIN_ACCESS_REQUIRED',
    });

    const leagueResponse = await listCustomerLeagues({
      throwOnError: false,
      client: user.client,
    });

    expectFunctionalError(leagueResponse, {
      status: 403,
      code: 'ROOT_ADMIN_ACCESS_REQUIRED',
    });

    const prepareSyncResponse = await submitEventSync({
      throwOnError: false,
      client: user.client,
      path: { eventId: randomUUID() },
      body: { kinds: ['SCORES'] },
    });

    expectFunctionalError(prepareSyncResponse, {
      status: 403,
      code: 'ROOT_ADMIN_ACCESS_REQUIRED',
    });

    const roleResponse = await updateUserProfile({
      throwOnError: false,
      client: user.client,
      path: {
        userId: user.userId,
      },
      body: {
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        isRootAdmin: true,
      },
    });

    expectFunctionalError(roleResponse, {
      status: 403,
      code: 'ROOT_ADMIN_ACCESS_REQUIRED',
    });
  });

  it('pool-master-rop.68.1.2 allows a promoted root-admin user to read root-admin service data', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Root Admin Service User',
    });
    await promoteToRootAdmin(user);

    const usersResponse = await listCustomerUsers({
      client: user.client,
    });
    expect(usersResponse.data.users.some((item) => item.id === user.userId)).toBe(true);

    const detailResponse = await getUser({
      client: user.client,
      path: {
        userId: user.userId,
      },
    });
    // #202 step 3.4 — `{ user }`, the same envelope getCurrentUser uses, and no
    // `viewerAuthority` block (A8).
    expect(detailResponse.data.user.id).toBe(user.userId);
    expect(detailResponse.data.user.email).toBe(user.email);
  });

  it('returns stable not-found codes for root-admin user detail reads', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Root Admin Detail User',
    });
    await promoteToRootAdmin(user);

    const response = await getUser({
      throwOnError: false,
      client: user.client,
      path: {
        userId: '00000000-0000-0000-0000-000000000000',
      },
    });

    expectFunctionalError(response, {
      status: 404,
      code: 'USER_NOT_FOUND',
    });
  });

  it('allows a root admin to promote and demote another user, and demotion revokes their sessions', async () => {
    const rootAdmin = await buildRegisteredUser({
      displayName: 'Root Admin Role Manager',
    });
    await promoteToRootAdmin(rootAdmin);

    const targetUser = await buildRegisteredUser({
      displayName: 'Root Admin Role Target',
    });

    const asSaved = { email: targetUser.email, firstName: targetUser.firstName, lastName: targetUser.lastName };
    const promoteResponse = await updateUserProfile({
      client: rootAdmin.client,
      path: {
        userId: targetUser.userId,
      },
      body: { ...asSaved, isRootAdmin: true },
    });

    expect(promoteResponse.data.user.isRootAdmin).toBe(true);
    await expect(
      getFunctionalPrisma().user.findUniqueOrThrow({
        where: { id: targetUser.userId },
      }),
    ).resolves.toMatchObject({
      isRootAdmin: true,
    });

    const demoteResponse = await updateUserProfile({
      client: rootAdmin.client,
      path: {
        userId: targetUser.userId,
      },
      body: { ...asSaved, isRootAdmin: false },
    });

    expect(demoteResponse.data.user.isRootAdmin).toBe(false);
    await expect(
      getFunctionalPrisma().user.findUniqueOrThrow({
        where: { id: targetUser.userId },
      }),
    ).resolves.toMatchObject({
      isRootAdmin: false,
    });

    const refreshTokens = await getFunctionalPrisma().refreshToken.findMany({
      where: { userId: targetUser.userId },
      select: { revokedAt: true },
    });
    expect(refreshTokens.length).toBeGreaterThan(0);
    expect(refreshTokens.every((token) => token.revokedAt instanceof Date)).toBe(true);
  });

  it('allows a root admin to send another user a password reset link that leaves their password standing, suspend and restore the account, and delete it once inactive', async () => {
    const rootAdmin = await buildRegisteredUser({
      displayName: 'Root Admin Password Reset',
    });
    await promoteToRootAdmin(rootAdmin);

    const targetUser = await buildRegisteredUser({
      displayName: 'Root Admin Password Target',
      password: 'OriginalPass123!',
    });

    const resetResponse = await resetUserPassword({
      client: rootAdmin.client,
      path: {
        userId: targetUser.userId,
      },
    });

    // #849: the reset emails the person a link; their password stands until they use it.
    expect(resetResponse.data.outcome).toBe('SENT');

    const reloginResponse = await loginUser({
      client: getSdkClient(),
      body: {
        identifier: targetUser.username,
        password: 'OriginalPass123!',
      },
    });
    expect(reloginResponse.data.user.id).toBe(targetUser.userId);

    // #2415 — a root admin sets another account's status: suspended refuses its sign-in, and
    // back to Active restores it.
    const suspendResponse = await setUserStatus({
      throwOnError: false,
      client: rootAdmin.client,
      path: { userId: targetUser.userId },
      body: { status: 'SUSPENDED' },
    });
    expect(suspendResponse.response?.status).toBe(200);
    expect(suspendResponse.data?.user.status).toBe('SUSPENDED');
    const suspendedLogin = await loginUser({
      throwOnError: false,
      client: getSdkClient(),
      body: { identifier: targetUser.username, password: 'OriginalPass123!' },
    });
    expect(suspendedLogin.response?.status).toBe(403);

    const activeResponse = await setUserStatus({
      throwOnError: false,
      client: rootAdmin.client,
      path: { userId: targetUser.userId },
      body: { status: 'ACTIVE' },
    });
    expect(activeResponse.response?.status).toBe(200);
    expect(activeResponse.data?.user.status).toBe('ACTIVE');

    const inactiveResponse = await setUserStatus({
      client: rootAdmin.client,
      path: { userId: targetUser.userId },
      body: { status: 'INACTIVE' },
    });
    expect(inactiveResponse.data.user.status).toBe('INACTIVE');

    const deleteResponse = await deleteUser({
      client: rootAdmin.client,
      path: {
        userId: targetUser.userId,
      },
      body: {
        email: targetUser.email,
      },
    });

    expect(deleteResponse.data.success).toBe(true);
    await expect(
      getFunctionalPrisma().user.findUnique({
        where: { id: targetUser.userId },
      }),
    ).resolves.toBeNull();
  });

  it('allows a promoted root-admin user to inspect persisted provider sync run history', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Root Admin Sync History User',
    });
    await promoteToRootAdmin(user);
    // Every run is keyed to a Provider row (#2040), so this test's runs are told apart by a window of their own.
    const providerId = BALLDONTLIE_TEST_PROVIDER_ID;
    const submittedAt = new Date(Date.UTC(2001, 0, 1) + Math.floor(Math.random() * 365 * 24 * 3_600_000));
    const completedRunId = randomUUID();
    // A run's sport is its sport league's (#2042), so the runs go on the seeded PGA TOUR.
    const { id: sportLeagueId } = await getFunctionalPrisma().sportLeague.findFirstOrThrow({ where: { sport: { sport: 'GOLF' }, urlSegment: 'pga' }, select: { id: true } });

    await getFunctionalPrisma().providerSyncRun.createMany({
      data: [
        {
          kind: 'SCORES',
          trigger: 'SCHEDULE',
          id: completedRunId,
          providerId,
          sportLeagueId,
          createdAt: submittedAt,
          status: 'COMPLETED',
          startedAt: new Date('2026-04-09T10:00:00.000Z'),
          completedAt: new Date('2026-04-09T10:01:00.000Z'),
          changedCount: 2,
          detailsJson: {
            jobPayload: {
              jobType: 'EVENT_PARTICIPANTS_SYNC', providerCode: ProviderCode.BALLDONTLIE, sport: 'GOLF',
              status: 'COMPLETED', recordsProcessed: 2, errors: 0, errorLog: [], warnings: [],
            },
          },
        },
        {
          kind: 'SCORES',
          trigger: 'SCHEDULE',
          id: randomUUID(),
          providerId,
          sportLeagueId,
          createdAt: submittedAt,
          status: 'FAILED',
          startedAt: new Date('2026-04-08T10:00:00.000Z'),
          completedAt: new Date('2026-04-08T10:00:30.000Z'),
          errorMessage: 'Transient timeout.',
          errorCount: 1,
        },
      ],
    });

    // Opening the run reads its outcome and its detailed diagnostics (#1174).
    const runResponse = await getProviderSyncRun({
      throwOnError: false,
      client: user.client,
      path: { syncRunId: completedRunId },
    });
    expect(runResponse.response?.status).toBe(200);
    expect(runResponse.data).toMatchObject({ providerId, providerName: 'BALLDONTLIE', outcomeCode: null, errorMessage: null, changedCount: 2, errorCount: 0 });
    expect(runResponse.data?.details?.jobPayload).toMatchObject({ recordsProcessed: 2 });
    // Runs linked to no event are not the shared cleanup's, so this test's go here.
    await getFunctionalPrisma().providerSyncRun.deleteMany({ where: { providerId, createdAt: submittedAt } });
  });

  it('lets a promoted root-admin user change the live score and event list intervals of the one ingestion schedule', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Root Admin Config User',
    });
    await promoteToRootAdmin(user);

    const ingestionUpdate = await updateIngestionSchedule({
      client: user.client,
      body: {
        SCORES: {
          intervals: { IN_SEASON: { intervalSeconds: 45 } },
        },
      },
    });
    expect(ingestionUpdate.data.SCORES.intervals.IN_SEASON).toEqual({ unit: 'SECONDS', every: 45, everySeconds: 45 });

    const ingestionRead = await getIngestionSchedule({
      client: user.client,
    });
    expect(ingestionRead.data.SCORES.intervals.IN_SEASON).toEqual({ unit: 'SECONDS', every: 45, everySeconds: 45 });

    const eventListUpdate = await updateIngestionSchedule({
      client: user.client,
      body: { EVENTS: { intervals: { OFFSEASON: { intervalMinutes: 720 } } } },
    });
    expect(eventListUpdate.data.EVENTS).toEqual({
      enabled: true,
      intervals: { IN_SEASON: { unit: 'MINUTES', every: 360, everySeconds: 21_600 }, OFFSEASON: { unit: 'MINUTES', every: 720, everySeconds: 43_200 } },
      runs: true,
      switchable: true,
    });
    expect(eventListUpdate.data.SCORES.intervals.IN_SEASON).toEqual({ unit: 'SECONDS', every: 45, everySeconds: 45 });
  });

  it('allows a promoted root-admin user to find, inactivate, and delete a league they do not belong to', async () => {
    const rootAdmin = await buildRegisteredUser({
      displayName: 'Root Admin League User',
    });
    await promoteToRootAdmin(rootAdmin);

    const { league } = await buildLeagueWithCommissioner({
      leagueName: 'Root Admin Search League',
    });

    // #202 — one league list, one inactivate, one delete. These were `adminListLeagues`,
    // `adminInactivateLeague` and `adminDeleteLeague`; the league routes always served root
    // admins, so the duplicates added only an audit entry, and #255 deleted the audit feature.
    const listResponse = await listCustomerLeagues({
      client: rootAdmin.client,
    });

    expect(listResponse.data.leagues.some((item) => item.id === league.id)).toBe(true);

    const inactivateResponse = await inactivateLeague({
      client: rootAdmin.client,
      path: {
        id: league.id,
      },
    });

    expect(inactivateResponse.data.league.id).toBe(league.id);
    expect(inactivateResponse.data.league.status).toBe(LeagueStatus.INACTIVE);

    const deleteResponse = await deleteLeague({
      client: rootAdmin.client,
      path: {
        id: league.id,
      },
      body: {
        leagueCode: league.leagueCode,
      },
    });

    expect(deleteResponse.data.success).toBe(true);
    expect(await getFunctionalPrisma().league.findUnique({ where: { id: league.id } })).toBeNull();
  });


  it('allows a promoted root-admin user to manage persisted contest templates', async () => {
    const user = await buildRegisteredUser({
      displayName: 'Root Admin Contest Template User',
    });
    await promoteToRootAdmin(user);
    const pga = await getFunctionalPrisma().sportLeague.findFirstOrThrow({ where: { name: 'PGA TOUR' } });

    const listResponse = await listContestConfigTemplates({
      client: user.client,
      query: { sportLeagueId: pga.id },
    });

    const template = listResponse.data.templates[0];
    expect(template).toBeDefined();
    if (
      template.configuration.contestType === ContestType.PICK_EM
      || template.configuration.contestType === ContestType.BRACKET
      || template.configuration.contestType === ContestType.SURVIVOR
      || template.configuration.contestType === ContestType.SQUARES
    ) {
      throw new Error('Expected a golf template to be a roster template');
    }
    const rosterConfiguration = template.configuration;
    const originalTemplate = structuredClone(template);

    // #245 / A11 — templates are global: any signed-in user reads them, only a root admin writes.
    const plainUser = await buildRegisteredUser({
      displayName: 'Contest Template Reader',
    });
    const plainListResponse = await listContestConfigTemplates({
      client: plainUser.client,
      query: { sportLeagueId: pga.id },
    });
    expect(plainListResponse.data.templates.map((entry) => entry.id)).toContain(template.id);
    const plainUpdateResponse = await updateContestConfigTemplate({
      throwOnError: false,
      client: plainUser.client,
      path: {
        templateId: template.id,
      },
      body: {
        description: 'A plain user may not write a global template.',
      },
    });
    expect(plainUpdateResponse.response?.status).toBe(403);

    try {
      const updateResponse = await updateContestConfigTemplate({
        client: user.client,
        path: {
          templateId: template.id,
        },
        body: {
          description: 'Updated from functional root-admin coverage.',
          configuration: {
            ...rosterConfiguration,
            countedScores: 5,
          },
        },
      });

      expect(updateResponse.data.template.description).toBe('Updated from functional root-admin coverage.');
      expect(updateResponse.data.template.configuration).toMatchObject({ countedScores: 5 });
    } finally {
      await getFunctionalPrisma().contestConfigTemplate.update({
        where: { id: template.id },
        data: {
          name: originalTemplate.name,
          description: originalTemplate.description,
          sortOrder: originalTemplate.sortOrder,
          isDefault: originalTemplate.isDefault,
          active: originalTemplate.active,
        },
      });
      await restoreTemplateRules(getFunctionalPrisma(), template.id, originalTemplate.configuration);
    }
  });

  it("lists templates by the slot definitions they cover, with no bracket or squares on a week, refuses a bracket on a week or ALL_LISTED across two competitions' slots, and moves a default by unsetting the old one (#2010, #2153)", async () => {
    const user = await buildRegisteredUser({ displayName: 'Root Admin Template Coverage User' });
    await promoteToRootAdmin(user);
    const prisma = getFunctionalPrisma();
    const nfl = await prisma.sportLeague.findFirstOrThrow({ where: { name: 'NFL' } });
    const definition = (slotKind: 'WEEK' | 'FINAL') => prisma.sportLeagueCompetitionSlot.findFirstOrThrow({ where: { sportLeagueId: nfl.id, slotKind }, orderBy: { key: 'asc' } });
    const week = await definition('WEEK');
    const final = await definition('FINAL');
    const templateOf = (templateKey: string) => prisma.contestConfigTemplate.findFirstOrThrow({ where: { sportLeagueId: nfl.id, templateKey } });

    const onWeek = await listContestConfigTemplateChoices({ client: user.client, query: { sportLeagueId: nfl.id, slotDefinitionIds: [week.id] } });
    const keys = onWeek.data.templates.map((template) => template.templateKey);
    expect(keys).toEqual(expect.arrayContaining(['nfl-pick-em-straight-up', 'nfl-survivor']));
    // Squares are played on single postseason games, never on a regular-season week (#2019).
    expect(keys.filter((key) => key.startsWith('nfl-bracket') || key === 'nfl-squares')).toEqual([]);

    const bracket = await templateOf('nfl-bracket-doubling');
    expectFunctionalError(
      await updateContestConfigTemplate({ throwOnError: false, client: user.client, path: { templateId: bracket.id }, body: { slotDefinitionIds: [week.id] } }),
      { status: 422, code: 'CONTEST_CONFIG_TEMPLATE_BRACKET_OUTSIDE_KNOCKOUT' },
    );
    const tiered = await templateOf('nfl-tiered-pick-3');
    expectFunctionalError(
      // A regular-season week and the Super Bowl sit in two competitions, which no contest crosses.
      await updateContestConfigTemplate({ throwOnError: false, client: user.client, path: { templateId: tiered.id }, body: { slotDefinitionIds: [week.id, final.id] } }),
      { status: 422, code: 'CONTEST_CONFIG_TEMPLATE_SPANS_COMPETITIONS' },
    );

    const escalating = await templateOf('nfl-bracket-doubling');
    const oldDefault = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { sportLeagueId: nfl.id, contestType: escalating.contestType, isDefault: true } });
    expect(oldDefault.id).not.toBe(escalating.id);
    try {
      const moved = await updateContestConfigTemplate({ client: user.client, path: { templateId: escalating.id }, body: { isDefault: true } });

      expect(moved.data.template.isDefault).toBe(true);
      expect((await prisma.contestConfigTemplate.findUniqueOrThrow({ where: { id: oldDefault.id } })).isDefault).toBe(false);
    } finally {
      await prisma.contestConfigTemplate.update({ where: { id: escalating.id }, data: { isDefault: false } });
      await prisma.contestConfigTemplate.update({ where: { id: oldDefault.id }, data: { isDefault: true } });
    }
  });

  it('ignores isRootAdmin in registration payloads', async () => {
    const email = createFunctionalEmail('register-root-admin');
    const username = `register-${Date.now().toString(36)}`;

    // `isRootAdmin` is not a registration field. Built apart from the call so the excess
    // property reaches the wire, as a hostile client would send it, without casting the body.
    const body = {
      username,
      email,
      password: 'FuncTest123!',
      firstName: 'Registration',
      lastName: 'Probe',
      isRootAdmin: true,
    };
    const response = await registerUser({
      client: getSdkClient(),
      body,
    });

    expect(response.data.user.isRootAdmin).toBe(false);

    const storedUser = await getFunctionalPrisma().user.findUniqueOrThrow({
      where: { email },
      select: { isRootAdmin: true },
    });
    expect(storedUser.isRootAdmin).toBe(false);
  });
});
