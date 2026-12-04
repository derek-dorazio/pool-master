/**
 * The Prisma adapter for a sport league's Seasons (#2003) against real Postgres: what the events
 * sync reads of them, the daily current-Season recompute's reads and writes, and the League page's
 * Seasons read. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Sport } from '@poolmaster/shared/domain';
import { PrismaSportLeaguePageReader } from '../../../packages/core-api/src/adapters/prisma-sport-league-page-reader';
import { PrismaSportLeagueSeasonRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { mapEventToProvider } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { linkTestSlot, testSlotDefinitionId, testSlotIdIn } from '../../support/test-slots';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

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

/** One event in `seasonId`, kept under the provider's id for it as the sync makes one when `synced`, else a test event with none. */
async function eventIn(sportLeagueId: string, seasonId: string, synced: boolean) {
  const prisma = getPrisma();
  const event = await prisma.sportEvent.create({
    data: {
      sportLeagueId: sportLeagueId, sportLeagueSeasonId: seasonId, name: `Season event ${randomUUID()}`,
      startDate: new Date('2026-03-01T00:00:00.000Z'),
    },
  });
  if (synced) await mapEventToProvider(prisma, event.id, { providerId: 'balldontlie', externalId: `season-${event.id}` }, 'nba');
}

describe('PrismaSportLeagueSeasonRepository', () => {
  it('finds a Season by id with its span and championship year, and null for an id no Season has', async () => {
    const { league, s2026 } = await seasonedLeague();
    const repository = new PrismaSportLeagueSeasonRepository(getPrisma());

    await expect(repository.findById(s2026)).resolves.toEqual({
      id: s2026, sportLeagueId: league.id, name: '2026', championshipYear: 2026,
      startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-12-31T23:59:59.999Z'),
    });
    await expect(repository.findById(randomUUID())).resolves.toBeNull();
  });

  it('gives the sync every Season of the league earliest first, each with the provider id of the mapping asked for, and none for another mapping', async () => {
    const { league, mappingId, s2025, s2026, s2027 } = await seasonedLeague();
    const repository = new PrismaSportLeagueSeasonRepository(getPrisma());

    const seasons = await repository.findForSync(league.id, mappingId);
    const otherMapping = await repository.findForSync(league.id, randomUUID());

    expect(seasons.map((season) => [season.id, season.providerSeasonId])).toEqual([[s2025, '2025'], [s2026, '2026'], [s2027, '2027']]);
    expect(otherMapping.map((season) => season.providerSeasonId)).toEqual([null, null, null]);
  });

  it('reads each league\'s current Season and its Seasons\' spans, marking only a Season the sync has made an event in', async () => {
    const { league, s2025, s2026, s2027 } = await seasonedLeague();
    await eventIn(league.id, s2026, true);
    await eventIn(league.id, s2027, false);
    const repository = new PrismaSportLeagueSeasonRepository(getPrisma());

    const facts = (await repository.findCurrentSeasonFacts()).find((row) => row.sportLeagueId === league.id);

    expect(facts?.currentSeasonId).toBe(s2025);
    expect(facts?.seasons.map((season) => [season.id, season.hasSyncedEvent])).toEqual(expect.arrayContaining([[s2025, false], [s2026, true], [s2027, false]]));
    expect(facts?.seasons).toHaveLength(3);
  });

  it('moves each league\'s current Season as told, clears one to null, and writes nothing for no changes', async () => {
    const first = await seasonedLeague();
    const second = await seasonedLeague();
    const repository = new PrismaSportLeagueSeasonRepository(getPrisma());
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

describe('PrismaSportLeagueSeasonRepository test slots (#2004)', () => {
  const STARTS = new Date('2026-05-01T12:00:00.000Z');

  it('adds a labelled test slot to the Season on one of the league\'s definitions, copying its series format, and refuses a label the Season already has on that definition', async () => {
    const { league, s2026 } = await seasonedLeague();
    const prisma = getPrisma();
    const slotDefinitionId = await testSlotDefinitionId(prisma, league.id, s2026);
    const repository = new PrismaSportLeagueSeasonRepository(prisma);
    const input = { sportLeagueId: league.id, sportLeagueSeasonId: s2026, slotDefinitionId, label: 'QA 1', startsAt: STARTS, endsAt: null };

    const created = await repository.createTestSlot(input);
    if (created.outcome !== 'CREATED') throw new Error(`Expected CREATED, got ${created.outcome}`);
    expect(created.slot).toMatchObject({ slotDefinitionId, isTestData: true, label: 'QA 1', startsAt: STARTS, endsAt: null, seriesFormat: 'SINGLE_GAME', seriesGames: 1 });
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
    const repository = new PrismaSportLeagueSeasonRepository(prisma);
    const input = { sportLeagueId: league.id, sportLeagueSeasonId: s2026, label: 'QA', startsAt: STARTS, endsAt: null };

    await expect(repository.createTestSlot({ ...input, slotDefinitionId: otherDefinitionId })).resolves.toEqual({ outcome: 'DEFINITION_NOT_FOUND' });
    await expect(repository.createTestSlot({ ...input, sportLeagueSeasonId: s2027, slotDefinitionId })).resolves.toEqual({ outcome: 'COMPETITION_NOT_IN_SEASON' });
  });

  it('finds a slot with its league and Season, with no event while free and its event once one covers it, and null for an id no slot has', async () => {
    const { league, s2026 } = await seasonedLeague();
    const prisma = getPrisma();
    const freeSlotId = await testSlotIdIn(prisma, league.id, s2026, STARTS);
    const event = await prisma.sportEvent.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: s2026, name: `Event ${randomUUID().slice(0, 8)}`, startDate: STARTS } });
    const takenSlotId = await linkTestSlot(prisma, event);
    const repository = new PrismaSportLeagueSeasonRepository(prisma);

    await expect(repository.findSlot(freeSlotId)).resolves.toMatchObject({ sportLeagueId: league.id, sportLeagueSeasonId: s2026, sportEventId: null, slot: { id: freeSlotId, isTestData: true } });
    await expect(repository.findSlot(takenSlotId)).resolves.toMatchObject({ sportEventId: event.id, slot: { id: takenSlotId } });
    await expect(repository.findSlot(randomUUID())).resolves.toBeNull();
  });
});

/** The NFL's reference row, seeded by the baseline migration with its Seasons. */
const NFL_ID = 'f91f2566-1978-4171-a706-ae417c4d601a';
/** College football: its bowls and conference championships are placed by confirmed games (#2349). */
const NCAA_FOOTBALL_ID = '37b259d2-b681-4ca5-94d4-894d5e9bcc10';

describe('PrismaSportLeaguePageReader.readSeasons', () => {
  it('gives each of the NFL\'s Seasons its phases, each with its one competition named by the phase (a competition the migration gave no slots an empty list), and BALLDONTLIE\'s id for it by provider', async () => {
    const seasons = expectDefinedSeasons(await new PrismaSportLeaguePageReader(getPrisma()).readSeasons(NFL_ID));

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
    const { selectedProviderMappingId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: NCAA_FOOTBALL_ID }, select: { selectedProviderMappingId: true } });
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: NCAA_FOOTBALL_ID }, select: { id: true } });
    await prisma.sportLeague.update({ where: { id: NCAA_FOOTBALL_ID }, data: { selectedProviderMappingId: mapping.id } });
    const seasons = await new PrismaSportLeaguePageReader(prisma).readSeasons(NCAA_FOOTBALL_ID)
      .finally(() => prisma.sportLeague.update({ where: { id: NCAA_FOOTBALL_ID }, data: { selectedProviderMappingId } }));
    const slots = expectDefinedSeasons(seasons).flatMap((season) => season.phases.flatMap((phase) => phase.competitions.flatMap((competition) => competition.slots)));

    const confirmedKeys = new Set(slots.filter((slot) => slot.placedByConfirmedGames).map((slot) => slot.key));
    expect([...confirmedKeys].sort()).toEqual(['BOWLS', 'CONFERENCE_CHAMPIONSHIPS']);
    expect(slots.filter((slot) => slot.placedByConfirmedGames && slot.placedByWindow)).toEqual([]);
    expect(slots.filter((slot) => !confirmedKeys.has(slot.key)).length).toBeGreaterThan(0);
  });

  it('sets a date-window slot\'s window with all three columns together, and says a confirmed-games slot takes none (#2149)', async () => {
    // The migration maps college football to its feed but leaves the league switched off: select that mapping for the read.
    const prisma = getPrisma();
    const repository = new PrismaSportLeagueSeasonRepository(prisma);
    const { selectedProviderMappingId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: NCAA_FOOTBALL_ID }, select: { selectedProviderMappingId: true } });
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: NCAA_FOOTBALL_ID }, select: { id: true } });
    const slotPlacedBy = (matchType: 'DATE_WINDOW' | 'REST_OF_PHASE') => prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({
      where: { sportLeagueId: NCAA_FOOTBALL_ID, isTestData: false, definition: { providerMappings: { some: { sportLeagueProviderMappingId: mapping.id, matchType } } } },
      select: { id: true, windowStartsAt: true, windowEndsAt: true, windowStatus: true },
    });
    const windowed = await slotPlacedBy('DATE_WINDOW');
    const bowls = await slotPlacedBy('REST_OF_PHASE');
    await prisma.sportLeague.update({ where: { id: NCAA_FOOTBALL_ID }, data: { selectedProviderMappingId: mapping.id } });
    try {
      await expect(repository.findSlotWindowTarget(windowed.id)).resolves.toMatchObject({ seasonSlotId: windowed.id, placedByWindow: true, status: expect.any(String) });
      await expect(repository.findSlotWindowTarget(bowls.id)).resolves.toMatchObject({ seasonSlotId: bowls.id, placedByWindow: false });
      await expect(repository.findSlotWindowTarget(randomUUID())).resolves.toBeNull();

      const window = { startsAt: new Date('2027-12-18T10:00:00Z'), endsAt: new Date('2027-12-21T12:00:00Z'), status: 'CONFIRMED' as const };
      await repository.setSlotWindow(windowed.id, window);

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
        expect(target?.otherWindows).toContainEqual({ seasonSlotId: windowed.id, key: expect.any(String), startsAt: window.startsAt, endsAt: window.endsAt });
        expect(target?.otherWindows.some((other) => other.seasonSlotId === sibling.id)).toBe(false);
      }
    } finally {
      await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: windowed.id }, data: { windowStartsAt: windowed.windowStartsAt, windowEndsAt: windowed.windowEndsAt, windowStatus: windowed.windowStatus } });
      await prisma.sportLeague.update({ where: { id: NCAA_FOOTBALL_ID }, data: { selectedProviderMappingId } });
    }
  });

  it('with no selected provider mapping says no slot takes a window', async () => {
    const prisma = getPrisma();
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: NCAA_FOOTBALL_ID }, select: { id: true } });
    const { selectedProviderMappingId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: NCAA_FOOTBALL_ID }, select: { selectedProviderMappingId: true } });
    const windowed = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({
      where: { sportLeagueId: NCAA_FOOTBALL_ID, isTestData: false, definition: { providerMappings: { some: { sportLeagueProviderMappingId: mapping.id, matchType: 'DATE_WINDOW' } } } },
      select: { id: true },
    });
    await prisma.sportLeague.update({ where: { id: NCAA_FOOTBALL_ID }, data: { selectedProviderMappingId: null } });
    try {
      await expect(new PrismaSportLeagueSeasonRepository(prisma).findSlotWindowTarget(windowed.id)).resolves.toMatchObject({ seasonSlotId: windowed.id, placedByWindow: false, otherWindows: [] });
    } finally {
      await prisma.sportLeague.update({ where: { id: NCAA_FOOTBALL_ID }, data: { selectedProviderMappingId } });
    }
  });

  it('gives a league with no Seasons none, and null for a league that does not exist', async () => {
    const { league } = await seasonedLeague();
    await getPrisma().sportLeague.update({ where: { id: league.id }, data: { currentSeasonId: null } });
    await getPrisma().sportLeagueSeason.deleteMany({ where: { sportLeagueId: league.id } });
    const reader = new PrismaSportLeaguePageReader(getPrisma());

    await expect(reader.readSeasons(league.id)).resolves.toEqual([]);
    await expect(reader.readSeasons(randomUUID())).resolves.toBeNull();
  });
});

function expectDefinedSeasons<T>(seasons: T[] | null): T[] {
  if (seasons === null) throw new Error('Expected the NFL to have Seasons');
  return seasons;
}
