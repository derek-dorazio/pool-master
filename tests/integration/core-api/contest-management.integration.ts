import { expect } from '@jest/globals';
import { integrationAdapters,
  buildContestEligibleEventTiming,
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  
  drainBackgroundJobs,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { ContestManagementResponseSchema, ContestOfferingListResponseSchema } from '@poolmaster/shared/dto';
import type {
  ChampionshipCalendarResponse,
  ContestConfigTemplateListResponse,
  ContestConfigTemplateChoiceListResponse,
  ContestTypesCatalogResponse,
  HowToPlayCatalogResponse,
  ContestEntryResponse,
  ContestListResponse,
  ContestManagementResponse,
  ContestResponse,
  SelectionStateResponse,
  ErrorEnvelope,
  LeagueContextResponse,
} from '@poolmaster/shared/dto';
import { BackgroundJobStatus, BackgroundJobType, ContestStatus, ContestType, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { randomUUID } from 'node:crypto';
import { eventLocksAt } from '../../support/lock-rows';
import { expectDefined } from '../../support/expect-defined';
import { TEST_SCORING } from '../../support/scoring-fixtures';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { templateForEvent } from '../../support/contest-rows';
import { defineTiersByHand, tierSetSlot, valueByHand } from '../../support/event-tier-sets';
import { moveEventStart } from '../../support/clock-passes';
import { newTemplateScoringConfigurationId } from '../../support/scoring-configuration';
import { newTemplateRulesConfigurationId, storedRulesOf } from '../../support/rules-configuration';
import { createSlottedEvent } from '../../support/slotted-events';

// No api-routes manifest entry for the new template list (the manifest is not extended without
// approval); the literal is the published path.
const CONTEST_CONFIG_TEMPLATES_URL = '/api/v1/contest-config-templates/';

// openContest (#117) — the api-routes manifest is not extended without approval either.
function openContestUrl(leagueId: string, contestId: string): string {
  return `${API_ROUTES.contestManagement.detail(leagueId, contestId)}/open`;
}

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('Contest management integration', () => {
  let ownerHeaders: Record<string, string>;
  let leagueId: string;
  let sportId: string;
  let pgaTourId: string;
  let sportEventId: string;
  let templateIds: Record<'TIERED' | 'BUDGET_PICK', string>;
  let contestId: string;
  let topParticipantId: string;
  let secondParticipantId: string;

  /**
   * A league runs one contest of a format on an event (#3460), and these tests each make one on
   * the same event: a test that makes one starts with the league's earlier contests deleted.
   */
  async function withoutEarlierContests(): Promise<void> {
    const contests = integrationAdapters().contests;
    for (const { id } of await getPrisma().contest.findMany({ where: { leagueId }, select: { id: true } })) {
      await contests.delete(id);
    }
  }

  async function addContestReadyGolfField(targetSize: number) {
    const prisma = getPrisma();
    const currentParticipantCount = await prisma.sportEventParticipant.count({
      where: { sportEventId },
    });
    const missingParticipantCount = Math.max(0, targetSize - currentParticipantCount);

    for (let index = 0; index < missingParticipantCount; index += 1) {
      const rank = currentParticipantCount + index + 1;
      const participant = await prisma.sportLeagueParticipant.create({
        data: {
          sportLeagueId: await participantLeagueId(prisma, sportId),
          name: `Template Golfer ${rank}`,
          participantType: 'INDIVIDUAL',
          status: 'ACTIVE',
        },
      });
      await prisma.sportEventParticipant.create({
        data: {
          sportEventId,
          participantId: participant.id,
        },
      });
    }
  }

  beforeAll(async () => {
    const eventTiming = buildContestEligibleEventTiming();
    const owner = await createTestUser({
      displayName: 'Contest Management Owner',
    });
    ownerHeaders = owner.headers;

    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: ownerHeaders,
      payload: buildCreateLeaguePayload('Contest Management League'),
    });

    expect(leagueRes.statusCode).toBe(201);
    leagueId = leagueRes.json<LeagueContextResponse>().league.id;

    const prisma = getPrisma();
    const sport = await prisma.sport.upsert({
      where: { sport: 'GOLF' },
      create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
      update: {},
    });
    sportId = sport.id;

    const topParticipant = await prisma.sportLeagueParticipant.create({
      data: {
        sportLeagueId: await participantLeagueId(prisma, sport.id),
        name: 'Top Golfer',
        participantType: 'INDIVIDUAL',
        status: 'ACTIVE',
      },
    });
    topParticipantId = topParticipant.id;

    const secondParticipant = await prisma.sportLeagueParticipant.create({
      data: {
        sportLeagueId: await participantLeagueId(prisma, sport.id),
        name: 'Second Golfer',
        participantType: 'INDIVIDUAL',
        status: 'ACTIVE',
      },
    });
    secondParticipantId = secondParticipant.id;

    // On the PGA TOUR, whose own seeded setups (#1825: every setup is one league's) the
    // template tests create from.
    const pgaTour = await prisma.sportLeague.findFirstOrThrow({ where: { sportId: sport.id, name: 'PGA TOUR' } });
    pgaTourId = pgaTour.id;
    // In the league's current Season, the one Create contest offers from, whatever year the start falls in.
    const sportEvent = await createSlottedEvent(prisma, { sportLeagueId: pgaTour.id, sportLeagueSeasonId: expectDefined(pgaTour.currentSeasonId), name: 'Masters Tournament 2026', status: 'SCHEDULED', slots: [{ startsAt: eventTiming.startDate }] });
    sportEventId = sportEvent.id;
    // Every contest is made from a template and covers a slot it lists (#2014): the event plays one.
    templateIds = {
      TIERED: await templateForEvent(prisma, sportEventId, ContestType.TIERED),
      BUDGET_PICK: await templateForEvent(prisma, sportEventId, ContestType.BUDGET_PICK),
    };

    const topEventParticipant = await prisma.sportEventParticipant.create({
      data: {
        sportEventId,
        participantId: topParticipantId,
        ranking: 1,
        oddsToWin: 8.5,
      },
    });
    const secondEventParticipant = await prisma.sportEventParticipant.create({
      data: {
        sportEventId,
        participantId: secondParticipantId,
        ranking: 8,
        oddsToWin: 18.5,
      },
    });

    // Tiers/price are event-owned now (plans/124 §4.5/§4.6b) — the draft
    // room resolves selectionGroups through SportEventTierService, not a
    // contest-supplied tiers array, so the fixture needs a real
    // SportEventTier + valuation row per golfer. Six tiers, so a contest picking one golfer
    // per tier has a roster of 6 (#479: the roster is the event's tier count × picksPerTier).
    const tierSet = await tierSetSlot(prisma, sportEventId);
    await defineTiersByHand(prisma, tierSet, ['A', 'B', 'C', 'D', 'E', 'F'].map((tierKey, index) => ({ tierKey, tierNumber: index + 1 })));
    // A golfer in every tier: a contest picking by tier opens only once none is empty (#4337).
    await addContestReadyGolfField(7);
    const others = await prisma.sportEventParticipant.findMany({ where: { sportEventId, id: { notIn: [topEventParticipant.id, secondEventParticipant.id] } }, select: { id: true } });
    await valueByHand(prisma, tierSet, [
      { sportEventParticipantId: topEventParticipant.id, tierKey: 'A', tierOrderIndex: 1 },
      { sportEventParticipantId: secondEventParticipant.id, tierKey: 'A', tierOrderIndex: 2 },
      ...others.map(({ id }, index) => ({ sportEventParticipantId: id, tierKey: ['B', 'C', 'D', 'E', 'F'][index], tierOrderIndex: 1 })),
    ]);
  });

  it('creates a contest as a draft that takes edits but no entries, then opens it so entries work and the configuration locks', async () => {
    const createRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: ownerHeaders,
      payload: {
        name: 'Masters Pick 6',
        sportEventIds: [sportEventId],
        contestType: 'TIERED',
        templateId: templateIds.TIERED,
        configuration: {
          maxEntriesPerSquad: 3,
          contestType: ContestType.TIERED,
          picksPerTier: 1,
          countedScores: 4,
        },
      },
    });

    expect(createRes.statusCode).toBe(201);
    const createdContest = createRes.json<ContestResponse>().contest;
    contestId = createdContest.id;
    expect(createdContest.status).toBe(ContestStatus.DRAFT);
    expect(createdContest.sportEvents.map((event) => event.sportEventId)).toEqual([sportEventId]);
    expect(createdContest.coveredSlots.map((slot) => slot.sportEventId)).toEqual([sportEventId]);

    const getRes = await getApp().inject({
      method: 'GET',
      url: API_ROUTES.contestManagement.detail(leagueId, contestId),
      headers: ownerHeaders,
    });

    expect(getRes.statusCode).toBe(200);
    const managedContest = getRes.json<ContestManagementResponse>().contest;
    expect(managedContest.id).toBe(contestId);
    expect(managedContest.configuration).toMatchObject({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 });

    // #117 — a draft takes no entries, not even its commissioner's.
    const draftEntryRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.contests.myEntry(contestId),
      headers: withoutJsonBodyHeaders(ownerHeaders),
    });
    expect(draftEntryRes.statusCode).toBe(409);
    expect(draftEntryRes.json<ErrorEnvelope>().error.code).toBe('CONTEST_ENTRY_LOCKED');

    // A draft's configuration takes an edit.
    const updateRes = await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.contestManagement.configuration(leagueId, contestId),
      headers: ownerHeaders,
      payload: {
        maxEntriesPerSquad: null,
        contestType: ContestType.TIERED,
        picksPerTier: 1,
        countedScores: 5,
      },
    });

    expect(updateRes.statusCode).toBe(200);
    const updatedContest = updateRes.json<ContestManagementResponse>().contest;
    expect(updatedContest.configuration).toMatchObject({ contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 5 });
    expect(updatedContest.configuration.maxEntriesPerSquad).toBeNull();

    // A rules change that sends no scoring keeps the contest's (#2018).
    expect(updatedContest.configuration.scoring).toEqual({ scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } });

    const openRes = await getApp().inject({
      method: 'POST',
      url: openContestUrl(leagueId, contestId),
      headers: withoutJsonBodyHeaders(ownerHeaders),
    });
    expect(openRes.statusCode).toBe(200);
    expect(openRes.json<ContestManagementResponse>().contest.status).toBe(ContestStatus.OPEN);
    // Opening times its go-live (#2927): the go-live job runs now, finds the cutoff ahead, and
    // waits for it as a job of its own at the contest's lock (#3078).
    await drainBackgroundJobs();
    const cutoff = await eventLocksAt(getPrisma(), sportEventId);
    await expect(getPrisma().backgroundJob.findMany({
      where: { type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS, sportEventId, status: BackgroundJobStatus.QUEUED },
      select: { runAt: true, dedupeKey: true },
    })).resolves.toEqual([{ runAt: cutoff, dedupeKey: `ACTIVATE_EVENT_CONTESTS:${sportEventId}:${cutoff.toISOString()}` }]);

    const entryRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.contests.myEntry(contestId),
      headers: withoutJsonBodyHeaders(ownerHeaders),
    });
    expect([200, 201]).toContain(entryRes.statusCode);
    const entryId = entryRes.json<ContestEntryResponse>().entry.id;

    const selectionStateRes = await getApp().inject({
      method: 'GET',
      url: `/api/v1/selections/${contestId}?entryId=${entryId}`,
      headers: ownerHeaders,
    });
    expect(selectionStateRes.statusCode).toBe(200);
    expect(selectionStateRes.json<SelectionStateResponse>().selectionGroups?.[0].participants).toEqual([
      expect.objectContaining({
        participantId: topParticipantId,
        orderIndex: 1,
        ranking: 1,
      }),
      expect.objectContaining({
        participantId: secondParticipantId,
        orderIndex: 2,
        ranking: 8,
      }),
    ]);

    // #117 — open: members enter against these rules, so they are locked, 409 with its own code.
    const lockedUpdateRes = await getApp().inject({
      method: 'PUT',
      url: API_ROUTES.contestManagement.configuration(leagueId, contestId),
      headers: ownerHeaders,
      payload: {
        maxEntriesPerSquad: null,
        contestType: ContestType.TIERED,
        picksPerTier: 1,
        countedScores: 4,
      },
    });
    expect(lockedUpdateRes.statusCode).toBe(409);
    expect(zErrorEnvelope.safeParse(lockedUpdateRes.json()).success).toBe(true);
    expect(lockedUpdateRes.json<ErrorEnvelope>().error.code).toBe('CONTEST_CONFIGURATION_LOCKED');
    const locked = await getPrisma().contestConfiguration.findUniqueOrThrow({ where: { contestId } });
    await expect(storedRulesOf(getPrisma(), locked.rulesConfigurationId)).resolves.toMatchObject({ countedScores: 5 });

    // No undo: a second press is refused rather than repeated.
    const reopenRes = await getApp().inject({
      method: 'POST',
      url: openContestUrl(leagueId, contestId),
      headers: withoutJsonBodyHeaders(ownerHeaders),
    });
    expect(reopenRes.statusCode).toBe(409);
    expect(reopenRes.json<ErrorEnvelope>().error.code).toBe('CONTEST_NOT_DRAFT');

    // #4386 — the contest's own answer says so before either press: it can be neither opened nor deleted.
    const deleteRes = await getApp().inject({ method: 'DELETE', url: API_ROUTES.contests.detail(contestId), headers: withoutJsonBodyHeaders(ownerHeaders) });
    expect(deleteRes.json<ErrorEnvelope>().error.code).toBe('CONTEST_DELETE_STATUS_INVALID');
    const openedRes = await getApp().inject({ method: 'GET', url: API_ROUTES.contests.detail(contestId), headers: ownerHeaders });
    expect(openedRes.json<ContestResponse>().contest).toMatchObject({ canOpen: false, canDelete: false, resultsShown: false, historyYear: null });
  });

  it('lists seeded templates, creates a contest from a selected template, names it on the offering, refuses a second of its preset on the same event with 409 CONTEST_ALREADY_RUNNING, and makes one of another preset only once it is confirmed', async () => {
    // pool-master-9y6: default tiered templates require a contest-ready field.
    await addContestReadyGolfField(80);

    const templateRes = await getApp().inject({
      method: 'GET',
      url: `${CONTEST_CONFIG_TEMPLATES_URL}?sportLeagueId=${pgaTourId}`,
      headers: ownerHeaders,
    });

    expect(templateRes.statusCode).toBe(200);
    const templates = templateRes.json<ContestConfigTemplateListResponse>().templates;
    expect(templates.length).toBeGreaterThan(0);
    expect(templates[0].contestType).toBe('TIERED');

    const defaultTemplate = templates.find(
      (template) => template.isDefault,
    );
    if (!defaultTemplate) throw new Error('No default contest template is seeded');

    await withoutEarlierContests();
    const createRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: ownerHeaders,
      payload: {
        name: 'Masters Template Contest',
        sportEventIds: [sportEventId],
        contestType: 'TIERED',
        templateId: defaultTemplate.id,
      },
    });

    expect(createRes.statusCode).toBe(201);
    const createdContest = createRes.json<ContestResponse>().contest;
    expect(createdContest.status).toBe(ContestStatus.DRAFT);
    expect(defaultTemplate.configuration.contestType).toBe(ContestType.TIERED);

    const configuration = await getPrisma().contestConfiguration.findUniqueOrThrow({
      where: { contestId: createdContest.id },
    });
    expect(await storedRulesOf(getPrisma(), configuration.rulesConfigurationId)).toMatchObject({
      contestType: ContestType.TIERED,
      picksPerTier: defaultTemplate.configuration.contestType === ContestType.TIERED ? defaultTemplate.configuration.picksPerTier : undefined,
    });
    expect(configuration.templateId).toBe(defaultTemplate.id);

    // A league runs one contest of a format on the same slots (#3460): the offering names it, and a second is refused.
    const offeringsRes = await getApp().inject({ method: 'GET', url: `/api/v1/leagues/${leagueId}/contest-management/offerings?sportEventId=${sportEventId}`, headers: ownerHeaders });
    expect(offeringsRes.statusCode).toBe(200);
    const running = expectDefined(ContestOfferingListResponseSchema.parse(offeringsRes.json()).offerings
      .find((offering) => offering.templateId === defaultTemplate.id && offering.sportEventId === sportEventId));
    expect(running.existingContestId).toBe(createdContest.id);
    const secondRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: ownerHeaders,
      payload: { name: 'Masters Template Contest Again', sportEventIds: [sportEventId], contestType: 'TIERED', templateId: defaultTemplate.id },
    });
    expect(secondRes.statusCode).toBe(409);
    expect(secondRes.json<ErrorEnvelope>().error).toMatchObject({ code: 'CONTEST_ALREADY_RUNNING' });
    expect(await getPrisma().contest.count({ where: { leagueId, name: 'Masters Template Contest Again' } })).toBe(0);

    // Another preset of the format on the same event (#3468): its offering warns of the first, a
    // create is refused until it confirms it, then made.
    const otherPreset = expectDefined(templates.find((template) => template.contestType === ContestType.TIERED && template.id !== defaultTemplate.id));
    const warning = expectDefined(ContestOfferingListResponseSchema.parse(offeringsRes.json()).offerings
      .find((offering) => offering.templateId === otherPreset.id && offering.sportEventId === sportEventId));
    expect([warning.existingContestId, warning.sameFormatRunning]).toEqual([null, [{ contestId: createdContest.id, templateId: defaultTemplate.id }]]);
    const otherPayload = { name: 'Masters All Count', sportEventIds: [sportEventId], contestType: 'TIERED', templateId: otherPreset.id };
    const unconfirmedRes = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.contests(leagueId), headers: ownerHeaders, payload: otherPayload });
    expect(unconfirmedRes.statusCode).toBe(409);
    expect(unconfirmedRes.json<ErrorEnvelope>().error).toMatchObject({ code: 'CONTEST_SAME_FORMAT_RUNNING' });
    const confirmedRes = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.contests(leagueId), headers: ownerHeaders, payload: { ...otherPayload, confirmedSameFormatContestIds: [createdContest.id] } });
    expect(confirmedRes.statusCode).toBe(201);
  });

  it('rejects unsupported legacy contest-management payloads', async () => {
    const createRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: ownerHeaders,
      payload: {
        name: 'Invalid Masters Pick 6',
        sportEventIds: [sportEventId],
        contestType: 'TIERED',
        templateId: templateIds.TIERED,
        configuration: {
          contestType: 'BUDGET_PICK',
        },
      },
    });

    expect(createRes.statusCode).toBe(400);
    const body = createRes.json<unknown>();
    expect(zErrorEnvelope.safeParse(body).success).toBe(true);
  });
  // #245 — the empty state is a documented 400, not a generic validation failure.
  it('refuses a create naming neither a template nor a configuration with CONTEST_CONFIGURATION_REQUIRED', async () => {
    const createRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: ownerHeaders,
      payload: {
        name: 'Empty Create',
        sportEventIds: [sportEventId],
        contestType: 'TIERED',
      },
    });

    expect(createRes.statusCode).toBe(400);
    const body = createRes.json<ErrorEnvelope>();
    expect(zErrorEnvelope.safeParse(body).success).toBe(true);
    expect(body.error.code).toBe('CONTEST_CONFIGURATION_REQUIRED');
  });

  // #245 — a contest type with no typed configuration yet is refused at the schema.
  it('refuses a contest type that is not one of the enum\'s values with 400', async () => {
    const createRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: ownerHeaders,
      payload: {
        name: 'Last Man Standing Create',
        sportEventIds: [sportEventId],
        contestType: 'LAST_MAN_STANDING',
        templateId: templateIds.TIERED,
        configuration: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: null },
      },
    });

    expect(createRes.statusCode).toBe(400);
    expect(zErrorEnvelope.safeParse(createRes.json()).success).toBe(true);
  });

  it('refuses PICK_EM sent with a tiered template as a ROSTER contest with 422 CONTEST_CONFIGURATION_INVALID, the template being for another contest type, creating nothing', async () => {
    const createRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: ownerHeaders,
      payload: {
        name: 'Pick Em As Roster',
        sportEventIds: [sportEventId],
        contestType: 'PICK_EM',
        templateId: templateIds.TIERED,
        configuration: { contestType: 'PICK_EM', mode: 'STRAIGHT_UP', maxEntriesPerSquad: null },
      },
    });

    expect(createRes.statusCode).toBe(422);
    expect(zErrorEnvelope.parse(createRes.json()).error.code).toBe('CONTEST_CONFIGURATION_INVALID');
    await expect(getPrisma().contest.count({ where: { leagueId, name: 'Pick Em As Roster' } })).resolves.toBe(0);
  });

  it('refuses a budget contest whose rules are tiered with 422 CONTEST_RULES_CONTEST_TYPE_MISMATCH', async () => {
    const createRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: ownerHeaders,
      payload: {
        name: 'Budget Create',
        sportEventIds: [sportEventId],
        contestType: 'BUDGET_PICK',
        templateId: templateIds.BUDGET_PICK,
        configuration: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: null },
      },
    });

    expect(createRes.statusCode).toBe(422);
    expect(createRes.json<ErrorEnvelope>().error.code).toBe('CONTEST_RULES_CONTEST_TYPE_MISMATCH');
  });

  it("refuses a contest from another sport league's own template with 422 CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH, and lists that template only for its league", async () => {
    const prisma = getPrisma();
    const otherLeague = await prisma.sportLeague.create({
      data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId, name: `LPGA-style ${randomUUID().slice(0, 8)}` },
    });
    const leagueTemplate = await prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(prisma),
        sportLeagueId: otherLeague.id,
        coverageMode: 'ONE_SLOT',
        contestType: 'TIERED',
        templateKey: `itest-league-${randomUUID().slice(0, 8)}`,
        name: 'LPGA-style preset',
        description: 'Another league\'s own template',
        sortOrder: 99,
        rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }),
      },
    });
    try {
      const createRes = await getApp().inject({
        method: 'POST',
        url: API_ROUTES.leagues.contests(leagueId),
        headers: ownerHeaders,
        payload: {
          name: 'Other League Template',
          sportEventIds: [sportEventId],
          contestType: 'TIERED',
          templateId: leagueTemplate.id,
        },
      });
      expect(createRes.statusCode).toBe(422);
      expect(createRes.json<ErrorEnvelope>().error.code).toBe('CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH');

      const event = await prisma.sportEvent.findUniqueOrThrow({
        where: { id: sportEventId },
        select: { sportLeagueId: true },
      });
      const listFor = async (sportLeagueId: string) => (await getApp().inject({
        method: 'GET',
        url: `${CONTEST_CONFIG_TEMPLATES_URL}?sportLeagueId=${sportLeagueId}`,
        headers: ownerHeaders,
      })).json<ContestConfigTemplateListResponse>().templates.map((template) => template.id);
      expect(await listFor(otherLeague.id)).toContain(leagueTemplate.id);
      expect(await listFor(event.sportLeagueId)).not.toContain(leagueTemplate.id);
    } finally {
      await prisma.contestConfigTemplate.delete({ where: { id: leagueTemplate.id } });
    }
  });

  it('refuses a budget contest on an event with no prices with 409 CONTEST_EVENT_NOT_PRICED', async () => {
    const createRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: ownerHeaders,
      payload: {
        name: 'Unpriced Budget Create',
        sportEventIds: [sportEventId],
        contestType: 'BUDGET_PICK',
        templateId: templateIds.BUDGET_PICK,
        configuration: { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4, maxEntriesPerSquad: null },
      },
    });

    expect(createRes.statusCode).toBe(409);
    expect(createRes.json<ErrorEnvelope>().error.code).toBe('CONTEST_EVENT_NOT_PRICED');
  });

  // #245 — template plus configuration: the template is provenance, the configuration is whole.
  it('creates from a template with a supplied configuration replacing the template configuration', async () => {
    await addContestReadyGolfField(80);
    const templatesRes = await getApp().inject({
      method: 'GET',
      url: `${CONTEST_CONFIG_TEMPLATES_URL}?sportLeagueId=${pgaTourId}`,
      headers: ownerHeaders,
    });
    const defaultTemplate = templatesRes.json<ContestConfigTemplateListResponse>().templates.find(
      (template) => template.isDefault,
    );
    if (!defaultTemplate) throw new Error('No default contest template is seeded');

    await withoutEarlierContests();
    const createRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: ownerHeaders,
      payload: {
        name: 'Masters Template Override',
        sportEventIds: [sportEventId],
        contestType: 'TIERED',
        templateId: defaultTemplate.id,
        configuration: {
          contestType: ContestType.TIERED,
          picksPerTier: 1,
          countedScores: 3,
          maxEntriesPerSquad: null,
        },
      },
    });

    expect(createRes.statusCode).toBe(201);
    const configuration = await getPrisma().contestConfiguration.findUniqueOrThrow({
      where: { contestId: createRes.json<ContestResponse>().contest.id },
    });
    expect(configuration.templateId).toBe(defaultTemplate.id);
    expect(await storedRulesOf(getPrisma(), configuration.rulesConfigurationId)).toEqual({
      contestType: ContestType.TIERED,
      picksPerTier: 1,
      countedScores: 3,
    });
  });

  describe('a draft contest is the commissioner\'s alone until it is opened (#117)', () => {
    let memberHeaders: Record<string, string>;

    async function createDraft(name: string): Promise<string> {
      await withoutEarlierContests();
      const createRes = await getApp().inject({
        method: 'POST',
        url: API_ROUTES.leagues.contests(leagueId),
        headers: ownerHeaders,
        payload: {
          name,
          sportEventIds: [sportEventId],
          contestType: 'TIERED',
          templateId: templateIds.TIERED,
          configuration: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: null },
        },
      });
      expect(createRes.statusCode).toBe(201);
      return createRes.json<ContestResponse>().contest.id;
    }

    beforeAll(async () => {
      const member = await createTestUser({ displayName: 'Contest Management Member' });
      memberHeaders = member.headers;
      await getPrisma().leagueMembership.create({
        data: {
          leagueId,
          userId: member.user.id,
          role: 'MEMBER',
          status: 'ACTIVE',
          joinedAt: new Date(),
        },
      });
    });

    it('hides a draft from a member\'s contest list and answers its detail read 404, while the commissioner sees both', async () => {
      const draftId = await createDraft('Hidden Draft');

      const memberList = await getApp().inject({
        method: 'GET',
        url: API_ROUTES.leagues.contests(leagueId),
        headers: memberHeaders,
      });
      expect(memberList.statusCode).toBe(200);
      expect(memberList.json<ContestListResponse>().contests.map((contest) => contest.id))
        .not.toContain(draftId);

      const memberDetail = await getApp().inject({
        method: 'GET',
        url: API_ROUTES.contests.detail(draftId),
        headers: memberHeaders,
      });
      expect(memberDetail.statusCode).toBe(404);
      expect(memberDetail.json<ErrorEnvelope>().error.code).toBe('CONTEST_NOT_FOUND');

      const ownerList = await getApp().inject({
        method: 'GET',
        url: API_ROUTES.leagues.contests(leagueId),
        headers: ownerHeaders,
      });
      expect(ownerList.json<ContestListResponse>().contests.map((contest) => contest.id))
        .toContain(draftId);
      const ownerDetail = await getApp().inject({
        method: 'GET',
        url: API_ROUTES.contests.detail(draftId),
        headers: ownerHeaders,
      });
      expect(ownerDetail.statusCode).toBe(200);
    });

    it('leaves a draft out of what holds a championship year open for a member, while the commissioner still sees it named there', async () => {
      const draftId = await createDraft('Hidden From The Calendar');
      const heldOpenBy = async (headers: Record<string, string>) => {
        const response = await getApp().inject({ method: 'GET', url: `/api/v1/leagues/${leagueId}/championship/calendar`, headers });
        expect(response.statusCode).toBe(200);
        return response.json<ChampionshipCalendarResponse>().years.flatMap((year) => year.unfinishedContests);
      };

      expect(await heldOpenBy(ownerHeaders)).toEqual([{ contestId: draftId, name: 'Hidden From The Calendar' }]);
      expect(await heldOpenBy(memberHeaders)).toEqual([]);
    });

    it('refuses a member opening a draft with 403 and leaves it a draft; once the commissioner opens it, the member sees it', async () => {
      const draftId = await createDraft('Member Cannot Open');

      const memberOpen = await getApp().inject({
        method: 'POST',
        url: openContestUrl(leagueId, draftId),
        headers: withoutJsonBodyHeaders(memberHeaders),
      });
      expect(memberOpen.statusCode).toBe(403);
      await expect(getPrisma().contest.findUniqueOrThrow({ where: { id: draftId } }))
        .resolves.toMatchObject({ status: ContestStatus.DRAFT });

      const ownerOpen = await getApp().inject({
        method: 'POST',
        url: openContestUrl(leagueId, draftId),
        headers: withoutJsonBodyHeaders(ownerHeaders),
      });
      expect(ownerOpen.statusCode).toBe(200);
      expect(ContestManagementResponseSchema.safeParse(ownerOpen.json()).success).toBe(true);

      const memberDetail = await getApp().inject({
        method: 'GET',
        url: API_ROUTES.contests.detail(draftId),
        headers: memberHeaders,
      });
      expect(memberDetail.statusCode).toBe(200);
      expect(memberDetail.json<ContestResponse>().contest.status).toBe(ContestStatus.OPEN);
    });

    it('writes a new contest and its configuration all or none: a configuration that cannot be written leaves no contest behind', async () => {
      const draftId = await createDraft('Shape To Copy');
      const prisma = getPrisma();
      const draft = await prisma.contest.findUniqueOrThrow({ where: { id: draftId }, include: { seasonSlots: true } });
      // The copy is the league's only contest on its slots, so it is refused for its configuration alone.
      await withoutEarlierContests();
      const contestCount = await prisma.contest.count({ where: { leagueId } });
      const repo = integrationAdapters().contests;

      await expect(repo.create({
        leagueId,
        name: 'Half Written',
        contestType: ContestType.TIERED,
        sportLeagueSeasonId: draft.sportLeagueSeasonId,
        championshipYear: draft.championshipYear,
        seasonSlotIds: draft.seasonSlots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId),
        // A template that does not exist: the configuration's write fails.
        configuration: {
          templateId: randomUUID(),
          rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
          maxEntriesPerSquad: 1,
          scoring: TEST_SCORING,
          tiebreaker: null,
        },
      }, { sportLeaguesPerYear: null }, new Date(), [])).rejects.toThrow();

      await expect(prisma.contest.count({ where: { leagueId } })).resolves.toBe(contestCount);
    });

    it('answers 404 CONTEST_NOT_FOUND when a commissioner of another league reads or changes this league\'s contest through their own league\'s path, and the contest stays unchanged', async () => {
      const draftId = await createDraft('Other League Cannot Touch');
      const before = await getPrisma().contestConfiguration.findFirstOrThrow({ where: { contestId: draftId } });
      const outsider = await createTestUser({ displayName: 'Other League Commissioner' });
      const otherLeagueRes = await getApp().inject({
        method: 'POST',
        url: API_ROUTES.leagues.create,
        headers: outsider.headers,
        payload: buildCreateLeaguePayload('Other Contest Management League'),
      });
      expect(otherLeagueRes.statusCode).toBe(201);
      const otherLeagueId = otherLeagueRes.json<LeagueContextResponse>().league.id;

      const readRes = await getApp().inject({
        method: 'GET',
        url: API_ROUTES.contestManagement.detail(otherLeagueId, draftId),
        headers: outsider.headers,
      });
      expect(readRes.statusCode).toBe(404);
      expect(readRes.json<ErrorEnvelope>().error.code).toBe('CONTEST_NOT_FOUND');

      const updateRes = await getApp().inject({
        method: 'PUT',
        url: API_ROUTES.contestManagement.configuration(otherLeagueId, draftId),
        headers: outsider.headers,
        payload: { maxEntriesPerSquad: 7, contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 },
      });
      expect(updateRes.statusCode).toBe(404);
      expect(updateRes.json<ErrorEnvelope>().error.code).toBe('CONTEST_NOT_FOUND');
      const after = await getPrisma().contestConfiguration.findFirstOrThrow({ where: { contestId: draftId } });
      expect(after.maxEntriesPerSquad).toBe(before.maxEntriesPerSquad);
      expect(after.updatedAt).toEqual(before.updatedAt);
    });

    it('refuses opening a draft whose event start time has passed with 409 CONTEST_EVENT_ALREADY_STARTED, and it stays a draft', async () => {
      const draftId = await createDraft('Too Late Draft');
      const prisma = getPrisma();
      const { startDate } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId } });
      await moveEventStart(prisma, sportEventId, new Date(Date.now() - 60 * 1000));
      try {
        const openRes = await getApp().inject({
          method: 'POST',
          url: openContestUrl(leagueId, draftId),
          headers: withoutJsonBodyHeaders(ownerHeaders),
        });
        expect(openRes.statusCode).toBe(409);
        expect(openRes.json<ErrorEnvelope>().error.code).toBe('CONTEST_EVENT_ALREADY_STARTED');
        await expect(prisma.contest.findUniqueOrThrow({ where: { id: draftId } }))
          .resolves.toMatchObject({ status: ContestStatus.DRAFT });
      } finally {
        await moveEventStart(prisma, sportEventId, startDate);
      }
    });

    it('refuses opening a draft whose event was moved back to a draft with 409 SPORT_EVENT_NOT_RELEASED, and it stays a draft', async () => {
      const draftId = await createDraft('Unreleased Draft');
      const prisma = getPrisma();
      const { status } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId } });
      await prisma.sportEvent.update({ where: { id: sportEventId }, data: { status: SportEventStatus.DRAFT } });
      try {
        const openRes = await getApp().inject({
          method: 'POST',
          url: openContestUrl(leagueId, draftId),
          headers: withoutJsonBodyHeaders(ownerHeaders),
        });
        expect(openRes.statusCode).toBe(409);
        expect(openRes.json<ErrorEnvelope>().error.code).toBe('SPORT_EVENT_NOT_RELEASED');
        await expect(prisma.contest.findUniqueOrThrow({ where: { id: draftId } }))
          .resolves.toMatchObject({ status: ContestStatus.DRAFT });
      } finally {
        await prisma.sportEvent.update({ where: { id: sportEventId }, data: { status } });
      }
    });
  });

  // #2984, #3977 — each template question is its own route: the League page's list by sport
  // league, Create contest's choices on an event's slots, and the contest types catalog. A list
  // asked without a sport league, or choices without a slot, is refused by the query schema.
  it('answers the League page\'s list, Create contest\'s choices and each contest types page each on its own route, and refuses a list or choices query missing what it needs with 400 FST_ERR_VALIDATION', async () => {
    const get = async (url: string) => getApp().inject({ method: 'GET', url, headers: ownerHeaders });
    const covered = await getPrisma().contestConfigTemplateSlot.findFirstOrThrow({
      where: { sportLeagueId: pgaTourId, template: { active: true } },
      select: { templateId: true, sportLeagueCompetitionSlotId: true },
    });

    const leaguePage = await get(`${CONTEST_CONFIG_TEMPLATES_URL}?sportLeagueId=${pgaTourId}`);
    expect(leaguePage.statusCode).toBe(200);
    expect(new Set(leaguePage.json<ContestConfigTemplateListResponse>().templates.map((template) => template.sportLeagueId))).toEqual(new Set([pgaTourId]));

    const choices = await get(`${CONTEST_CONFIG_TEMPLATES_URL}choices?sportLeagueId=${pgaTourId}&slotDefinitionIds=${covered.sportLeagueCompetitionSlotId}`);
    expect(choices.statusCode).toBe(200);
    const chosen = choices.json<ContestConfigTemplateChoiceListResponse>().templates;
    expect(chosen.map((template) => template.id)).toContain(covered.templateId);
    expect(chosen.every((template) => template.active && template.sportLeagueId === pgaTourId && !('slots' in template))).toBe(true);

    const contestTypes = await get(`${CONTEST_CONFIG_TEMPLATES_URL}contest-types`);
    expect(contestTypes.statusCode).toBe(200);
    const pga = contestTypes.json<ContestTypesCatalogResponse>().sports.flatMap((sport) => sport.leagues).find((league) => league.sportLeagueId === pgaTourId);
    expect(pga?.tiles.flatMap((tile) => [tile.featured.id, ...tile.variations.map((setup) => setup.id)])).toContain(covered.templateId);

    const howToPlay = await get(`${CONTEST_CONFIG_TEMPLATES_URL}how-to-play`);
    expect(howToPlay.statusCode).toBe(200);
    const pgaFormats = howToPlay.json<HowToPlayCatalogResponse>().sports.flatMap((sport) => sport.leagues).find((league) => league.sportLeagueId === pgaTourId)?.tiles;
    expect(pgaFormats?.map((tile) => tile.contestType)).toEqual(pga?.tiles.map((tile) => tile.contestType));
    expect(pgaFormats?.every((tile) => !('variations' in tile) && tile.featured.sportLeagueId === pgaTourId)).toBe(true);
    // Each way to play names the PGA TOUR under golf exactly when the league's own tiles hold it, and every count is its list's length.
    const answer = howToPlay.json<HowToPlayCatalogResponse>();
    const offeredByPga = answer.waysToPlay.filter((way) => way.sports.some((sport) => sport.sport === Sport.GOLF && sport.leagueNames.includes('PGA TOUR'))).map((way) => way.contestType);
    expect([...offeredByPga].sort()).toEqual(pgaFormats?.map((tile) => tile.contestType).sort());
    expect(answer.sports.map((sport) => sport.contestTypeCount)).toEqual(answer.sports.map((sport) => sport.tiles.length));
    expect(contestTypes.json<ContestTypesCatalogResponse>().sports.map((sport) => sport.contestTypeCount))
      .toEqual(contestTypes.json<ContestTypesCatalogResponse>().sports.map((sport) => sport.leagues.flatMap((league) => league.tiles).length));

    for (const url of [CONTEST_CONFIG_TEMPLATES_URL, `${CONTEST_CONFIG_TEMPLATES_URL}choices?sportLeagueId=${pgaTourId}`, `${CONTEST_CONFIG_TEMPLATES_URL}choices?slotDefinitionIds=${covered.sportLeagueCompetitionSlotId}`]) {
      const refused = await get(url);
      expect([url, refused.statusCode, refused.json<ErrorEnvelope>().error.code]).toEqual([url, 400, 'FST_ERR_VALIDATION']);
    }
  });

  // #245 / A11 — templates are a global object: anyone reads them, no league membership involved,
  // and since #803 no session either, for the public How to Play page. Changing one stays root-admin.
  it('lists templates for a signed-in caller and a signed-out visitor alike, and refuses a signed-out update', async () => {
    const outsider = await createTestUser({ displayName: 'Template Reader' });
    const readRes = await getApp().inject({
      method: 'GET',
      url: `${CONTEST_CONFIG_TEMPLATES_URL}?sportLeagueId=${pgaTourId}`,
      headers: outsider.headers,
    });
    expect(readRes.statusCode).toBe(200);
    const templates = readRes.json<ContestConfigTemplateListResponse>().templates;
    expect(templates.length).toBeGreaterThan(0);

    const anonymousRes = await getApp().inject({
      method: 'GET',
      url: `${CONTEST_CONFIG_TEMPLATES_URL}?sportLeagueId=${pgaTourId}`,
    });
    expect(anonymousRes.statusCode).toBe(200);
    expect(anonymousRes.json<ContestConfigTemplateListResponse>().templates).toEqual(templates);

    const [template] = templates;
    const anonymousUpdateRes = await getApp().inject({
      method: 'PUT',
      url: `${CONTEST_CONFIG_TEMPLATES_URL}${expectDefined(template).id}`,
      payload: { name: 'Renamed by a visitor' },
    });
    expect(anonymousUpdateRes.statusCode).toBe(401);
  });
});
