/**
 * A FROM_SLOT contest on test slots over HTTP against real Postgres (#2855): QA holds many test
 * slots of one slot definition, one per test-data load, and a contest started on one of them
 * covers only the test slots its own chosen events hold, in the order they start. Before the fix
 * it also covered a stranger's test slot of the same definition, and with no date tie-break
 * between slots of one definition it could start at the later of its own two weeks. Only the
 * fixture rows a test-data load writes are inserted; the contest is made through the route. No
 * mocks of the database.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestType, ParticipantType, Sport, SportEventStatus, TemplateCoverageMode } from '@poolmaster/shared/domain';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import type { ContestResponse, LeagueContextResponse } from '@poolmaster/shared/dto';
import { freshEventEdition } from '../../support/event-edition';
import { LEVEL_TEST_DEFINITION_KEY, testSlotDefinitionId, uniqueTestSlotLabel, withTestDefinition } from '../../support/test-slots';
import { copiedRulesConfigurationId } from '../../support/rules-configuration';
import { copiedScoringConfigurationId } from '../../support/scoring-configuration';
import { createMatchRow } from '../../support/match-rows';
import { COVERING_TEMPLATE_KEY } from '../../support/sync-slots';
import { insertTestSportLeague } from '../../support/test-sport-league';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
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
async function survivorLeague() {
  const prisma = getPrisma();
  const sportLeague = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `From Slot ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
  const definitionId = await withTestDefinition(prisma, sportLeague.id, LEVEL_TEST_DEFINITION_KEY);
  const seeded = await prisma.contestConfigTemplate.findFirstOrThrow({
    where: { contestType: ContestType.SURVIVOR, coverageMode: TemplateCoverageMode.FROM_SLOT, sportLeague: { name: 'NFL' } },
    orderBy: { templateKey: 'asc' },
  });
  const template = await prisma.contestConfigTemplate.create({
    data: {
      sportLeagueId: sportLeague.id, contestType: ContestType.SURVIVOR, coverageMode: TemplateCoverageMode.FROM_SLOT, active: true,
      templateKey: COVERING_TEMPLATE_KEY, name: 'Survivor', description: 'A test survivor setup.', sortOrder: 1,
      scoringConfigurationId: await copiedScoringConfigurationId(prisma, seeded.scoringConfigurationId),
      rulesConfigurationId: await copiedRulesConfigurationId(prisma, seeded.rulesConfigurationId),
    },
    select: { id: true },
  });
  await prisma.contestConfigTemplateSlot.create({ data: { sportLeagueId: sportLeague.id, templateId: template.id, sportLeagueCompetitionSlotId: definitionId } });
  return { sportLeagueId: sportLeague.id, templateId: template.id };
}

/**
 * Two Season slot ids, the lower first. Postgres hands back rows of one definition in id order (or
 * the order they were written, which `testWeek` keeps the same), so writing the first week with the
 * lower id fixes the order the coverage read sees: a test of a tie-break must not pass by luck.
 */
function ascendingIds(): [string, string] {
  const [low, high] = [randomUUID(), randomUUID()].sort();
  return [low, high];
}

/**
 * A scheduled test event, starting `days` from now, with a two-team field and one game between
 * them, on a new test slot (id `seasonSlotId`) of the league's one test week definition.
 */
async function testWeek(sportLeagueId: string, days: number, seasonSlotId: string) {
  const prisma = getPrisma();
  const edition = await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId, championshipYear: YEAR });
  const startDate = new Date(Date.now() + days * DAY);
  const event = await prisma.sportEvent.create({
    // poolmaster-allow-computed-write: the rows a test-data load writes for a test week; the sync that computes them reads a provider feed this test has none of
    data: { ...edition, name: `Test week ${randomUUID().slice(0, 8)}`, startDate, status: SportEventStatus.SCHEDULED },
  });
  const definitionId = await testSlotDefinitionId(prisma, sportLeagueId, edition.sportLeagueSeasonId);
  const seasonCompetition = await prisma.sportLeagueSeasonCompetition.findFirstOrThrow({
    where: { sportLeagueSeasonId: edition.sportLeagueSeasonId, competition: { slots: { some: { id: definitionId } } } },
    select: { id: true },
  });
  await prisma.sportLeagueSeasonCompetitionSlot.create({
    data: {
      id: seasonSlotId, sportLeagueId, sportLeagueSeasonId: edition.sportLeagueSeasonId, sportLeagueSeasonCompetitionId: seasonCompetition.id,
      // poolmaster-allow-computed-write: the rows a test-data load writes for a test week; the sync that computes them reads a provider feed this test has none of
      sportLeagueCompetitionSlotId: definitionId, startsAt: startDate, seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED',
      isTestData: true, label: uniqueTestSlotLabel(),
    },
  });
  const eventSlot = await prisma.sportEventSlot.create({
    data: { sportEventId: event.id, sportLeagueSeasonId: edition.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: seasonSlotId },
    select: { id: true },
  });
  const teams = await prisma.participant.createManyAndReturn({
    data: ['Home', 'Away'].map((name) => ({ sportLeagueId, name: `${name} ${randomUUID().slice(0, 8)}`, participantType: ParticipantType.TEAM })),
    select: { id: true },
  });
  const sides = await prisma.sportEventParticipant.createManyAndReturn({ data: teams.map((team) => ({ sportEventId: event.id, participantId: team.id })), select: { id: true } });
  // A survivor week is picked from its games.
  // poolmaster-allow-computed-write: the rows a test-data load writes for a test week; the sync that computes them reads a provider feed this test has none of
  const round = await prisma.sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId: eventSlot.id, roundNumber: 1, scheduledDate: startDate } });
  await createMatchRow(prisma, {
    sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: eventSlot.id, matchNumber: 1,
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
    const [mineId, strangerId] = ascendingIds();
    const mine = await testWeek(sportLeagueId, 7, mineId);
    await testWeek(sportLeagueId, 14, strangerId);

    expect(await coveredBySurvivor(templateId, [mine.eventId])).toEqual([mine.seasonSlotId]);
  });

  it('covers both test weeks of its own two events when started at the earlier, even when the later was made first', async () => {
    const { sportLeagueId, templateId } = await survivorLeague();
    const [laterId, earlierId] = ascendingIds();
    const later = await testWeek(sportLeagueId, 14, laterId);
    const earlier = await testWeek(sportLeagueId, 7, earlierId);

    expect(await coveredBySurvivor(templateId, [later.eventId, earlier.eventId], earlier.seasonSlotId)).toEqual([earlier.seasonSlotId, later.seasonSlotId]);
  });
});
