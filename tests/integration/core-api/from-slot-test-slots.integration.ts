/**
 * A FROM_SLOT contest on test slots over HTTP against real Postgres (#2855): QA holds many test
 * slots of one slot definition, one per test-data load, and a contest started on one of them
 * covers only the test slots its own chosen events hold, in the order they start. Before the fix
 * it also covered a stranger's test slot of the same definition, and with no date tie-break
 * between slots of one definition it could start at the later of its own two weeks. Only the
 * fixture rows a test-data load writes are inserted; the contest is made through the route. The
 * same weeks show contest create and open costing one statement count over 2 events and 20 (#3738).
 * No mocks of the database.
 */
import { expect } from '@jest/globals';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ContestType, ParticipantType, ScoringDefinition, Sport, SportEventStatus, TemplateCoverageMode } from '@poolmaster/shared/domain';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ContestManagementResponse, ContestResponse, LeagueContextResponse } from '@poolmaster/shared/dto';
import { expectSameStatementCount } from '../query-scaling';
import { freshEventEdition } from '../../support/event-edition';
import { LEVEL_TEST_DEFINITION_KEY, linkTestSlot, testSlotIdIn, withTestDefinition } from '../../support/test-slots';
import { createEventOnSlots } from '../../support/slotted-events';
import { adaptersOver, seedUnit } from '../../support/adapters-over';
import { copiedTemplateRulesConfigurationId } from '../../support/rules-configuration';
import { copiedTemplateScoringConfigurationId, newTemplateScoringConfigurationId } from '../../support/scoring-configuration';
import { createMatchRow } from '../../support/match-rows';
import { COVERING_TEMPLATE_KEY } from '../../support/sync-slots';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { priceTierSetIn, samePriceForEverySize } from '../../support/budget-pricing';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  deliverQueuedEmailAlone,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';

const YEAR = 2026;
const DAY = 24 * 60 * 60 * 1000;

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * A football sport league with one test week definition and a FROM_SLOT survivor setup listing
 * it, its scoring and rules copied from the NFL's seeded survivor setup. The setup's key is the
 * one test cleanup removes, which takes the league with it, so no later suite lists the setup.
 */
async function survivorLeague(contestType: typeof ContestType.SURVIVOR | typeof ContestType.PICK_EM = ContestType.SURVIVOR) {
  return coveringLeague({
    contestType, coverageMode: TemplateCoverageMode.FROM_SLOT,
    // A pick'em picked straight up, so its weeks need no spreads.
    seededTemplate: { contestType, sportLeague: { name: 'NFL' }, ...(contestType === ContestType.PICK_EM && { scoringConfiguration: { gamePoints: { is: { pickBasis: 'STRAIGHT_UP' } } } }) },
  });
}

/**
 * A sport league (football unless `sport` names another) with one test definition and a setup of
 * `contestType` covering by `coverageMode` that lists it, its scoring and rules copied from the
 * first seeded setup `seededTemplate` finds. Its key is the one test cleanup removes.
 */
async function coveringLeague(input: { sport?: Sport; contestType: ContestType; coverageMode: TemplateCoverageMode; seededTemplate: Prisma.ContestConfigTemplateWhereInput }) {
  const prisma = getPrisma();
  const sportLeague = await insertTestSportLeague(prisma, { sport: input.sport ?? Sport.FOOTBALL, name: `From Slot ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
  const definitionId = await withTestDefinition(prisma, sportLeague.id, LEVEL_TEST_DEFINITION_KEY);
  const seeded = await prisma.contestConfigTemplate.findFirstOrThrow({ where: input.seededTemplate, orderBy: { templateKey: 'asc' } });
  const template = await prisma.contestConfigTemplate.create({
    data: {
      sportLeagueId: sportLeague.id, contestType: input.contestType, coverageMode: input.coverageMode, active: true,
      templateKey: COVERING_TEMPLATE_KEY, name: 'Covering', description: 'A test setup.', sortOrder: 1,
      scoringConfigurationId: await copiedTemplateScoringConfigurationId(prisma, seeded.scoringConfigurationId),
      rulesConfigurationId: await copiedTemplateRulesConfigurationId(prisma, seeded.rulesConfigurationId),
    },
    select: { id: true },
  });
  await prisma.contestConfigTemplateSlot.create({ data: { sportLeagueId: sportLeague.id, templateId: template.id, sportLeagueCompetitionSlotId: definitionId } });
  return { sportLeagueId: sportLeague.id, templateId: template.id };
}

/**
 * A football sport league with one test knockout definition (TEST_EVENT, a TOURNAMENT slot) and a
 * FROM_SLOT tiered setup listing it, scored by knockout round points, its rules copied from a
 * seeded tiered setup. Its key is the one test cleanup removes, as `survivorLeague`'s is.
 */
async function knockoutTieredLeague() {
  const prisma = getPrisma();
  const sportLeague = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Knockout ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
  const definitionId = await withTestDefinition(prisma, sportLeague.id);
  const seeded = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { contestType: ContestType.TIERED }, orderBy: { templateKey: 'asc' } });
  const template = await prisma.contestConfigTemplate.create({
    data: {
      sportLeagueId: sportLeague.id, contestType: ContestType.TIERED, coverageMode: TemplateCoverageMode.FROM_SLOT, active: true,
      templateKey: COVERING_TEMPLATE_KEY, name: 'Knockout tiered', description: 'A test tiered setup scored by knockout round points.', sortOrder: 1,
      scoringConfigurationId: await newTemplateScoringConfigurationId(prisma, { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } }),
      rulesConfigurationId: await copiedTemplateRulesConfigurationId(prisma, seeded.rulesConfigurationId),
    },
    select: { id: true },
  });
  await prisma.contestConfigTemplateSlot.create({ data: { sportLeagueId: sportLeague.id, templateId: template.id, sportLeagueCompetitionSlotId: definitionId } });
  return { sportLeagueId: sportLeague.id, templateId: template.id };
}

/**
 * A scheduled test event, starting `days` from now, with a two-team field and one game between
 * them, on a new test slot of the league's one test week definition, made as a root admin makes
 * one (`createTestSlot`). Postgres hands back rows of one definition in id order (or the order they
 * were written), so with `idAbove` the slot is made again (deleted as a root admin deletes an unused
 * test slot) until its id sorts after that slot's: a test of a tie-break must not pass by luck.
 * With `secondSlot` the event also covers a test slot three days later.
 */
async function testWeek(sportLeagueId: string, days: number, idAbove?: string, { game = true, secondSlot = false }: { game?: boolean; secondSlot?: boolean } = {}) {
  const prisma = getPrisma();
  const edition = await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId, championshipYear: YEAR });
  const startDate = new Date(Date.now() + days * DAY);
  const seasons = adaptersOver(prisma).sportLeagueSeasons;
  let seasonSlotId = await testSlotIdIn(prisma, sportLeagueId, edition.sportLeagueSeasonId, startDate);
  while (idAbove !== undefined && seasonSlotId < idAbove) {
    const passed = seasonSlotId;
    await seedUnit(prisma, () => seasons.deleteTestSlot(passed));
    seasonSlotId = await testSlotIdIn(prisma, sportLeagueId, edition.sportLeagueSeasonId, startDate);
  }
  const event = await createEventOnSlots(prisma, { ...edition, name: `Test week ${randomUUID().slice(0, 8)}`, status: SportEventStatus.SCHEDULED, seasonSlotIds: [seasonSlotId], rounds: 1 });
  if (secondSlot) await linkTestSlot(prisma, { ...event, startDate: new Date(startDate.getTime() + 3 * DAY) });
  const teams = await prisma.sportLeagueParticipant.createManyAndReturn({
    data: ['Home', 'Away'].map((name) => ({ sportLeagueId, name: `${name} ${randomUUID().slice(0, 8)}`, participantType: ParticipantType.TEAM })),
    select: { id: true },
  });
  const sides = await prisma.sportEventParticipant.createManyAndReturn({ data: teams.map((team) => ({ sportEventId: event.id, participantId: team.id })), select: { id: true } });
  if (!game) return { eventId: event.id, seasonSlotId };
  // A survivor week is picked from its games.
  const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
  await createMatchRow(prisma, {
    sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1,
    teams: [sides[0].id, sides[1].id], isNeutralSite: false, scheduledDate: startDate,
  });
  return { eventId: event.id, seasonSlotId };
}

/** A survivor contest made through the route on the events, from the starting slot when one is given; answers the Season slots it covers, in order. */
async function coveredBySurvivor(templateId: string, sportEventIds: readonly string[], startingSlotId?: string): Promise<string[]> {
  const commissioner = await createTestUser({ displayName: 'From Slot Commissioner' });
  const league = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(`From Slot Pool ${randomUUID().slice(0, 8)}`) });
  expect(league.statusCode).toBe(201);
  const leagueId = league.json<LeagueContextResponse>().league.id;
  const created = await getApp().inject({
    method: 'POST', url: `/api/v1/leagues/${leagueId}/contests/`, headers: commissioner.headers,
    payload: { name: 'Survivor', sportEventIds, contestType: ContestType.SURVIVOR, templateId, ...(startingSlotId !== undefined && { startingSlotId }) },
  });
  expect([created.statusCode, created.statusCode === 201 ? '' : created.body]).toEqual([201, '']);
  return created.json<ContestResponse>().contest.coveredSlots.map((slot) => slot.seasonSlotId);
}

describe('FROM_SLOT coverage on test slots of one definition (#2855)', () => {
  it('covers only the starting test slot, never a stranger\'s later test slot of the same definition made after it', async () => {
    const { sportLeagueId, templateId } = await survivorLeague();
    const mine = await testWeek(sportLeagueId, 7);
    await testWeek(sportLeagueId, 14, mine.seasonSlotId);

    expect(await coveredBySurvivor(templateId, [mine.eventId])).toEqual([mine.seasonSlotId]);
  });

  it('covers both test weeks of its own two events when started at the earlier, even when the later was made first', async () => {
    const { sportLeagueId, templateId } = await survivorLeague();
    const later = await testWeek(sportLeagueId, 14);
    const earlier = await testWeek(sportLeagueId, 7, later.seasonSlotId);

    expect(await coveredBySurvivor(templateId, [later.eventId, earlier.eventId], earlier.seasonSlotId)).toEqual([earlier.seasonSlotId, later.seasonSlotId]);
  });
});

describe('Contest create and open over many events (#3738)', () => {
  /** A commissioner's league and a survivor (or pick'em) setup over `weeks` test weeks, a week apart. */
  async function survivorWeeks(weeks: number, contestType: typeof ContestType.SURVIVOR | typeof ContestType.PICK_EM = ContestType.SURVIVOR) {
    const { sportLeagueId, templateId } = await survivorLeague(contestType);
    const events: string[] = [];
    for (let week = 1; week <= weeks; week += 1) events.push((await testWeek(sportLeagueId, 7 * week)).eventId);
    const commissioner = await createTestUser({ displayName: 'Many Weeks Commissioner' });
    const league = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(`Many Weeks ${randomUUID().slice(0, 8)}`) });
    expect(league.statusCode).toBe(201);
    return { templateId, contestType, sportEventIds: events, headers: commissioner.headers, leagueId: league.json<LeagueContextResponse>().league.id };
  }
  const createOn = (fixture: Awaited<ReturnType<typeof survivorWeeks>>) => getApp().inject({
    method: 'POST', url: `/api/v1/leagues/${fixture.leagueId}/contests/`, headers: fixture.headers,
    payload: { name: 'Covering', sportEventIds: fixture.sportEventIds, contestType: fixture.contestType, templateId: fixture.templateId },
  });

  it('creates a pick\'em contest over 20 events with the same statements as over 2: every event\'s covered games are counted in one read', async () => {
    await expectSameStatementCount({
      seed: (weeks) => survivorWeeks(weeks, ContestType.PICK_EM),
      call: createOn,
      rowsShown: (created) => {
        expect([created.statusCode, created.statusCode === 201 ? '' : created.body]).toEqual([201, '']);
        return created.json<ContestResponse>().contest.sportEvents.length;
      },
    });
  });

  it('creates a contest over 20 events with the same statements as over 2: the chosen events are read together, never one at a time', async () => {
    await expectSameStatementCount({
      seed: survivorWeeks,
      call: createOn,
      rowsShown: (created) => {
        expect([created.statusCode, created.statusCode === 201 ? '' : created.body]).toEqual([201, '']);
        return created.json<ContestResponse>().contest.sportEvents.length;
      },
    });
  });

  it('creates a tiered contest scored by knockout round points over 20 knockout events of two slots with the same statements as over 2: each event\'s games, rounds and set slot are read together', async () => {
    await expectSameStatementCount({
      route: 'POST /api/v1/leagues/{id}/contests/',
      seed: async (events) => {
        const { sportLeagueId, templateId } = await knockoutTieredLeague();
        const sportEventIds: string[] = [];
        // No knockout game placed yet, so whether each plays a knockout is read from its rounds.
        for (let index = 1; index <= events; index += 1) sportEventIds.push((await testWeek(sportLeagueId, 7 * index, undefined, { game: false, secondSlot: true })).eventId);
        const commissioner = await createTestUser({ displayName: 'Knockout Commissioner' });
        const league = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(`Knockout ${randomUUID().slice(0, 8)}`) });
        expect(league.statusCode).toBe(201);
        return { templateId, sportEventIds, headers: commissioner.headers, leagueId: league.json<LeagueContextResponse>().league.id };
      },
      call: (fixture) => getApp().inject({
        method: 'POST', url: `/api/v1/leagues/${fixture.leagueId}/contests/`, headers: fixture.headers,
        payload: { name: 'Knockout tiered', sportEventIds: fixture.sportEventIds, contestType: ContestType.TIERED, templateId: fixture.templateId },
      }),
      rowsShown: (created) => {
        expect([created.statusCode, created.statusCode === 201 ? '' : created.body]).toEqual([201, '']);
        return created.json<ContestResponse>().contest.sportEvents.length;
      },
    });
  });

  it('opens a contest over 20 events with the same statements as over 2: the events and their cutoffs are read together', async () => {
    await expectSameStatementCount({
      seed: async (weeks) => {
        const fixture = await survivorWeeks(weeks);
        const created = await createOn(fixture);
        expect([created.statusCode, created.statusCode === 201 ? '' : created.body]).toEqual([201, '']);
        return { ...fixture, contestId: created.json<ContestResponse>().contest.id };
      },
      call: async (fixture) => {
        const opened = await getApp().inject({
          method: 'POST', url: `${API_ROUTES.contestManagement.detail(fixture.leagueId, fixture.contestId)}/open`, headers: withoutJsonBodyHeaders(fixture.headers),
        });
        // The opening's own email is sent in both counts, never in one by the sender's timing.
        await deliverQueuedEmailAlone();
        return opened;
      },
      rowsShown: (opened) => {
        expect([opened.statusCode, opened.statusCode === 200 ? '' : opened.body]).toEqual([200, '']);
        return opened.json<ContestManagementResponse>().contest.sportEvents.length;
      },
    });
  });

  it('creates a budget contest over 20 priced events with the same statements as over 2: every event\'s cap and prices are read together (#3745)', async () => {
    await expectSameStatementCount({
      seed: async (weeks: number) => {
        const prisma = getPrisma();
        const { sportLeagueId, templateId } = await coveringLeague({
          // Every event of the contest covered, scored on finish points as the marathon majors' budget setup is.
          sport: Sport.RUNNING, contestType: ContestType.BUDGET_PICK, coverageMode: TemplateCoverageMode.ALL_LISTED,
          seededTemplate: { templateKey: 'wmm-women-budget-top-10' },
        });
        const sportEventIds: string[] = [];
        for (let week = 1; week <= weeks; week += 1) {
          // A race on a test slot a week apart, four runners on its field, so each race alone fills a roster.
          const edition = await freshEventEdition(prisma, { sport: Sport.RUNNING, sportLeagueId, championshipYear: YEAR });
          const seasonSlotId = await testSlotIdIn(prisma, sportLeagueId, edition.sportLeagueSeasonId, new Date(Date.now() + 7 * week * DAY));
          const { id: eventId } = await createEventOnSlots(prisma, { ...edition, name: `Test race ${randomUUID().slice(0, 8)}`, status: SportEventStatus.SCHEDULED, seasonSlotIds: [seasonSlotId], rounds: 1 });
          const runners = await prisma.sportLeagueParticipant.createManyAndReturn({
            data: ['North', 'South', 'East', 'West'].map((name) => ({ sportLeagueId, name: `${name} ${randomUUID().slice(0, 8)}`, participantType: ParticipantType.INDIVIDUAL })),
            select: { id: true },
          });
          await prisma.sportEventParticipant.createMany({ data: runners.map((runner) => ({ sportEventId: eventId, participantId: runner.id })) });
          const { sportEventSlotId } = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: eventId, roundNumber: 1 } }, select: { sportEventSlotId: true } });
          // Every runner priced under the Standard cap.
          await priceTierSetIn(prisma, sportEventSlotId);
          const field = await prisma.sportEventParticipant.findMany({ where: { sportEventId: eventId }, select: { id: true } });
          await prisma.sportEventSlotParticipantValuation.createMany({ data: field.map((row) => ({ sportEventId: eventId, sportEventSlotId, sportEventParticipantId: row.id })) });
          await prisma.sportEventSlotParticipantPrice.createMany({ data: samePriceForEverySize(field.map((row) => ({ sportEventParticipantId: row.id, price: 1_000 }))).map((price) => ({ sportEventSlotId, ...price })) });
          sportEventIds.push(eventId);
        }
        const commissioner = await createTestUser({ displayName: 'Budget Weeks Commissioner' });
        const league = await getApp().inject({ method: 'POST', url: API_ROUTES.leagues.create, headers: commissioner.headers, payload: buildCreateLeaguePayload(`Budget Weeks ${randomUUID().slice(0, 8)}`) });
        expect(league.statusCode).toBe(201);
        return { templateId, sportEventIds, headers: commissioner.headers, leagueId: league.json<LeagueContextResponse>().league.id };
      },
      call: (fixture) => getApp().inject({
        method: 'POST', url: `/api/v1/leagues/${fixture.leagueId}/contests/`, headers: fixture.headers,
        payload: { name: 'Budget', sportEventIds: fixture.sportEventIds, contestType: ContestType.BUDGET_PICK, templateId: fixture.templateId },
      }),
      rowsShown: (created) => {
        expect([created.statusCode, created.statusCode === 201 ? '' : created.body]).toEqual([201, '']);
        return created.json<ContestResponse>().contest.sportEvents.length;
      },
    });
  });
});
