import {
  buildContestEligibleEventTiming,
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import {
  UserResponseSchema,
  AuthResponseSchema,
  ContestConfigTemplateListResponseSchema,
  ContestFinishedYearsResponseSchema,
  ContestResultListResponseSchema,
  FinishedContestListResponseSchema,
  ContestListResponseSchema,
  ContestManagementResponseSchema,
  ContestResponseSchema,
  ContestStatusResponseSchema,
  MyContestEntryListResponseSchema,
  SelectionStateResponseSchema,
  GamePicksResponseSchema,
  GameSideResultDtoSchema,
  PickEmBoardGameDtoSchema,
  SportEventResponseSchema,
  SportEventScheduleResponseSchema,
  SportLeagueSeasonListResponseSchema,
  GenerateInviteLinkResponseSchema,
  ListLeagueInvitationsResponseSchema,
  ResendLeagueInvitationResponseSchema,
  LeagueContextResponseSchema,
  LeagueListResponseSchema,
  LeagueResponseSchema,
  SendLeagueInvitationsResponseSchema,
  SquadListResponseSchema,
  SquadResponseSchema,
  SuccessResponseSchema,
  TokenRefreshResponseSchema,
} from '@poolmaster/shared/dto';
import { registeredSchemas } from '../../../packages/shared/dto/schema-registry';
import { zErrorEnvelope, zUserDeletionResponse } from '@poolmaster/contract/sdk/schemas';
import type {
  ContestConfigTemplateListResponse,
  ContestResponse,
  ErrorEnvelope,
  GenerateInviteLinkResponse,
  LeagueContextResponse,
  SendLeagueInvitationsResponse,
} from '@poolmaster/shared/dto';
import {
  HomeAway,
  PickEmMode,
  ContestType,
  Sport,
} from '@poolmaster/shared/domain';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { freshEventEdition, fixtureSeasonId } from '../../support/event-edition';
import { participantLeagueId, participantLeagueIdForSport } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { makeSlotTiebreaker } from '../../support/slot-tiebreaker-rows';
import { createMatchRow } from '../../support/match-rows';
import { contestTemplateId, coverEvents, entrySlotIdsOfRow, placeEventForTemplate, seasonYearOf } from '../../support/contest-rows';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId, templateRulesConfigurationId } from '../../support/rules-configuration';
import { createSlottedEvent } from '../../support/slotted-events';
import { tierWholeField } from '../../support/event-tier-sets';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('Contract verification (web)', () => {
  it('auth happy-path routes match the shared auth response DTOs', async () => {
    const uniqueSuffix = randomUUID().slice(0, 8);
    const email = `contract-auth-${uniqueSuffix}@integration.test`;
    const username = `contractauth${uniqueSuffix}`;
    const password = 'ContractAuth123!';

    const registerRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.auth.register,
      payload: {
        username,
        email,
        password,
        firstName: 'Contract',
        lastName: 'Auth',
      },
    });

    expect(registerRes.statusCode).toBe(201);
    expect(AuthResponseSchema.safeParse(registerRes.json()).success).toBe(true);

    const sessionCookie = registerRes.headers['set-cookie'];
    const cookieHeader = Array.isArray(sessionCookie)
      ? sessionCookie.map((value) => value.split(';')[0]).join('; ')
      : sessionCookie?.split(';')[0] ?? '';

    const meRes = await getApp().inject({
      method: 'GET',
      url: API_ROUTES.users.detail('me'),
      headers: {
        cookie: cookieHeader,
      },
    });

    expect(meRes.statusCode).toBe(200);
    expect(UserResponseSchema.safeParse(meRes.json()).success).toBe(true);

    const refreshRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.auth.refresh,
      headers: {
        cookie: cookieHeader,
      },
    });

    expect(refreshRes.statusCode).toBe(200);
    expect(TokenRefreshResponseSchema.safeParse(refreshRes.json()).success).toBe(true);
  });

  it('auth routes expose the shared error envelope on negative responses', async () => {
    const loginRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.auth.login,
      payload: {
        identifier: 'missing-user@integration.test',
        password: 'WrongPassword123',
      },
    });

    expect(loginRes.statusCode).toBe(401);
    expect(zErrorEnvelope.safeParse(loginRes.json()).success).toBe(true);

    const meRes = await getApp().inject({
      method: 'GET',
      url: API_ROUTES.users.detail('me'),
    });

    expect(meRes.statusCode).toBe(401);
    expect(zErrorEnvelope.safeParse(meRes.json()).success).toBe(true);
  });

  it('POST /api/v1/leagues matches LeagueContextResponseSchema, carrying the creator\'s commissioner membership', async () => {
    const owner = await createTestUser({ displayName: 'Contract League Owner' });

    const res = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: owner.headers,
      payload: buildCreateLeaguePayload('Contract League'),
    });

    expect(res.statusCode).toBe(201);
    const parsed = LeagueContextResponseSchema.safeParse(res.json());
    expect(parsed.success).toBe(true);
    expect(parsed.data?.membership?.role).toBe('COMMISSIONER');
  });

  it('GET /api/v1/leagues matches LeagueListResponseSchema, listing the caller\'s league with their membership beside it', async () => {
    const owner = await createTestUser({ displayName: 'Contract League List Owner' });
    const created = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: owner.headers,
      payload: buildCreateLeaguePayload('Contract League List'),
    });
    const leagueId = LeagueContextResponseSchema.parse(created.json()).league.id;

    const res = await getApp().inject({ method: 'GET', url: API_ROUTES.leagues.list, headers: owner.headers });

    expect(res.statusCode).toBe(200);
    const parsed = LeagueListResponseSchema.parse(res.json());
    expect(parsed.leagues.map((league) => league.id)).toEqual([leagueId]);
    expect(parsed.memberships.map((membership) => [membership.leagueId, membership.role])).toEqual([[leagueId, 'COMMISSIONER']]);
  });

  it('league invitation routes match their response DTOs', async () => {
    const owner = await createTestUser({ displayName: 'Contract Invitations Owner' });

    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: owner.headers,
      payload: buildCreateLeaguePayload('Contract Invitations League'),
    });
    const leagueId = leagueRes.json<LeagueContextResponse>().league.id;

    const invitationRes = await getApp().inject({
      method: 'POST',
      url: `/api/v1/leagues/${leagueId}/invitations`,
      headers: owner.headers,
      payload: {
        emails: [`contract-${randomUUID().slice(0, 8)}@integration.test`],
      },
    });
    expect(invitationRes.statusCode).toBe(201);
    expect(
      SendLeagueInvitationsResponseSchema.safeParse(invitationRes.json()).success,
    ).toBe(true);

    const inviteLinkRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.inviteLink(leagueId),
      headers: owner.headers,
      payload: {
        expiresInDays: 7,
        maxUses: 3,
      },
    });
    expect(inviteLinkRes.statusCode).toBe(201);
    expect(
      GenerateInviteLinkResponseSchema.safeParse(inviteLinkRes.json()).success,
    ).toBe(true);

    const listRes = await getApp().inject({
      method: 'GET',
      url: `/api/v1/leagues/${leagueId}/invitations`,
      headers: owner.headers,
    });
    expect(listRes.statusCode).toBe(200);
    const listed = ListLeagueInvitationsResponseSchema.safeParse(listRes.json());
    expect(listed.success).toBe(true);
    expect(listed.data?.invitations).toHaveLength(2);

    const emailInvitationId = invitationRes.json<SendLeagueInvitationsResponse>().sent[0].id;
    const resendRes = await getApp().inject({
      method: 'POST',
      url: `/api/v1/leagues/${leagueId}/invitations/${emailInvitationId}/resend`,
      headers: owner.headers,
      payload: {},
    });
    expect(resendRes.statusCode).toBe(200);
    expect(ResendLeagueInvitationResponseSchema.safeParse(resendRes.json()).success).toBe(true);

    const resendLinkRes = await getApp().inject({
      method: 'POST',
      url: `/api/v1/leagues/${leagueId}/invitations/${
        inviteLinkRes.json<GenerateInviteLinkResponse>().invitation.id
      }/resend`,
      headers: owner.headers,
      payload: {},
    });
    expect(resendLinkRes.statusCode).toBe(409);
    expect(zErrorEnvelope.safeParse(resendLinkRes.json()).success).toBe(true);
    expect(resendLinkRes.json<ErrorEnvelope>().error.code).toBe('LEAGUE_INVITATION_NOT_RESENDABLE');

  });

  it('league lifecycle routes match the shared response DTOs', async () => {
    const owner = await createTestUser({ displayName: 'Contract Lifecycle Owner' });

    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: owner.headers,
      payload: buildCreateLeaguePayload('Contract Lifecycle League'),
    });
    const leagueId = leagueRes.json<LeagueContextResponse>().league.id;
    const leagueCode = leagueRes.json<LeagueContextResponse>().league.leagueCode;

    const inactivateRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.inactivate(leagueId),
      headers: withoutJsonBodyHeaders(owner.headers),
    });

    expect(inactivateRes.statusCode).toBe(200);
    expect(LeagueResponseSchema.safeParse(inactivateRes.json()).success).toBe(true);

    const activateRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.activate(leagueId),
      headers: withoutJsonBodyHeaders(owner.headers),
    });

    expect(activateRes.statusCode).toBe(200);
    expect(LeagueResponseSchema.safeParse(activateRes.json()).success).toBe(true);

    const reinactivateRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.inactivate(leagueId),
      headers: withoutJsonBodyHeaders(owner.headers),
    });

    expect(reinactivateRes.statusCode).toBe(200);
    expect(LeagueResponseSchema.safeParse(reinactivateRes.json()).success).toBe(true);

    const deleteRes = await getApp().inject({
      method: 'DELETE',
      url: API_ROUTES.leagues.detail(leagueId),
      headers: owner.headers,
      payload: {
        leagueCode,
      },
    });

    expect(deleteRes.statusCode).toBe(200);
    expect(SuccessResponseSchema.safeParse(deleteRes.json()).success).toBe(true);
  });

  it('event read route matches SportEventResponseSchema, with the loaded field and readiness, and no admin counts for a member, on the happy path', async () => {
    const prisma = getPrisma();
    const participantId = randomUUID();
    const viewer = await createTestUser({ displayName: 'Contract Events Viewer' });
    const eventTiming = buildContestEligibleEventTiming();

    await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      update: {},
      create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    });
    const { id: eventId } = await createSlottedEvent(prisma, {
      ...(await freshEventEdition(prisma)),
      name: 'Contract Events Major',
      status: 'SCHEDULED',
      slots: [{ startsAt: eventTiming.startDate, endsAt: new Date(eventTiming.startDate.getTime() + 3 * 24 * 60 * 60 * 1000) }],
    });
    await prisma.sportLeagueParticipant.create({
      data: {
        id: participantId,
        sportLeagueId: await participantLeagueIdForSport(getPrisma(), Sport.GOLF),
        participantType: 'INDIVIDUAL',
        firstName: 'Scottie',
        lastName: 'Scheffler',
        name: 'Scottie Scheffler',
      },
    });
    await prisma.sportEventParticipant.create({
      data: {
        sportEventId: eventId,
        participantId,
      },
    });

    try {
      const res = await getApp().inject({
        method: 'GET',
        url: `/api/v1/events/${eventId}`,
        headers: viewer.headers,
      });

      expect(res.statusCode).toBe(200);
      const parsed = SportEventResponseSchema.safeParse(res.json());
      expect(parsed.success).toBe(true);
      const event = parsed.data?.event;
      expect(event).toMatchObject({
        id: eventId,
        contestEligible: true,
        readinessStatus: 'CONTEST_ELIGIBLE',
        participantCount: 1,
      });
      // A member's read carries no admin counts (#1198).
      expect(event?.adminCounts).toBeNull();

      const { sportLeagueId } = await prisma.sportEvent.findUniqueOrThrow({
        where: { id: eventId },
        select: { sportLeagueId: true },
      });
      // Any signed-in user reads a sport league's Seasons, the pickers' options (#2003).
      const seasonsRes = await getApp().inject({
        method: 'GET',
        url: `/api/v1/sport-leagues/${sportLeagueId}/seasons`,
        headers: viewer.headers,
      });
      expect(seasonsRes.statusCode).toBe(200);
      const seasons = SportLeagueSeasonListResponseSchema.safeParse(seasonsRes.json());
      expect(seasons.success).toBe(true);
      expect(seasons.data?.seasons.map((season) => season.id)).toContain(event?.sportLeagueSeasonId);
    } finally {
      await prisma.sportEventParticipantStanding.deleteMany({
        where: {
          sportEventParticipant: { sportEventId: eventId },
        },
      });
      await prisma.sportEventParticipant.deleteMany({ where: { sportEventId: eventId } });
      await prisma.sportLeagueParticipant.delete({ where: { id: participantId } });
      await prisma.sportEvent.delete({ where: { id: eventId } });
    }
  });

  it('event read route keeps a shallow imported event pending until field detail is hydrated', async () => {
    const prisma = getPrisma();
    const viewer = await createTestUser({ displayName: 'Contract Shallow Events Viewer' });
    const eventTiming = buildContestEligibleEventTiming();

    const { id: eventId } = await createSlottedEvent(prisma, {
      // On the PGA TOUR, whose seeded templates say which formats it offers (#2020).
      ...(await freshEventEdition(prisma, { onPgaTour: true })),
      name: 'Contract Shallow Event',
      status: 'SCHEDULED',
      slots: [{ startsAt: eventTiming.startDate, endsAt: new Date(eventTiming.startDate.getTime() + 3 * 24 * 60 * 60 * 1000) }],
    });

    try {
      const res = await getApp().inject({
        method: 'GET',
        url: `/api/v1/events/${eventId}`,
        headers: viewer.headers,
      });

      expect(res.statusCode).toBe(200);
      const parsed = SportEventResponseSchema.safeParse(res.json());
      expect(parsed.success).toBe(true);
      const event = parsed.data?.event;
      expect(event).toMatchObject({
        id: eventId,
        contestEligible: false,
        readinessStatus: 'PENDING_FIELD',
      });
      // The API, not the web, says which formats can start on the event (its league's templates', #2020) and whether its tiers are locked (#1929).
      expect(event?.contestOpenings.map((row) => [row.contestType, row.opening])).toEqual([
        ['TIERED', 'NOT_YET'],
        ['BUDGET_PICK', 'NOT_YET'],
        ['RANDOM_DRAW', 'NOT_YET'],
      ]);
      expect(event?.tiersLocked).toBe(true);
    } finally {
      await prisma.sportEvent.delete({ where: { id: eventId } });
    }
  });

  it('league detail update route matches LeagueResponseSchema', async () => {
    const owner = await createTestUser({ displayName: 'Contract League Editor' });

    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: owner.headers,
      payload: buildCreateLeaguePayload('Editable League'),
    });
    const leagueId = leagueRes.json<LeagueContextResponse>().league.id;

    const updateRes = await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.leagues.details(leagueId),
      headers: owner.headers,
      payload: {
        name: 'Edited League',
        description: 'Edited description',
        iconKey: 'SOCCER_BALL',
      },
    });

    expect(updateRes.statusCode).toBe(200);
    expect(LeagueResponseSchema.safeParse(updateRes.json()).success).toBe(true);
  });

  it.each([
    ['missing', {}],
    ['not in the icon catalog', { iconKey: 'NOT_AN_ICON' }],
  ])('league detail update refuses a body whose iconKey is %s with a 400 error envelope and leaves the league unchanged', async (_case, icon) => {
    const owner = await createTestUser({ displayName: 'Contract League Icon Validator' });

    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: owner.headers,
      payload: buildCreateLeaguePayload('Icon Validation League'),
    });
    const league = leagueRes.json<LeagueContextResponse>().league;

    const updateRes = await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.leagues.details(league.id),
      headers: owner.headers,
      payload: { name: 'Should Not Save', ...icon },
    });

    expect(updateRes.statusCode).toBe(400);
    expect(zErrorEnvelope.safeParse(updateRes.json()).success).toBe(true);
    const stored = await getApp().inject({
      method: 'GET',
      url: API_ROUTES.leagues.byCode(league.leagueCode),
      headers: owner.headers,
    });
    expect(stored.json<LeagueContextResponse>().league).toMatchObject({ name: league.name, iconKey: league.iconKey });
  });

  it('team lifecycle routes match Squad DTOs', async () => {
    const owner = await createTestUser({ displayName: 'Contract Team Owner' });

    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: owner.headers,
      payload: buildCreateLeaguePayload('Contract Team League'),
    });
    const leagueId = leagueRes.json<LeagueContextResponse>().league.id;

    const listRes = await getApp().inject({
      method: 'GET',
      url: API_ROUTES.squads.list(leagueId),
      headers: owner.headers,
    });

    expect(listRes.statusCode).toBe(200);
    expect(SquadListResponseSchema.safeParse(listRes.json()).success).toBe(true);

    // Inactivating ends the owners' league memberships, so the league's only commissioner may
    // not inactivate their own team. Inactivate a second member's team instead.
    const member = await createTestUser({ displayName: 'Contract Team Member' });
    const prisma = getPrisma();
    await prisma.leagueMembership.create({
      data: { leagueId, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt: new Date() },
    });
    const memberSquad = await prisma.squad.create({
      data: { leagueId, name: 'Contract Member Team', createdBy: member.user.id },
    });
    await prisma.squadMembership.create({
      data: { squadId: memberSquad.id, leagueId, userId: member.user.id, status: 'ACTIVE', joinedAt: new Date() },
    });

    const inactivateRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.squads.inactivate(leagueId, memberSquad.id),
      headers: withoutJsonBodyHeaders(owner.headers),
    });

    expect(inactivateRes.statusCode).toBe(200);
    expect(SquadResponseSchema.safeParse(inactivateRes.json()).success).toBe(true);
  });

  it('contest-config-template list and contest create routes match their response DTOs', async () => {
    const eventTiming = buildContestEligibleEventTiming();
    const owner = await createTestUser({ displayName: 'Contract Contest Owner' });

    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: owner.headers,
      payload: buildCreateLeaguePayload('Contract Contest League'),
    });
    const leagueId = leagueRes.json<LeagueContextResponse>().league.id;
    await getPrisma().sport.upsert({
      where: {
        sport: Sport.GOLF,
      },
      update: {},
      create: {
        sport: Sport.GOLF,
        ...sportRowKeys(Sport.GOLF),
      },
    });

    const participant = await getPrisma().sportLeagueParticipant.create({
      data: {
        name: `Tiger Contract Contest ${randomUUID().slice(0, 8)}`,
        participantType: 'INDIVIDUAL',
        status: 'ACTIVE',
        sportLeagueId: await participantLeagueIdForSport(getPrisma(), Sport.GOLF),
      },
    });

    // On the PGA TOUR, whose own seeded setups the contest is created from (#1825).
    const pgaTour = await getPrisma().sportLeague.findFirstOrThrow({ where: { name: 'PGA TOUR', sport: { sport: Sport.GOLF } } });
    const sportEvent = await createSlottedEvent(getPrisma(), { sportLeagueId: pgaTour.id, sportLeagueSeasonId: await fixtureSeasonId(getPrisma(), pgaTour.id, eventTiming.startDate.getUTCFullYear()), name: 'Contract Event', status: 'SCHEDULED', slots: [{ startsAt: eventTiming.startDate, endsAt: new Date(eventTiming.startDate.getTime() + 3 * 24 * 60 * 60 * 1000) }] });
    await getPrisma().sportEventParticipant.create({
      data: {
        sportEventId: sportEvent.id,
        participantId: participant.id,
      },
    });
    // pool-master-9y6: default tiered templates require a contest-ready field.
    for (let index = 2; index <= 80; index += 1) {
      const fieldParticipant = await getPrisma().sportLeagueParticipant.create({
        data: {
          name: `Contract Field Golfer ${index} ${randomUUID().slice(0, 8)}`,
          participantType: 'INDIVIDUAL',
          status: 'ACTIVE',
          sportLeagueId: await participantLeagueIdForSport(getPrisma(), Sport.GOLF),
        },
      });
      await getPrisma().sportEventParticipant.create({
        data: {
          sportEventId: sportEvent.id,
          participantId: fieldParticipant.id,
        },
      });
    }

    const templateRes = await getApp().inject({
      method: 'GET',
      url: `/api/v1/contest-config-templates/?sportLeagueId=${pgaTour.id}`,
      headers: owner.headers,
    });

    expect(templateRes.statusCode).toBe(200);
    expect(
      ContestConfigTemplateListResponseSchema.safeParse(templateRes.json()).success,
    ).toBe(true);

    const defaultTemplate = templateRes.json<ContestConfigTemplateListResponse>().templates.find(
      (template) => template.isDefault,
    );
    if (!defaultTemplate) throw new Error('No default contest template is seeded');
    await placeEventForTemplate(getPrisma(), sportEvent.id, defaultTemplate.id);
    await tierWholeField(getPrisma(), sportEvent.id, 6);

    const res = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: owner.headers,
      payload: {
        name: 'Contract Managed Contest',
        sportEventIds: [sportEvent.id],
        contestType: 'TIERED',
        templateId: defaultTemplate.id,
      },
    });

    expect(res.statusCode).toBe(201);
    const parsed = ContestResponseSchema.safeParse(res.json());
    expect(parsed.success).toBe(true);

    // openContest (#117) answers with the commissioner's contest read, now OPEN.
    const contestId = res.json<ContestResponse>().contest.id;
    const openRes = await getApp().inject({
      method: 'POST',
      url: `${API_ROUTES.contestManagement.detail(leagueId, contestId)}/open`,
      headers: withoutJsonBodyHeaders(owner.headers),
    });
    expect(openRes.statusCode).toBe(200);
    const openParsed = ContestManagementResponseSchema.safeParse(openRes.json());
    expect(openParsed.success).toBe(true);
    // Open, it names the league's teams yet to enter (#3437): the owner's own team, not started; and nobody has entered (#3455).
    expect(openParsed.data?.contest.squadsYetToEnter).toEqual([expect.objectContaining({ hasUnsubmittedEntry: false })]);
    expect(openParsed.data?.contest.nobodyHasEntered).toBe(true);

    // The page's status check (#4095): a month from its lock, the server asks for the next one half an hour before it.
    const statusRes = await getApp().inject({ method: 'GET', url: `/api/v1/contests/${contestId}/status`, headers: withoutJsonBodyHeaders(owner.headers) });
    expect(statusRes.statusCode).toBe(200);
    const statusParsed = ContestStatusResponseSchema.safeParse(statusRes.json());
    expect(statusParsed.success).toBe(true);
    const checked = statusParsed.data?.contestStatus;
    expect(checked).toMatchObject({ contestId, status: 'OPEN' });
    expect(Date.parse(checked?.locksAt ?? '') - Date.parse(checked?.checkAgainAt ?? '')).toBe(30 * 60 * 1000);

    // The viewer's own entries across the league's open and live contests (#1197).
    const myEntriesRes = await getApp().inject({
      method: 'GET',
      url: `${API_ROUTES.leagues.contests(leagueId)}my-entries`,
      headers: withoutJsonBodyHeaders(owner.headers),
    });
    expect(myEntriesRes.statusCode).toBe(200);
    const myEntriesParsed = MyContestEntryListResponseSchema.safeParse(myEntriesRes.json());
    expect(myEntriesParsed.success).toBe(true);
    expect(openParsed.data?.contest.status).toBe('OPEN');

    // The league's contest list answers each contest's own row with its close and start (#3980):
    // no events, no covered slots and no count of entries, which are the contest's own page's.
    const listRes = await getApp().inject({
      method: 'GET',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: withoutJsonBodyHeaders(owner.headers),
    });
    expect(listRes.statusCode).toBe(200);
    const listParsed = ContestListResponseSchema.safeParse(listRes.json());
    expect(listParsed.success).toBe(true);
    const listed = listParsed.data?.contests.find((contest) => contest.id === contestId);
    expect(listed).toEqual(expect.objectContaining({ id: contestId, status: 'OPEN', entriesOpen: true, startsAt: sportEvent.startDate.toISOString() }));
    // Each list says when to read it again: as its one contest closes, and never for a viewer entered in none (#4401).
    expect([listParsed.data?.checkAgainAt, myEntriesParsed.data?.entries, myEntriesParsed.data?.checkAgainAt]).toEqual([listed?.locksAt, [], null]);
    // A contest list row carries no covered slots, events, counts or viewer answers: read from the body as sent.
    for (const key of ['coveredSlots', 'sportEvents', 'entryCount', 'allEntryCount', 'isFull', 'entryRefusal', 'progress', 'myEntryIds']) {
      expect(listRes.body).not.toContain(`"${key}"`);
    }

    // Once it is final, it leaves the current list for its championship year's (#1161, #2021):
    // its Season's year, however late it went final.
    const { championshipYear } = await getPrisma().contest.update({
      where: { id: contestId },
      data: { status: 'COMPLETED', endsAt: new Date('2025-06-08T23:00:00.000Z') },
      select: { championshipYear: true },
    });
    const yearsRes = await getApp().inject({
      method: 'GET',
      url: `/api/v1/leagues/${leagueId}/history/contest-years`,
      headers: withoutJsonBodyHeaders(owner.headers),
    });
    expect(yearsRes.statusCode).toBe(200);
    const yearsParsed = ContestFinishedYearsResponseSchema.safeParse(yearsRes.json());
    expect(yearsParsed.success).toBe(true);
    expect(yearsParsed.data?.years).toEqual([championshipYear]);
    const currentRes = await getApp().inject({
      method: 'GET',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: withoutJsonBodyHeaders(owner.headers),
    });
    expect(ContestListResponseSchema.parse(currentRes.json()).contests.map((contest) => contest.id)).not.toContain(contestId);
    const finishedRes = await getApp().inject({
      method: 'GET',
      url: `/api/v1/leagues/${leagueId}/history/contests?year=${String(championshipYear)}`,
      headers: withoutJsonBodyHeaders(owner.headers),
    });
    expect(finishedRes.statusCode).toBe(200);
    const finishedParsed = ContestResultListResponseSchema.safeParse(finishedRes.json());
    expect(finishedParsed.success).toBe(true);
    expect(finishedParsed.data?.contests.map((contest) => contest.contestId)).toEqual([contestId]);
    const namedRes = await getApp().inject({
      method: 'GET',
      url: `/api/v1/leagues/${leagueId}/history/finished-contests?year=${String(championshipYear)}`,
      headers: withoutJsonBodyHeaders(owner.headers),
    });
    expect(namedRes.statusCode).toBe(200);
    const namedParsed = FinishedContestListResponseSchema.safeParse(namedRes.json());
    expect(namedParsed.success).toBe(true);
    expect(namedParsed.data?.contests.map((contest) => contest.contestId)).toEqual([contestId]);
  });

  it('account lifecycle routes match their shared response DTOs', async () => {
    const user = await createTestUser({ displayName: 'Contract Account User' });

    const profileRes = await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.users.profile('me'),
      headers: user.headers,
      payload: {
        email: user.user.email,
        firstName: 'Updated',
        lastName: 'Person',
      },
    });

    expect(profileRes.statusCode).toBe(200);
    expect(UserResponseSchema.safeParse(profileRes.json()).success).toBe(true);

    const preferencesRes = await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.users.preferences('me'),
      headers: user.headers,
      payload: {
        timezone: 'America/New_York',
        locale: 'en-US',
        timeFormat: '12H',
      },
    });

    expect(preferencesRes.statusCode).toBe(200);
    expect(UserResponseSchema.safeParse(preferencesRes.json()).success).toBe(true);

    const passwordRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.users.password('me'),
      headers: user.headers,
      payload: {
        currentPassword: 'TestPass123',
        newPassword: 'UpdatedPassword123!',
      },
    });

    expect(passwordRes.statusCode).toBe(200);
    expect(SuccessResponseSchema.safeParse(passwordRes.json()).success).toBe(true);

    const inactivateRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.users.disable('me'),
      headers: user.headers,
      // The disable operation takes an optional `reason`, which a root admin supplies and
      // self-inactivation does not. `{}` is the no-reason case.
      payload: {},
    });

    expect(inactivateRes.statusCode).toBe(200);
    expect(UserResponseSchema.safeParse(inactivateRes.json()).success).toBe(true);
    const deletion = async () => {
      const response = await getApp().inject({ method: 'GET', url: API_ROUTES.users.deletion('me'), headers: withoutJsonBodyHeaders(user.headers) });
      expect(response.statusCode).toBe(200);
      return zUserDeletionResponse.parse(response.json());
    };
    expect(await deletion()).toEqual({ refusal: null });

    const reactivateRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.users.enable('me'),
      headers: withoutJsonBodyHeaders(user.headers),
    });

    expect(reactivateRes.statusCode).toBe(200);
    expect(UserResponseSchema.safeParse(reactivateRes.json()).success).toBe(true);
    expect(await deletion()).toEqual({ refusal: 'ACCOUNT_ACTIVE' });

    const secondInactivateRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.users.disable('me'),
      headers: user.headers,
      // The disable operation takes an optional `reason`, which a root admin supplies and
      // self-inactivation does not. `{}` is the no-reason case.
      payload: {},
    });

    expect(secondInactivateRes.statusCode).toBe(200);
    expect(UserResponseSchema.safeParse(secondInactivateRes.json()).success).toBe(true);

    const deleteRes = await getApp().inject({
      method: 'DELETE',
      url: API_ROUTES.users.detail('me'),
      headers: user.headers,
      payload: {
        email: user.user.email,
      },
    });

    expect(deleteRes.statusCode).toBe(200);
    expect(SuccessResponseSchema.safeParse(deleteRes.json()).success).toBe(true);
  });

  it('selection room routes match SelectionStateResponseSchema', async () => {
    const owner = await createTestUser({ displayName: 'Contract Draft Owner' });

    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: owner.headers,
      payload: buildCreateLeaguePayload('Contract Draft League'),
    });
    const leagueId = leagueRes.json<LeagueContextResponse>().league.id;

    // #245 retired the event-less legacy create this contract once went through; the selection-state
    // contract does not depend on how the contest was made, so the row is a fixture.
    const edition = await freshEventEdition(getPrisma());
    const contest = await getPrisma().contest.create({
      data: {
        leagueId,
        sportLeagueSeasonId: edition.sportLeagueSeasonId,
        championshipYear: await seasonYearOf(getPrisma(), edition.sportLeagueSeasonId),
        name: 'Contract Draft Contest',
        status: 'DRAFT',
        contestType: ContestType.TIERED,
      },
    });
    await getPrisma().contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(getPrisma(), await contestTemplateId(getPrisma(), contest.id)), rulesConfigurationId: await templateRulesConfigurationId(getPrisma(), await contestTemplateId(getPrisma(), contest.id)),
        contestId: contest.id,
        templateId: await contestTemplateId(getPrisma(), contest.id),
        maxEntriesPerSquad: 1,
      },
    });
    const contestId = contest.id;

    // Entered before the contest has an event, so the entry does not wait on a loaded field.
    await getApp().inject({
      method: 'POST',
      url: API_ROUTES.contests.myEntry(contestId),
      headers: withoutJsonBodyHeaders(owner.headers),
    });
    // A selection room is always one event's (#713), so the contest covers one.
    const event = await createSlottedEvent(getPrisma(), { ...edition, name: 'Contract Room Event', status: 'SCHEDULED', slots: [{ startsAt: new Date('2099-04-20T12:00:00.000Z') }] });
    await coverEvents(getPrisma(), contestId, [event.id]);

    const stateRes = await getApp().inject({
      method: 'GET',
      url: API_ROUTES.selections.state(contestId),
      headers: owner.headers,
    });

    expect(stateRes.statusCode).toBe(200);
    expect(SelectionStateResponseSchema.safeParse(stateRes.json()).success).toBe(true);
  });

  it('POST /api/v1/selections/:contestId/draw matches SelectionStateResponseSchema, carrying when the draw ran', async () => {
    const commissioner = await createTestUser({ displayName: 'Contract Draw Commissioner' });
    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: commissioner.headers,
      payload: buildCreateLeaguePayload('Contract Draw League'),
    });
    const leagueId = leagueRes.json<LeagueContextResponse>().league.id;

    const prisma = getPrisma();
    const edition = await freshEventEdition(prisma);
    const contest = await prisma.contest.create({
      data: {
        leagueId,
        sportLeagueSeasonId: edition.sportLeagueSeasonId,
        championshipYear: await seasonYearOf(getPrisma(), edition.sportLeagueSeasonId),
        name: 'Contract Draw Contest',
        status: 'OPEN',
        contestType: ContestType.RANDOM_DRAW,
      },
    });
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)),
        contestId: contest.id,
        templateId: await contestTemplateId(prisma, contest.id),
        maxEntriesPerSquad: 1,
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 1, countedScores: 1 }),
      },
    });
    // Entered before the contest has an event, so the entry does not wait on a loaded field.
    await getApp().inject({
      method: 'POST',
      url: API_ROUTES.contests.myEntry(contest.id),
      headers: withoutJsonBodyHeaders(commissioner.headers),
    });

    const sport = await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
      update: {},
    });
    const event = await createSlottedEvent(prisma, { ...edition, name: 'Contract Draw Event', status: 'SCHEDULED', slots: [{ startsAt: new Date('2099-04-20T12:00:00.000Z') }] });
    const golfer = await prisma.sportLeagueParticipant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: 'Contract Draw Golfer', participantType: 'INDIVIDUAL'  },
    });
    await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: golfer.id } });
    // The event added after the entry, as "Events in this contest" adds one: the entry gets a
    // DRAFT status in it (#713).
    await coverEvents(prisma, contest.id, [event.id]);

    const drawRes = await getApp().inject({
      method: 'POST',
      url: `/api/v1/selections/${contest.id}/draw`,
      headers: withoutJsonBodyHeaders(commissioner.headers),
    });

    expect(drawRes.statusCode).toBe(200);
    const parsed = SelectionStateResponseSchema.safeParse(drawRes.json());
    expect(parsed.success).toBe(true);
    expect(parsed.data?.drawnAt).toEqual(expect.any(String));
  });

  it('game-pick read and submit routes match GamePicksResponseSchema and the save matches SaveGamePicksResponseSchema, which says when it sent a submitted week back to draft', async () => {
    const owner = await createTestUser({ displayName: 'Contract Pickem Owner' });
    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: owner.headers,
      payload: buildCreateLeaguePayload('Contract Pickem League'),
    });
    const leagueId = leagueRes.json<LeagueContextResponse>().league.id;

    const prisma = getPrisma();
    const edition = await freshEventEdition(prisma, { sport: Sport.BASKETBALL });
    const contest = await prisma.contest.create({
      data: {
        leagueId,
        sportLeagueSeasonId: edition.sportLeagueSeasonId,
        championshipYear: await seasonYearOf(getPrisma(), edition.sportLeagueSeasonId),
        name: 'Contract Pickem Contest',
        status: 'OPEN',
        contestType: ContestType.PICK_EM,
      },
    });
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)),
        contestId: contest.id,
        templateId: await contestTemplateId(prisma, contest.id),
        maxEntriesPerSquad: 1,
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null }),
      },
    });
    // Entered before the contest has an event, so the entry does not wait on a loaded field.
    await getApp().inject({
      method: 'POST',
      url: API_ROUTES.contests.myEntry(contest.id),
      headers: withoutJsonBodyHeaders(owner.headers),
    });

    const sport = await prisma.sport.upsert({
      where: { sport: Sport.BASKETBALL },
      create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) },
      update: {},
    });
    const event = await createSlottedEvent(prisma, { ...edition, name: 'Contract Pickem Event', status: 'SCHEDULED', slots: [{ startsAt: new Date('2099-03-19T16:00:00.000Z') }], rounds: 1 });
    const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
    const [home, away] = await Promise.all(['Contract Home', 'Contract Away'].map(async (name) => {
      const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name, participantType: 'TEAM'  } });
      return prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: team.id } });
    }));
    const game = await createMatchRow(prisma, {
      sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1,
      teams: [away.id, home.id], isNeutralSite: false, scheduledDate: new Date('2099-03-19T16:00:00.000Z'),
    });
    // The week's one game is its tiebreaker game, as the rule names it (#2048).
    await makeSlotTiebreaker(prisma, game.id);
    await coverEvents(prisma, contest.id, [event.id]);
    // Covering the week gave the entry its DRAFT row on the week's entry slot (#2016).
    const entry = await prisma.contestEntry.findFirstOrThrow({ where: { contestId: contest.id }, select: { id: true } });
    // The contest covers the week alone, so its one entry slot is the week's.
    const [contestSeasonSlotId] = await entrySlotIdsOfRow(prisma, contest.id);
    const url = `/api/v1/selections/${contest.id}/entries/${entry.id}/slots/${contestSeasonSlotId}/game-picks`;

    const saveRes = await getApp().inject({
      method: 'PUT',
      url,
      headers: owner.headers,
      payload: { picks: [{ sportEventRoundMatchId: game.id, sportEventParticipantId: away.id, confidence: 1 }], tiebreakerValue: 41 },
    });
    expect(saveRes.statusCode).toBe(200);
    // The save's published answer: the picks, and whether the save sent a submitted week back to draft.
    const saveAnswer = registeredSchemas().find((registered) => registered.name === 'SaveGamePicksResponse')?.schema;
    expect(saveAnswer?.safeParse(saveRes.json()).success).toBe(true);
    expect(saveRes.json()).toMatchObject({ returnedToDraft: false });
    const saved = GamePicksResponseSchema.safeParse(saveRes.json());
    expect(saved.data?.games[0]?.pick).toMatchObject({ sportEventParticipantId: away.id, confidence: 1 });
    // The guess can still change, and a pool not against the spread shows no side a spread (#4613).
    expect(saved.data).toMatchObject({ tiebreakerValue: 41, tiebreakerMatchId: game.id, tiebreakerRefusal: null });
    expect(saved.data?.games[0]?.sides.map((side) => side.spread)).toEqual([null, null]);

    const readRes = await getApp().inject({ method: 'GET', url, headers: owner.headers });
    expect(readRes.statusCode).toBe(200);
    const read = GamePicksResponseSchema.parse(readRes.json());
    // Asked for again at the week's lock, the soonest time it shows (#4400).
    expect(Date.parse(read.checkAgainAt ?? '')).toBeGreaterThan(Date.parse(read.answeredAt));
    expect(read.checkAgainAt).toBe(read.games[0]?.locksAt);

    const submitRes = await getApp().inject({ method: 'POST', url: `${url}/submit`, headers: withoutJsonBodyHeaders(owner.headers) });
    expect(submitRes.statusCode).toBe(200);
    const submitted = GamePicksResponseSchema.safeParse(submitRes.json());
    expect(submitted.success).toBe(true);

    // A submitted week whose pick loses its confidence value no longer passes: the save sends it back to draft and says so.
    const reopenRes = await getApp().inject({
      method: 'PUT',
      url,
      headers: owner.headers,
      payload: { picks: [{ sportEventRoundMatchId: game.id, sportEventParticipantId: away.id, confidence: null }] },
    });
    expect(reopenRes.statusCode).toBe(200);
    expect(saveAnswer?.safeParse(reopenRes.json()).success).toBe(true);
    expect(reopenRes.json()).toMatchObject({ returnedToDraft: true, status: 'DRAFT' });

    // The name and tiebreaker a save and a submit carry (#4313) come back on the same published answers.
    const renameRes = await getApp().inject({
      method: 'PUT',
      url,
      headers: owner.headers,
      payload: { picks: [{ sportEventRoundMatchId: game.id, sportEventParticipantId: away.id, confidence: 1 }], entryName: 'Contract Name' },
    });
    expect(renameRes.statusCode).toBe(200);
    expect(saveAnswer?.safeParse(renameRes.json()).success).toBe(true);
    expect(renameRes.json()).toMatchObject({ entryName: 'Contract Name' });
    const submitWithDetailsRes = await getApp().inject({ method: 'POST', url: `${url}/submit`, headers: owner.headers, payload: { entryName: 'Contract Submit', tiebreakerValue: 43 } });
    expect(submitWithDetailsRes.statusCode).toBe(200);
    expect(GamePicksResponseSchema.parse(submitWithDetailsRes.json())).toMatchObject({ entryName: 'Contract Submit', tiebreakerValue: 43, status: 'SUBMITTED' });

    // Every answer that carries the game names its sides in the schedule's order (#4406): side 2 first once side 1 hosts.
    const { id: gameId } = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: game.id } });
    for (const [sideNumber, homeAway] of [[1, HomeAway.HOME], [2, HomeAway.AWAY]] as const) {
      await prisma.sportEventRoundMatchGameSideResult.updateMany({ where: { sportEventRoundMatchGameId: gameId, side: { sideNumber } }, data: { homeAway } });
    }
    const answerOf = async (path: string): Promise<unknown> => {
      const res = await getApp().inject({ method: 'GET', url: path, headers: owner.headers });
      expect([path, res.statusCode]).toEqual([path, 200]);
      return res.json();
    };
    const [week] = GamePicksResponseSchema.parse(await answerOf(url)).games;
    const [scheduled] = SportEventScheduleResponseSchema.parse(await answerOf(`/api/v1/events/${event.id}/schedule`)).matches;
    const { sideResults } = z.object({ result: z.object({ sideResults: z.array(GameSideResultDtoSchema) }) }).parse(await answerOf(`/api/v1/events/${event.id}/games/${gameId}/result`)).result;
    const standing = z.object({ picks: z.object({ picks: z.array(z.object({ game: PickEmBoardGameDtoSchema })) }) }).parse(await answerOf(`/api/v1/contests/${contest.id}/leaderboard/entries/${entry.id}?contestSeasonSlotId=${contestSeasonSlotId}`));
    const [{ game: opened }] = standing.picks.picks;
    for (const sides of [week.sides, opened.sides, scheduled.sides, scheduled.games[0].sides, sideResults]) {
      expect(sides.map((side) => side.sideNumber)).toEqual([2, 1]);
    }
    expect([week.isNeutralSite, opened.isNeutralSite, scheduled.isNeutralSite]).toEqual([false, false, false]);
    const refusedRes = await getApp().inject({ method: 'POST', url: `${url}/submit`, headers: owner.headers, payload: { tiebreakerValue: 100_000 } });
    expect(refusedRes.statusCode).toBe(422);
    expect(zErrorEnvelope.safeParse(refusedRes.json()).success).toBe(true);
  });

  it('active negative routes match zErrorEnvelope', async () => {
    const owner = await createTestUser({ displayName: 'Contract Error Owner' });

    const unauthorizedLeaguesRes = await getApp().inject({
      method: 'GET',
      url: API_ROUTES.leagues.list,
    });
    expect(unauthorizedLeaguesRes.statusCode).toBe(401);
    expect(zErrorEnvelope.safeParse(unauthorizedLeaguesRes.json()).success).toBe(true);

    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: owner.headers,
      payload: buildCreateLeaguePayload('Contract Error League'),
    });
    const leagueId = leagueRes.json<LeagueContextResponse>().league.id;

    const missingInviteRes = await getApp().inject({
      method: 'DELETE',
      url: `/api/v1/leagues/${leagueId}/invite-link/missing-code`,
      headers: withoutJsonBodyHeaders(owner.headers),
    });
    expect(missingInviteRes.statusCode).toBe(404);
    expect(zErrorEnvelope.safeParse(missingInviteRes.json()).success).toBe(true);
    expect(missingInviteRes.json<ErrorEnvelope>().error.code).toBe('LEAGUE_INVITATION_NOT_FOUND');
  });
});
