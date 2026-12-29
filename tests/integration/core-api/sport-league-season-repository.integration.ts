import { recordStatements } from '../statement-log';
import { StartPrecision } from '@poolmaster/shared/domain';
/**
 * The Prisma adapter for a sport league's Seasons (#2003) against real Postgres: what the events
 * sync reads of them, the daily current-Season recompute's reads and writes, and the League page's
 * Seasons read. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { eventDatesFromSlots, LeaguePhase, ProviderSyncKind, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, SeasonSlotStatus, SlotKind, Sport, ProviderCode } from '@poolmaster/shared/domain';
import type { NextSeasonCreate } from '@poolmaster/shared/db';
import { PrismaSportLeaguePageReader } from '../../../packages/core-api/src/adapters/prisma-sport-league-page-reader';
import { cleanupTestData, eachCallAsWriteRoute, asWriteRoute, getAppPrisma, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectSameStatementCount } from '../query-scaling';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { selectSyncProvider, syncLeagueTo, syncMappingIdOf, syncSeasonsTo } from '../../support/league-sync';
import { keyedSlotDefinitionId, mapEventToProvider } from '../../support/event-edition';
import { competitionFor } from '../../support/competitions';
import { expectDefined } from '../../support/expect-defined';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { sportPlay } from '../../support/sport-play';
import { testSlotDefinitionId, testSlotIdIn } from '../../support/test-slots';
import { createSlottedEvent } from '../../support/slotted-events';
import { putBackCurrentSeasons } from '../../support/current-season';
import { restoreSeededSlotWindow } from '../../support/teardown-writes';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The repository, each write run as its write route or job runs it, in a unit of work of its own (#3697). */
const seasonRepository = () => eachCallAsWriteRoute(integrationAdapters(getAppPrisma()).sportLeagueSeasons, [
  'addSeasonProviderId', 'createNextSeason', 'createTestSlot', 'recordSyncedSlots', 'setCurrentSeasons', 'setSlotGames', 'setSlotWindow',
]);

/** A made-up basketball league of this test's own, synced from BALLDONTLIE's NBA, with its 2025, 2026 and 2027 Seasons; 2025 current. */
async function seasonedLeague() {
  const prisma = getPrisma();
  const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.BASKETBALL }, select: { id: true } });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.BASKETBALL), sportId: sport.id, name: `Season League ${randomUUID().slice(0, 8)}` },
  });
  const mappingId = await syncLeagueTo(prisma, league.id, 'nba');
  const [s2025, s2026, s2027] = await syncSeasonsTo(prisma, league.id, mappingId, [2025, 2026, 2027]);
  return { league, mappingId, s2025, s2026, s2027 };
}

/** A moment in the 2025 Season of `seasonedLeague`, with its 2026 and 2027 Seasons still ahead. */
const IN_2025 = new Date('2025-06-01T00:00:00.000Z');

/** One event in `seasonId`, kept under the provider's id for it as the sync makes one when `synced`, else a test event with none. */
async function eventIn(sportLeagueId: string, seasonId: string, synced: boolean) {
  const prisma = getPrisma();
  const event = await createSlottedEvent(prisma, { sportLeagueId: sportLeagueId, sportLeagueSeasonId: seasonId, name: `Season event ${randomUUID()}`, slots: [{ startsAt: new Date('2026-03-01T00:00:00.000Z') }] });
  if (synced) await mapEventToProvider(prisma, event.id, { providerCode: ProviderCode.BALLDONTLIE, externalId: `season-${event.id}` }, 'nba');
}

describe('PrismaSportLeagueSeasonRepository', () => {
  it('gives the sync every Season of the league earliest first, each with the provider id of the mapping asked for, and none for another mapping', async () => {
    const { league, mappingId, s2025, s2026, s2027 } = await seasonedLeague();
    const repository = seasonRepository();

    const seasons = await repository.findForSync(league.id, mappingId);
    const otherMapping = await repository.findForSync(league.id, randomUUID());

    expect(seasons.map((season) => [season.id, season.providerSeasonId])).toEqual([[s2025, '2025'], [s2026, '2026'], [s2027, '2027']]);
    expect(otherMapping.map((season) => season.providerSeasonId)).toEqual([null, null, null]);
  });

  it('gives one Season of the league for its sync (findSeasonForSync) with the provider id of the mapping asked for, none for another mapping, and null for another league\'s Season', async () => {
    const { league, mappingId, s2026 } = await seasonedLeague();
    const other = await seasonedLeague();
    const repository = seasonRepository();
    const season = { sportLeagueId: league.id, sportLeagueSeasonId: s2026 };

    expect(await repository.findSeasonForSync(season, mappingId)).toEqual((await repository.findForSync(league.id, mappingId)).find((each) => each.id === s2026));
    expect(await repository.findSeasonForSync(season, mappingId)).toMatchObject({ id: s2026, providerSeasonId: '2026' });
    expect(await repository.findSeasonForSync(season, randomUUID())).toMatchObject({ id: s2026, providerSeasonId: null });
    expect(await repository.findSeasonForSync({ sportLeagueId: league.id, sportLeagueSeasonId: other.s2026 }, mappingId)).toBeNull();
  });

  it('reads each league\'s current Season and its Seasons\' spans, marking only a Season still ahead that the sync has made an event in', async () => {
    const { league, s2025, s2026, s2027 } = await seasonedLeague();
    await eventIn(league.id, s2026, true);
    await eventIn(league.id, s2027, false);
    // The app's client, so the index check plans the read: it walks no table (#3752).
    const repository = seasonRepository();

    const facts = (await repository.findCurrentSeasonFacts(IN_2025)).find((row) => row.sportLeagueId === league.id);

    expect(facts?.currentSeasonId).toBe(s2025);
    expect(facts?.seasons.map((season) => [season.id, season.hasSyncedEvent])).toEqual(expect.arrayContaining([[s2025, false], [s2026, true], [s2027, false]]));
    expect(facts?.seasons).toHaveLength(3);
  });

  it('reads one league\'s current-Season facts and none of another league\'s Seasons, and null for no such league', async () => {
    const { league, s2025, s2026, s2027 } = await seasonedLeague();
    const other = await seasonedLeague();
    await eventIn(league.id, s2026, true);
    const repository = seasonRepository();

    const facts = await repository.findCurrentSeasonFactsOfLeague(league.id, IN_2025);

    expect(facts?.sportLeagueId).toBe(league.id);
    expect(facts?.currentSeasonId).toBe(s2025);
    expect(facts?.seasons.map((season) => [season.id, season.hasSyncedEvent])).toEqual(expect.arrayContaining([[s2025, false], [s2026, true], [s2027, false]]));
    expect(facts?.seasons).toHaveLength(3);
    expect(facts?.seasons.map((season) => season.id)).not.toContain(other.s2025);
    expect(await repository.findCurrentSeasonFactsOfLeague(randomUUID(), IN_2025)).toBeNull();
  });

  it('answers no synced event for a Season under way or over, though the sync made events in it: the rule reads that only of a Season ahead, so those Seasons\' events are never read (#3752)', async () => {
    const { league, s2025, s2026, s2027 } = await seasonedLeague();
    await eventIn(league.id, s2025, true);
    await eventIn(league.id, s2026, true);
    const repository = seasonRepository();

    const inThe2026Season = await repository.findCurrentSeasonFactsOfLeague(league.id, new Date('2026-06-01T00:00:00.000Z'));

    expect(inThe2026Season?.seasons.map((season) => [season.id, season.hasSyncedEvent])).toEqual(expect.arrayContaining([[s2025, false], [s2026, false], [s2027, false]]));
  });

  it('reads the current-Season facts in the same statements for 2 leagues as for 20, and for a league with 2 Seasons behind it full of synced events as for 20', async () => {
    const repository = seasonRepository();
    const leagueIds = new Set<string>();
    await expectSameStatementCount({
      seed: async (leagues: number) => {
        leagueIds.clear();
        for (let index = 0; index < leagues; index += 1) {
          const { league, s2026 } = await seasonedLeague();
          await eventIn(league.id, s2026, true);
          leagueIds.add(league.id);
        }
      },
      call: () => repository.findCurrentSeasonFacts(IN_2025),
      // The seeded leagues whose Season ahead reads as one the sync has made an event in.
      rowsShown: (facts) => facts.filter((row) => leagueIds.has(row.sportLeagueId) && row.seasons.some((season) => season.hasSyncedEvent)).length,
    });
    await expectSameStatementCount({
      seed: async (pastSeasons: number) => {
        const prisma = getPrisma();
        const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.BASKETBALL }, select: { id: true } });
        const league = await prisma.sportLeague.create({
          data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.BASKETBALL), sportId: sport.id, name: `Long League ${randomUUID().slice(0, 8)}` },
        });
        const mappingId = await syncLeagueTo(prisma, league.id, 'nba');
        const years = Array.from({ length: pastSeasons }, (_unused, index) => 2000 + index);
        const seasonIds = await syncSeasonsTo(prisma, league.id, mappingId, [...years, 2030]);
        for (const seasonId of seasonIds) await eventIn(league.id, seasonId, true);
        return league.id;
      },
      call: (sportLeagueId) => repository.findCurrentSeasonFactsOfLeague(sportLeagueId, IN_2025),
      // Every Season behind is read for its span alone: only the one ahead reads as synced.
      rowsShown: (facts) => (facts?.seasons.filter((season) => !season.hasSyncedEvent).length ?? 0),
    });
  });

  it('moves each league\'s current Season as told, clears one to null, and writes nothing for no changes', async () => {
    const first = await seasonedLeague();
    const second = await seasonedLeague();
    const repository = seasonRepository();
    const current = async (id: string) => (await getPrisma().sportLeague.findUniqueOrThrow({ where: { id }, select: { currentSeasonId: true } })).currentSeasonId;

    await repository.setCurrentSeasons([]);
    expect(await current(first.league.id)).toBe(first.s2025);

    await repository.setCurrentSeasons([
      { sportLeagueId: first.league.id, currentSeasonId: first.s2026 },
      { sportLeagueId: second.league.id, currentSeasonId: null },
    ]);

    expect([await current(first.league.id), await current(second.league.id)]).toEqual([first.s2026, null]);
  });
});

describe('PrismaChampionshipSeasonReader.findSportLeagueIds (#3994)', () => {
  it('answers each Season\'s own sports league, in one read however many, leaving out an id with no Season and reading nothing for none', async () => {
    const [one, other] = [await seasonedLeague(), await seasonedLeague()];
    const { championshipSeasons } = integrationAdapters(getAppPrisma());

    const { result, statements } = await recordStatements(() => championshipSeasons.findSportLeagueIds([one.s2025, one.s2026, one.s2026, other.s2027, randomUUID()]));
    const none = await recordStatements(() => championshipSeasons.findSportLeagueIds([]));

    expect(result).toEqual(new Map([[one.s2025, one.league.id], [one.s2026, one.league.id], [other.s2027, other.league.id]]));
    expect([statements.length, none.statements.length]).toEqual([1, 0]);
  });
});

/** A POOLMASTER provider league of this test's own: its provider names our keys. */
async function documentsLeague(code: string) {
  return getPrisma().providerLeague.create({
    data: {
      provider: { connect: { code: ProviderCode.POOLMASTER } }, code, name: `Played sessions ${code}`, sport: { connect: { sport: Sport.BASKETBALL } },
      webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120,
    },
    select: { id: true },
  });
}

describe('PlayedSessionsReader, over PrismaSportLeagueSeasonRepository.findSessionTypes and findScoresSessionTypes (#3290)', () => {
  it('answers every session for a mapping whose provider names our keys, though a session type row names one, and the rows\' types for a vendor\'s; none for no such mapping', async () => {
    const prisma = getPrisma();
    const { league, mappingId: vendorMappingId } = await seasonedLeague();
    const code = `played-${randomUUID().slice(0, 8)}`;
    const documents = await documentsLeague(code);
    try {
      const documentsMappingId = await syncLeagueTo(prisma, league.id, code, ProviderCode.POOLMASTER);
      await prisma.sportLeagueProviderSessionTypeMapping.createMany({
        data: [vendorMappingId, documentsMappingId].map((sportLeagueProviderMappingId) => ({ sportLeagueId: league.id, sportLeagueProviderMappingId, providerSessionType: 'Race' })),
      });
      const { playedSessions } = integrationAdapters(getAppPrisma());

      expect(await playedSessions.ofMapping(documentsMappingId)).toEqual({ every: true });
      expect(await playedSessions.ofMapping(vendorMappingId)).toEqual({ every: false, types: new Set(['Race']) });
      expect(await playedSessions.ofMapping(randomUUID())).toEqual({ every: false, types: new Set() });
    } finally {
      await selectSyncProvider(prisma, league.id, null);
      await prisma.sportLeagueProviderMapping.deleteMany({ where: { providerLeagueId: documents.id } });
      await prisma.providerLeague.delete({ where: { id: documents.id } });
    }
  });

  it('answers a league\'s played sessions by the mapping its scores sync reads: every session once scores read a provider naming our keys, the vendor\'s rows before, and none with no scores sync', async () => {
    const prisma = getPrisma();
    const { league, mappingId: vendorMappingId } = await seasonedLeague();
    await prisma.sportLeagueProviderSessionTypeMapping.create({ data: { sportLeagueId: league.id, sportLeagueProviderMappingId: vendorMappingId, providerSessionType: 'Race' } });
    const code = `played-${randomUUID().slice(0, 8)}`;
    const documents = await documentsLeague(code);
    const { playedSessions } = integrationAdapters(getAppPrisma());
    try {
      const vendorRead = await playedSessions.ofScoresSync(league.id);
      const documentsMapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: league.id, providerLeagueId: documents.id }, select: { id: true } });
      await selectSyncProvider(prisma, league.id, documentsMapping.id, [ProviderSyncKind.SCORES]);
      const documentsRead = await playedSessions.ofScoresSync(league.id);
      await selectSyncProvider(prisma, league.id, vendorMappingId, [ProviderSyncKind.EVENTS]);

      expect([vendorRead, documentsRead, await playedSessions.ofScoresSync(league.id)]).toEqual([
        { every: false, types: new Set(['Race']) },
        { every: true },
        { every: false, types: new Set() },
      ]);
    } finally {
      await selectSyncProvider(prisma, league.id, null);
      await prisma.sportLeagueProviderMapping.deleteMany({ where: { providerLeagueId: documents.id } });
      await prisma.providerLeague.delete({ where: { id: documents.id } });
    }
  });
});

describe('PrismaSportLeagueSeasonRepository test slots (#2004)', () => {
  const STARTS = new Date('2026-05-01T12:00:00.000Z');

  it('adds a labelled test slot to the Season on one of the league\'s definitions, copying its series format, and refuses a label the Season already has on that definition', async () => {
    const { league, s2026 } = await seasonedLeague();
    const prisma = getPrisma();
    const slotDefinitionId = await testSlotDefinitionId(prisma, league.id, s2026);
    const repository = seasonRepository();
    const input = { sportLeagueId: league.id, sportLeagueSeasonId: s2026, slotDefinitionId, label: 'QA 1', start: { at: STARTS, precision: StartPrecision.DATE_TIME }, end: null };

    const created = await repository.createTestSlot(input);
    if (created.outcome !== 'CREATED') throw new Error(`Expected CREATED, got ${created.outcome}`);
    expect(created.slot).toMatchObject({ slotDefinitionId, isTestData: true, label: 'QA 1', startsAt: STARTS, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: null, seriesFormat: 'SINGLE_GAME', seriesGames: 1 });
    await expect(repository.createTestSlot(input)).resolves.toEqual({ outcome: 'LABEL_TAKEN' });
    await expect(repository.createTestSlot({ ...input, label: 'QA 2' })).resolves.toMatchObject({ outcome: 'CREATED' });
  });

  it('refuses a definition of another league as not found, and one whose competition the Season lacks as not in the Season', async () => {
    const { league, s2026, s2027 } = await seasonedLeague();
    const other = await seasonedLeague();
    const prisma = getPrisma();
    const slotDefinitionId = await testSlotDefinitionId(prisma, league.id, s2026);
    const otherDefinitionId = await testSlotDefinitionId(prisma, other.league.id, other.s2026);
    await prisma.sportLeagueSeasonCompetition.deleteMany({ where: { sportLeagueSeasonId: s2027 } });
    const repository = seasonRepository();
    const input = { sportLeagueId: league.id, sportLeagueSeasonId: s2026, label: 'QA', start: { at: STARTS, precision: StartPrecision.DATE_TIME }, end: null };

    await expect(repository.createTestSlot({ ...input, slotDefinitionId: otherDefinitionId })).resolves.toEqual({ outcome: 'DEFINITION_NOT_FOUND' });
    await expect(repository.createTestSlot({ ...input, sportLeagueSeasonId: s2027, slotDefinitionId })).resolves.toEqual({ outcome: 'COMPETITION_NOT_IN_SEASON' });
  });

  it('PrismaSportLeagueSeasonRepository.findTestSlotFacts answers a slot\'s league and whether it is a test slot, and null for an id no slot has', async () => {
    const { league, s2026 } = await seasonedLeague();
    const testSlotId = await testSlotIdIn(getPrisma(), league.id, s2026, STARTS);
    const repository = seasonRepository();

    await expect(repository.findTestSlotFacts(testSlotId)).resolves.toEqual({ sportLeagueId: league.id, isTestData: true });
    await expect(repository.findTestSlotFacts(randomUUID())).resolves.toBeNull();
  });

  it('PrismaSportLeagueSeasonRepository.findSyncSlotRows answers the Season\'s slots without its test slots, each with its window, the code and games kept for it at the mapping asked for, its week once its competition\'s first game is read, and the Season\'s teams of its conference', async () => {
    const { league, mappingId, s2025, s2026 } = await seasonedLeague();
    const prisma = getPrisma();
    const event = await createSlottedEvent(prisma, { sportLeagueId: league.id, sportLeagueSeasonId: s2026, name: 'Conference final', slots: [{ startsAt: STARTS }] });
    await testSlotIdIn(prisma, league.id, s2026, STARTS);
    const slot = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: { eventSlot: { sportEventId: event.id } }, select: { id: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, definition: { select: { weekNumber: true, sportLeagueCompetitionId: true } } } });
    const conference = await prisma.sportLeagueConference.create({ data: { sportLeagueId: league.id, code: 'EAST', name: 'East', description: 'The eastern teams.', displayOrder: 1 } });
    // Only a conference's playoff competition names one: the league's own phase becomes that phase.
    await prisma.sportLeaguePhase.updateMany({ where: { sportLeagueId: league.id, competitions: { some: { id: slot.definition.sportLeagueCompetitionId } } }, data: { phase: LeaguePhase.POSTSEASON_CONFERENCE } });
    await prisma.sportLeagueCompetition.update({ where: { id: slot.definition.sportLeagueCompetitionId }, data: { conferenceId: conference.id } });
    const [mine, lastYears] = await Promise.all(['Own team', 'Last year\'s team'].map((name) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name, participantType: 'TEAM' } })));
    await prisma.sportLeagueSeasonTeam.createMany({ data: [
      { sportLeagueId: league.id, sportLeagueSeasonId: s2026, participantId: expectDefined(mine).id, conferenceId: conference.id },
      { sportLeagueId: league.id, sportLeagueSeasonId: s2025, participantId: expectDefined(lastYears).id, conferenceId: conference.id },
    ] });
    await prisma.sportLeagueSeasonCompetitionSlotProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: slot.id, sportLeagueProviderMappingId: mappingId, providerValue: 'R123' } });

    const rows = await seasonRepository().findSyncSlotRows(s2026, mappingId);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seasonSlotId: slot.id, slotDefinitionId: slot.sportLeagueCompetitionSlotId, seasonCompetitionId: slot.sportLeagueSeasonCompetitionId, startsAt: STARTS, linkedCode: 'R123', confirmedGameIds: new Set(), window: null, calendarWeek: null, conferenceTeamIds: [expectDefined(mine).id] });
    expect((await seasonRepository().findSyncSlotRows(s2026, randomUUID())).map((row) => row.linkedCode)).toEqual([null]);
  });

  it('PrismaSportLeagueSeasonRepository.findTimedStartSlotRows answers in one read the Season\'s scheduled slots with a start, each with the code kept for it at the mapping asked for, and leaves out a test slot, an undated slot and one under way (#2781)', async () => {
    const { league, mappingId, s2026 } = await seasonedLeague();
    const prisma = getPrisma();
    const event = await createSlottedEvent(prisma, { sportLeagueId: league.id, sportLeagueSeasonId: s2026, name: 'Three weeks', slots: [{ startsAt: STARTS }, { startsAt: STARTS }, { startsAt: STARTS }] });
    await testSlotIdIn(prisma, league.id, s2026, STARTS);
    const [waiting, undated, underWay] = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { eventSlot: { sportEventId: event.id } }, select: { id: true, sportLeagueCompetitionSlotId: true, startsAtPrecision: true }, orderBy: { id: 'asc' } });
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: expectDefined(undated).id }, data: { startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null } });
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: expectDefined(underWay).id }, data: { status: SeasonSlotStatus.IN_PROGRESS } });
    const { id, sportLeagueCompetitionSlotId, startsAtPrecision } = expectDefined(waiting);
    await prisma.sportLeagueSeasonCompetitionSlotProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: id, sportLeagueProviderMappingId: mappingId, providerValue: 'R123' } });

    const { result, statements } = await recordStatements(() => seasonRepository().findTimedStartSlotRows(s2026, mappingId));

    expect(result).toEqual([{ slotDefinitionId: sportLeagueCompetitionSlotId, status: SeasonSlotStatus.SCHEDULED, startsAt: STARTS, startsAtPrecision, linkedCode: 'R123' }]);
    expect(statements).toHaveLength(1);
    expect((await seasonRepository().findTimedStartSlotRows(s2026, randomUUID())).map((row) => row.linkedCode)).toEqual([null]);
    await expect(seasonRepository().findTimedStartSlotRows(randomUUID(), mappingId)).resolves.toEqual([]);
  });

  it('PrismaSportLeagueSeasonRepository.findTestSyncSlotRows and findWeekPollSlotRows answer the Season\'s test slots alone, and its slots of a kind that takes a weekly poll with the test ones last, the test slots of neither for a provider that names its own keys', async () => {
    const code = `nba-test-slots-${randomUUID().slice(0, 8)}`;
    const { league, mappingId, s2026 } = await seasonedLeague();
    const prisma = getPrisma();
    const event = await createSlottedEvent(prisma, { sportLeagueId: league.id, sportLeagueSeasonId: s2026, name: 'Real event', slots: [{ startsAt: STARTS }, { startsAt: STARTS }] });
    const testSlotId = await testSlotIdIn(prisma, league.id, s2026, STARTS);
    const documents = await documentsLeague(code);
    try {
      const documentsMappingId = await syncLeagueTo(prisma, league.id, code, ProviderCode.POOLMASTER);

      expect((await seasonRepository().findTestSyncSlotRows(s2026, documentsMappingId)).map((row) => [row.seasonSlotId, row.startsAt])).toEqual([[testSlotId, STARTS]]);
      expect(await seasonRepository().findTestSyncSlotRows(s2026, mappingId)).toEqual([]);

      // Every slot here plays a tournament definition, which takes no poll, until one real slot's and the test slot's become weeks.
      expect(await seasonRepository().findWeekPollSlotRows(s2026, documentsMappingId)).toEqual([]);
      const week = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: { eventSlot: { sportEventId: event.id } }, select: { id: true, sportLeagueCompetitionSlotId: true } });
      const testSlot = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: testSlotId }, select: { sportLeagueCompetitionSlotId: true } });
      for (const [index, id] of [week.sportLeagueCompetitionSlotId, testSlot.sportLeagueCompetitionSlotId].entries()) await prisma.sportLeagueCompetitionSlot.update({ where: { id }, data: { slotKind: SlotKind.WEEK, weekNumber: 90 + index, squaresEligible: false } });
      const weekRow = { slotKind: SlotKind.WEEK, status: SeasonSlotStatus.SCHEDULED, startsAt: STARTS };
      const real = { seasonSlotId: week.id, slotDefinitionId: week.sportLeagueCompetitionSlotId, ...weekRow, testSlot: false };

      const polled = await recordStatements(() => seasonRepository().findWeekPollSlotRows(s2026, documentsMappingId));

      expect(polled.result).toEqual([real, { seasonSlotId: testSlotId, slotDefinitionId: testSlot.sportLeagueCompetitionSlotId, ...weekRow, testSlot: true }]);
      expect(polled.statements).toHaveLength(1);
      expect(await seasonRepository().findWeekPollSlotRows(s2026, mappingId)).toEqual([real]);
    } finally {
      await selectSyncProvider(prisma, league.id, null);
      await prisma.sportLeagueProviderMapping.deleteMany({ where: { providerLeagueId: documents.id } });
      await prisma.providerLeague.delete({ where: { id: documents.id } });
    }
  });
});

/** The NFL's reference row, seeded by the baseline migration with its Seasons. */
const NFL_ID = 'f91f2566-1978-4171-a706-ae417c4d601a';
/** College football: its bowls and conference championships are placed by confirmed games (#2349). */
const NCAA_FOOTBALL_ID = '37b259d2-b681-4ca5-94d4-894d5e9bcc10';

describe('PrismaSportLeaguePageReader.readSeasons', () => {
  it('gives each of the NFL\'s Seasons its phases, each with its one competition named by the phase (a competition the migration gave no slots an empty list), and BALLDONTLIE\'s id for it by provider', async () => {
    const seasons = expectDefinedSeasons(await new PrismaSportLeaguePageReader(getAppPrisma()).readSeasons(NFL_ID));

    expect(seasons.filter((season) => season.isCurrent)).toHaveLength(1);
    const phases = seasons.flatMap((season) => season.phases);
    expect(phases.every((phase) => phase.competitions.length === 1 && phase.competitions[0]?.code === phase.phase)).toBe(true);
    const competitions = phases.flatMap((phase) => phase.competitions);
    expect(competitions.some((competition) => competition.slots.length === 0)).toBe(true);
    expect(competitions.some((competition) => competition.slots.length > 0)).toBe(true);
    expect(competitions.every((competition) => competition.status === 'SCHEDULED' && competition.championParticipantId === null)).toBe(true);
    expect(seasons.flatMap((season) => season.providerMappings).every((mapping) => mapping.providerName.length > 0 && mapping.providerLeagueCode === 'nfl')).toBe(true);
  });

  it('marks the bowls and the conference championships as placed by confirmed games, and no date-window or seeded slot, by the league\'s selected provider (#2375)', async () => {
    // The migration maps college football to its feed but leaves the league switched off: select that mapping for the read.
    const prisma = getPrisma();
    const eventsMappingId = await syncMappingIdOf(prisma, NCAA_FOOTBALL_ID);
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: NCAA_FOOTBALL_ID }, select: { id: true } });
    await selectSyncProvider(prisma, NCAA_FOOTBALL_ID, mapping.id);
    const seasons = await new PrismaSportLeaguePageReader(getAppPrisma()).readSeasons(NCAA_FOOTBALL_ID)
      .finally(() => selectSyncProvider(prisma, NCAA_FOOTBALL_ID, eventsMappingId));
    const slots = expectDefinedSeasons(seasons).flatMap((season) => season.phases.flatMap((phase) => phase.competitions.flatMap((competition) => competition.slots)));

    const confirmedKeys = new Set(slots.filter((slot) => slot.placedByConfirmedGames).map((slot) => slot.key));
    expect([...confirmedKeys].sort()).toEqual(['BOWLS', 'CONFERENCE_CHAMPIONSHIPS']);
    expect(slots.filter((slot) => slot.placedByConfirmedGames && slot.placedByWindow)).toEqual([]);
    expect(slots.filter((slot) => !confirmedKeys.has(slot.key)).length).toBeGreaterThan(0);
  });

  /** What a root admin's window entry reads of a slot: its target, and whether the mapping the events sync reads places it by window. */
  async function windowEntryOf(seasonSlotId: string) {
    const { sportLeagueSeasons, providerDefinitionMappings } = integrationAdapters(getAppPrisma());
    const target = await sportLeagueSeasons.findSlotWindowTarget(seasonSlotId);
    if (target?.eventsMappingId === null || target === null) return { target, placedByWindow: false };
    return { target, placedByWindow: (await providerDefinitionMappings.findPlacedByWindow(target.eventsMappingId, [target.slotDefinitionId])).has(target.slotDefinitionId) };
  }

  it('sets a date-window slot\'s window with all three columns together, and says a confirmed-games slot takes none (#2149)', async () => {
    // The migration maps college football to its feed but leaves the league switched off: select that mapping for the read.
    const prisma = getPrisma();
    const repository = seasonRepository();
    const eventsMappingId = await syncMappingIdOf(prisma, NCAA_FOOTBALL_ID);
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: NCAA_FOOTBALL_ID }, select: { id: true } });
    const slotPlacedBy = (matchType: 'DATE_WINDOW' | 'REST_OF_PHASE') => prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({
      where: { sportLeagueId: NCAA_FOOTBALL_ID, isTestData: false, definition: { providerMappings: { some: { sportLeagueProviderMappingId: mapping.id, matchType } } } },
      select: { id: true, windowStartsAt: true, windowEndsAt: true, windowStatus: true },
    });
    const windowed = await slotPlacedBy('DATE_WINDOW');
    const bowls = await slotPlacedBy('REST_OF_PHASE');
    await selectSyncProvider(prisma, NCAA_FOOTBALL_ID, mapping.id);
    try {
      await expect(windowEntryOf(windowed.id)).resolves.toMatchObject({ target: { seasonSlotId: windowed.id, eventsMappingId: mapping.id, status: expect.any(String) }, placedByWindow: true });
      await expect(windowEntryOf(bowls.id)).resolves.toMatchObject({ target: { seasonSlotId: bowls.id }, placedByWindow: false });
      await expect(repository.findSlotWindowTarget(randomUUID())).resolves.toBeNull();

      const window = { startsAt: new Date('2027-12-18T10:00:00Z'), endsAt: new Date('2027-12-21T12:00:00Z'), status: 'CONFIRMED' as const };
      await repository.setSlotWindow(windowed.id, window, []);

      await expect(prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: windowed.id }, select: { windowStartsAt: true, windowEndsAt: true, windowStatus: true } }))
        .resolves.toEqual({ windowStartsAt: window.startsAt, windowEndsAt: window.endsAt, windowStatus: 'CONFIRMED' });

      // Every other date-window slot of its Season competition now sees it among the windows it must not overlap.
      const { sportLeagueSeasonCompetitionId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: windowed.id }, select: { sportLeagueSeasonCompetitionId: true } });
      const sibling = await prisma.sportLeagueSeasonCompetitionSlot.findFirst({
        where: { sportLeagueSeasonCompetitionId, id: { not: windowed.id }, definition: { providerMappings: { some: { sportLeagueProviderMappingId: mapping.id, matchType: 'DATE_WINDOW' } } } },
        select: { id: true },
      });
      if (sibling !== null) {
        const target = await repository.findSlotWindowTarget(sibling.id);
        expect(target?.otherWindows).toContainEqual({ seasonSlotId: windowed.id, slotDefinitionId: expect.any(String), key: expect.any(String), startsAt: window.startsAt, endsAt: window.endsAt });
        expect(target?.otherWindows.some((other) => other.seasonSlotId === sibling.id)).toBe(false);
      }
    } finally {
      await restoreSeededSlotWindow(prisma, windowed);
      await selectSyncProvider(prisma, NCAA_FOOTBALL_ID, eventsMappingId);
    }
  });

  it('with no selected provider mapping says no slot takes a window', async () => {
    const prisma = getPrisma();
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: NCAA_FOOTBALL_ID }, select: { id: true } });
    const eventsMappingId = await syncMappingIdOf(prisma, NCAA_FOOTBALL_ID);
    const windowed = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({
      where: { sportLeagueId: NCAA_FOOTBALL_ID, isTestData: false, definition: { providerMappings: { some: { sportLeagueProviderMappingId: mapping.id, matchType: 'DATE_WINDOW' } } } },
      select: { id: true },
    });
    await selectSyncProvider(prisma, NCAA_FOOTBALL_ID, null);
    try {
      await expect(windowEntryOf(windowed.id)).resolves.toMatchObject({ target: { seasonSlotId: windowed.id, eventsMappingId: null }, placedByWindow: false });
    } finally {
      await selectSyncProvider(prisma, NCAA_FOOTBALL_ID, eventsMappingId);
    }
  });

  it('gives a league with no Seasons none, and null for a league that does not exist', async () => {
    const { league } = await seasonedLeague();
    await putBackCurrentSeasons(getPrisma(), new Map([[league.id, null]]));
    await getPrisma().sportLeagueSeason.deleteMany({ where: { sportLeagueId: league.id } });
    const reader = new PrismaSportLeaguePageReader(getAppPrisma());

    await expect(reader.readSeasons(league.id)).resolves.toEqual([]);
    await expect(reader.readSeasons(randomUUID())).resolves.toBeNull();
  });
});

function expectDefinedSeasons<T>(seasons: T[] | null): T[] {
  if (seasons === null) throw new Error('Expected the NFL to have Seasons');
  return seasons;
}

/**
 * The league of `seasonedLeague` with slot definitions of its own: a regular-season week, a play-in
 * slot whose match 1 winner fills seat 1 of the first round, and a slot the provider places by
 * tournament name, which a new Season does not copy (#2011).
 */
async function definedLeague() {
  const prisma = getPrisma();
  const seasoned = await seasonedLeague();
  const sportLeagueId = seasoned.league.id;
  const week = await keyedSlotDefinitionId(prisma, sportLeagueId, 'NS_WEEK', { phase: 'REGULAR', slotKind: 'WEEK', weekNumber: 1 });
  const playIn = await keyedSlotDefinitionId(prisma, sportLeagueId, 'NS_PLAY_IN', { phase: 'POSTSEASON', slotKind: 'PLAY_IN' });
  const firstRound = await keyedSlotDefinitionId(prisma, sportLeagueId, 'NS_FIRST_ROUND', { phase: 'POSTSEASON', slotKind: 'QUARTERFINAL' });
  const named = await keyedSlotDefinitionId(prisma, sportLeagueId, 'NS_NAMED', { phase: 'REGULAR' });
  const { competitionId } = await competitionFor(prisma, { sportLeagueId, phase: 'POSTSEASON' });
  const seat = await prisma.sportLeagueCompetitionSlotBracketSeat.create({
    data: { sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: firstRound, seed: 1, matchNumber: 1, startingSideNumber: 1 },
  });
  await prisma.sportLeagueCompetitionPlayInLink.create({
    data: { sportLeagueCompetitionId: competitionId, slotId: playIn, matchNumber: 1, outcome: 'WINNER', toDefinitionSeatId: seat.id },
  });
  await prisma.sportLeagueCompetitionSlotProviderMapping.create({
    data: { sportLeagueId, sportLeagueCompetitionSlotId: named, sportLeagueProviderMappingId: seasoned.mappingId, matchType: 'NAME_PATTERN', providerValue: `Named ${randomUUID()}` },
  });
  return { ...seasoned, definitions: { week, playIn, firstRound, named }, seatId: seat.id };
}

/** The 2028 Season `createNextSeason` adds, made the league's current one. */
function season2028(defined: { league: { id: string }; mappingId: string }, overrides: Partial<NextSeasonCreate> = {}): NextSeasonCreate {
  const id = randomUUID();
  return {
    id, sportLeagueId: defined.league.id, sportLeagueProviderMappingId: defined.mappingId, name: '2028', championshipYear: 2028,
    startsAt: new Date('2028-01-01T00:00:00.000Z'), endsAt: new Date('2028-12-31T23:59:59.999Z'), providerSeasonId: '2028', currentSeasonId: id, createdAt: new Date(), ...overrides,
  };
}

describe('PrismaSportLeagueSeasonRepository.createNextSeason', () => {
  it('adds the Season with its championship year, provider id, phases, competitions and a slot per definition but a name-placed one, copies the definitions\' bracket seats, and makes it current', async () => {
    const prisma = getPrisma();
    const defined = await definedLeague();
    const input = season2028(defined);

    await expect(seasonRepository().createNextSeason(input, [])).resolves.toBe('CREATED');

    await expect(prisma.championshipYear.findUnique({ where: { id: 2028 } })).resolves.not.toBeNull();
    await expect(prisma.sportLeagueSeasonProviderMapping.findFirst({ where: { sportLeagueSeasonId: input.id }, select: { providerSeasonId: true } })).resolves.toEqual({ providerSeasonId: '2028' });
    await expect(prisma.sportLeagueSeasonPhase.count({ where: { sportLeagueSeasonId: input.id } })).resolves.toBe(2);
    await expect(prisma.sportLeagueSeasonCompetition.count({ where: { sportLeagueSeasonId: input.id } })).resolves.toBe(2);
    const slots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { sportLeagueSeasonId: input.id }, select: { sportLeagueCompetitionSlotId: true } });
    const { week, playIn, firstRound, named } = defined.definitions;
    expect(slots.map((slot) => slot.sportLeagueCompetitionSlotId).sort()).toEqual([week, playIn, firstRound].sort());
    expect(slots.map((slot) => slot.sportLeagueCompetitionSlotId)).not.toContain(named);
    await expect(prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({ where: { sportLeagueSeasonId: input.id }, select: { definitionSeatId: true, seasonTeamId: true } }))
      .resolves.toEqual([{ definitionSeatId: defined.seatId, seasonTeamId: null }]);
    await expect(prisma.sportLeague.findUniqueOrThrow({ where: { id: defined.league.id }, select: { currentSeasonId: true } })).resolves.toEqual({ currentSeasonId: input.id });
  });

  it('leaves the current Season where it is when told nothing of it', async () => {
    const defined = await definedLeague();

    await seasonRepository().createNextSeason(season2028(defined, { currentSeasonId: undefined }), []);

    await expect(getPrisma().sportLeague.findUniqueOrThrow({ where: { id: defined.league.id }, select: { currentSeasonId: true } })).resolves.toEqual({ currentSeasonId: defined.s2025 });
  });

  it('answers CONFLICT and writes nothing when a Season of that championship year was added meanwhile', async () => {
    const defined = await definedLeague();
    const repository = seasonRepository();
    await repository.createNextSeason(season2028(defined), []);
    const late = season2028(defined, { providerSeasonId: '2028-b' });

    await expect(repository.createNextSeason(late, [])).resolves.toBe('CONFLICT');
    await expect(getPrisma().sportLeagueSeason.findUnique({ where: { id: late.id } })).resolves.toBeNull();
  });

  describe('the league\'s NEXT_SEASON_MISSING finding (#3303)', () => {
    const SEEN = new Date('2027-11-01T00:00:00.000Z');
    const openNextSeasonMissing = (sportLeagueId: string) => getPrisma().providerSyncFinding.create({
      data: { kind: ProviderSyncFindingKind.NEXT_SEASON_MISSING, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId, firstSeenAt: SEEN, lastSeenAt: SEEN, statusChangedAt: SEEN },
      select: { id: true },
    });
    const findingOf = (id: string) => getPrisma().providerSyncFinding.findUniqueOrThrow({ where: { id }, select: { status: true, statusChangedAt: true } });

    it('[leaves-others] resolveNextSeasonMissingIn: createNextSeason resolves it in the write that adds the next Season, at its time, leaving another league\'s open', async () => {
      const defined = await definedLeague();
      const other = await definedLeague();
      const [mine, theirs] = [await openNextSeasonMissing(defined.league.id), await openNextSeasonMissing(other.league.id)];
      const createdAt = new Date('2027-11-02T00:00:00.000Z');

      await expect(seasonRepository().createNextSeason(season2028(defined, { createdAt }), [])).resolves.toBe('CREATED');

      await expect(findingOf(mine.id)).resolves.toEqual({ status: ProviderSyncFindingStatus.RESOLVED, statusChangedAt: createdAt });
      await expect(findingOf(theirs.id)).resolves.toEqual(expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN }));
    });

    it('stays open when the add rolls back as a CONFLICT', async () => {
      const defined = await definedLeague();
      const repository = seasonRepository();
      await repository.createNextSeason(season2028(defined), []);
      const finding = await openNextSeasonMissing(defined.league.id);

      await expect(repository.createNextSeason(season2028(defined, { providerSeasonId: '2028-b' }), [])).resolves.toBe('CONFLICT');

      await expect(findingOf(finding.id)).resolves.toEqual(expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN }));
    });
  });
});

describe('copyPlayInLinks (through PrismaSportLeagueSeasonRepository.createNextSeason)', () => {
  it('copies a play-in link into the new Season once both its play-in slot and the seat it fills exist, pointing at the Season\'s own seat', async () => {
    const prisma = getPrisma();
    const defined = await definedLeague();
    const input = season2028(defined);

    await seasonRepository().createNextSeason(input, []);

    const seasonSeat = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findFirstOrThrow({ where: { sportLeagueSeasonId: input.id }, select: { id: true } });
    const playInSlot = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: { sportLeagueSeasonId: input.id, sportLeagueCompetitionSlotId: defined.definitions.playIn }, select: { id: true } });
    await expect(prisma.sportLeagueSeasonCompetitionPlayInLink.findMany({ where: { seasonSlotId: playInSlot.id }, select: { matchNumber: true, outcome: true, toSeasonSeatId: true } }))
      .resolves.toEqual([{ matchNumber: 1, outcome: 'WINNER', toSeasonSeatId: seasonSeat.id }]);
  });
});

describe('PrismaSportLeagueSeasonRepository.findNextSeasonFacts', () => {
  it('reads the league with its Seasons latest first, each with its id at the selected provider league, and null for a league that does not exist', async () => {
    const { league, mappingId, s2025, s2026, s2027 } = await seasonedLeague();
    const repository = seasonRepository();

    const facts = await repository.findNextSeasonFacts(league.id);

    const { providerLeagueId } = await getPrisma().sportLeagueProviderMapping.findUniqueOrThrow({ where: { id: mappingId }, select: { providerLeagueId: true } });
    expect(facts).toMatchObject({ sportLeagueId: league.id, sportLeagueName: league.name, eventsMapping: { id: mappingId, providerLeagueId } });
    expect(facts?.seasons.map((season) => [season.id, season.providerSeasonId])).toEqual([[s2027, '2027'], [s2026, '2026'], [s2025, '2025']]);
    await expect(repository.findNextSeasonFacts(randomUUID())).resolves.toBeNull();
  });
});

describe('PrismaSportLeagueSeasonRepository season provider ids (#2596)', () => {
  /** A second provider league mapped to the league, with no Season ids yet. */
  async function secondMapping(sportLeagueId: string) {
    const prisma = getPrisma();
    const providerLeague = await prisma.providerLeague.findFirstOrThrow({ where: { code: 'wnba' }, select: { id: true } });
    const mapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId, providerLeagueId: providerLeague.id }, select: { id: true } });
    return { providerLeagueId: providerLeague.id, mappingId: mapping.id };
  }

  it('findSeasonProviderIdFacts reads the Season\'s id at the provider league and which Season holds the asked id, and null for a league that does not exist', async () => {
    const { league, mappingId, s2026 } = await seasonedLeague();
    const { providerLeagueId } = await getPrisma().sportLeagueProviderMapping.findUniqueOrThrow({ where: { id: mappingId }, select: { providerLeagueId: true } });
    const repository = seasonRepository();

    await expect(repository.findSeasonProviderIdFacts({ sportLeagueId: league.id, sportLeagueSeasonId: s2026, providerLeagueId, providerSeasonId: '2027' })).resolves.toEqual({
      sportLeagueName: league.name, seasonName: '2026', sportLeagueProviderMappingId: mappingId, providerSeasonIdThere: '2026', holderName: '2027',
    });
    await expect(repository.findSeasonProviderIdFacts({ sportLeagueId: randomUUID(), sportLeagueSeasonId: s2026, providerLeagueId, providerSeasonId: '2027' })).resolves.toBeNull();
  });

  it('findSeasonProviderIdFacts finds no ids at a provider league the Season has none at', async () => {
    const { league, s2026 } = await seasonedLeague();
    const second = await secondMapping(league.id);

    await expect(seasonRepository().findSeasonProviderIdFacts({ sportLeagueId: league.id, sportLeagueSeasonId: s2026, providerLeagueId: second.providerLeagueId, providerSeasonId: '2026' }))
      .resolves.toMatchObject({ sportLeagueProviderMappingId: second.mappingId, providerSeasonIdThere: null, holderName: null });
  });

  it('addSeasonProviderId adds the Season\'s id at another provider league, and answers CONFLICT for a second id there', async () => {
    const { league, s2026 } = await seasonedLeague();
    const second = await secondMapping(league.id);
    const repository = seasonRepository();
    const add = (providerSeasonId: string) => repository.addSeasonProviderId({ sportLeagueId: league.id, sportLeagueSeasonId: s2026, sportLeagueProviderMappingId: second.mappingId, providerSeasonId });

    await expect(add('w-2026')).resolves.toMatchObject({ outcome: 'ADDED' });
    await expect(add('w-2026-again')).resolves.toEqual({ outcome: 'CONFLICT' });
    await expect(getPrisma().sportLeagueSeasonProviderMapping.findMany({ where: { sportLeagueProviderMappingId: second.mappingId }, select: { providerSeasonId: true } }))
      .resolves.toEqual([{ providerSeasonId: 'w-2026' }]);
  });
});

describe('PrismaSportLeagueSeasonRepository Season slots', () => {
  /** The league of `definedLeague` with its 2028 Season added, and that Season's slot of each definition. */
  async function seasonWithSlots() {
    const defined = await definedLeague();
    const input = season2028(defined);
    await seasonRepository().createNextSeason(input, []);
    const slots = await getPrisma().sportLeagueSeasonCompetitionSlot.findMany({ where: { sportLeagueSeasonId: input.id }, select: { id: true, sportLeagueCompetitionSlotId: true } });
    const slotOf = (definitionId: string) => expectDefined(slots.find((slot) => slot.sportLeagueCompetitionSlotId === definitionId)).id;
    return { ...defined, seasonId: input.id, slotOf };
  }

  it('findCoverableSlots reads the Season\'s slots of the asked definitions, leaving out another definition\'s and another Season\'s', async () => {
    const { seasonId, s2026, definitions, slotOf } = await seasonWithSlots();
    const repository = seasonRepository();

    const rows = await repository.findCoverableSlots(seasonId, [definitions.week]);

    expect(rows).toEqual([expect.objectContaining({ id: slotOf(definitions.week), slotDefinitionId: definitions.week, isTestData: false })]);
    await expect(repository.findCoverableSlots(s2026, [definitions.week])).resolves.toEqual([]);
  });

  it('[leaves-others] setSlotGames keeps only the slot\'s listed games, and a listed game leaves the slot that had it, leaving another slot\'s games when it clears its own', async () => {
    const { league, mappingId, definitions, slotOf } = await seasonWithSlots();
    const repository = seasonRepository();
    const [week, playIn] = [slotOf(definitions.week), slotOf(definitions.playIn)];
    const set = (seasonSlotId: string, externalIds: string[]) => repository.setSlotGames({ sportLeagueId: league.id, sportLeagueProviderMappingId: mappingId, seasonSlotId, externalIds });
    const gamesOf = async (seasonSlotId: string) => (await getPrisma().sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({ where: { sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: { externalId: true } }))
      .map((row) => row.externalId).sort();

    await set(week, ['g-1', 'g-2']);
    await set(playIn, ['g-2', 'g-3']);

    await expect(gamesOf(week)).resolves.toEqual(['g-1']);
    await expect(gamesOf(playIn)).resolves.toEqual(['g-2', 'g-3']);
    await set(week, []);
    await expect(gamesOf(week)).resolves.toEqual([]);
    await expect(gamesOf(playIn)).resolves.toEqual(['g-2', 'g-3']);
  });

  it('findSlotGameChoices reads the slot\'s provider Season id and the Season\'s confirmed games, each on its slot, and null for a slot that does not exist', async () => {
    const { league, mappingId, seasonId, definitions, slotOf } = await seasonWithSlots();
    const repository = seasonRepository();
    const [week, playIn] = [slotOf(definitions.week), slotOf(definitions.playIn)];
    await repository.setSlotGames({ sportLeagueId: league.id, sportLeagueProviderMappingId: mappingId, seasonSlotId: playIn, externalIds: ['g-9'] });

    const choices = await repository.findSlotGameChoices(week);

    expect(choices).toEqual({
      seasonSlotId: week, slotDefinitionId: definitions.week, sportLeagueId: league.id, sportLeagueSeasonId: seasonId,
      provider: { sportLeagueProviderMappingId: mappingId, providerSeasonId: '2028' }, window: null, confirmed: new Map([['g-9', playIn]]),
    });
    await expect(repository.findSlotGameChoices(randomUUID())).resolves.toBeNull();
  });

  it('PrismaParticipantProviderMappingRepository.findTeamsOfFeedIds names the league\'s teams the mapping\'s provider ids name, leaving out an id of no team and another league\'s team, and reads nothing for none', async () => {
    const prisma = getPrisma();
    const { league, mappingId } = await seasonWithSlots();
    const other = await seasonedLeague();
    const [mine, theirs] = [`team-${randomUUID()}`, `team-${randomUUID()}`];
    const teamIn = async (sportLeagueId: string, name: string, externalId: string) => {
      const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name, participantType: 'TEAM' } });
      await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: team.id, sportLeagueId, participantType: 'TEAM', providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId } });
      return team.id;
    };
    const teamId = await teamIn(league.id, 'Choice Team', mine);
    await teamIn(other.league.id, 'Their Team', theirs);
    const { participantProviderMappings } = integrationAdapters(getAppPrisma());
    const at = { sportLeagueId: league.id, sportLeagueProviderMappingId: mappingId };

    const { result, statements } = await recordStatements(() => participantProviderMappings.findTeamsOfFeedIds(at, [mine, mine, theirs, 'no-team']));
    const none = await recordStatements(() => participantProviderMappings.findTeamsOfFeedIds(at, []));

    expect(result).toEqual([{ externalId: mine, participantId: teamId, name: 'Choice Team' }]);
    expect([statements.length, none.statements.length]).toEqual([1, 0]);
  });

  it('PrismaSlotPlayReader.findReleasedSlotIds answers only the slots a released event plays, and findPlacedSlots each played slot\'s event with whether a Game is placed there', async () => {
    const prisma = getPrisma();
    const { league, seasonId, definitions, slotOf } = await seasonWithSlots();
    const [week, playIn] = [slotOf(definitions.week), slotOf(definitions.playIn)];
    const eventOn = async (seasonSlotId: string, status: 'DRAFT' | 'SCHEDULED') => {
      const event = await prisma.sportEvent.create({
        data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, status, name: `Placed ${randomUUID()}`, startDate: expectDefined(eventDatesFromSlots([{ startsAt: new Date('2028-03-01T00:00:00.000Z'), endsAt: null, endsAtPrecision: null }])).startDate },
      });
      await prisma.sportEventSlot.create({ data: { sportEventId: event.id, sportLeagueSeasonId: seasonId, sportLeagueSeasonCompetitionSlotId: seasonSlotId } });
      return event.id;
    };
    await eventOn(week, 'DRAFT');
    const { slotPlays } = integrationAdapters(getAppPrisma());
    await expect(slotPlays.findReleasedSlotIds([week, playIn])).resolves.toEqual(new Set());
    const released = await eventOn(playIn, 'SCHEDULED');

    await expect(slotPlays.findReleasedSlotIds([week, playIn, randomUUID()])).resolves.toEqual(new Set([playIn]));
    await expect(slotPlays.findReleasedSlotIds([week])).resolves.toEqual(new Set());
    await expect(slotPlays.findPlacedSlots([playIn])).resolves.toEqual(new Map([[playIn, { sportEventId: released, hasPlacedGames: false }]]));
    const none = await recordStatements(async () => [await slotPlays.findReleasedSlotIds([]), await slotPlays.findPlacedSlots([])]);
    expect(none.statements).toHaveLength(0);
  });

  it('PrismaSlotPlayWriter.takeSlots puts the event in each new slot once, which PrismaSlotPlayReader.findSlotIdsOfEvents then answers, leaving a slot it was not given free', async () => {
    const prisma = getPrisma();
    const { league, seasonId, definitions, slotOf } = await seasonWithSlots();
    const event = await prisma.sportEvent.create({
      data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, name: `Synced slot event ${randomUUID()}`, startDate: expectDefined(eventDatesFromSlots([{ startsAt: new Date('2028-03-01T00:00:00.000Z'), endsAt: null, endsAtPrecision: null }])).startDate },
    });
    const { slotPlays, slotPlayWriter } = integrationAdapters(getAppPrisma());
    await expect(slotPlays.findSlotIdsOfEvents([event.id])).resolves.toEqual(new Map());
    const take = () => asWriteRoute(() => slotPlayWriter.takeSlots([{ sportEventId: event.id, sportLeagueSeasonId: seasonId, seasonSlotId: slotOf(definitions.week) }]));

    await take();
    await take();

    await expect(prisma.sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } }))
      .resolves.toEqual([{ sportLeagueSeasonCompetitionSlotId: slotOf(definitions.week) }]);
    await expect(slotPlays.findSlotIdsOfEvents([event.id, randomUUID()])).resolves.toEqual(new Map([[event.id, [slotOf(definitions.week)]]]));
  });
});
