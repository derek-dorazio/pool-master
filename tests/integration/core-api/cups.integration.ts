/**
 * Cups against Postgres (#841, #2036): the queries cup standings are worked out from, a sport
 * league's cup definitions, the real Season slots crowning waits on, and the crowning write.
 */
import { randomUUID } from 'node:crypto';
import { ContestType, CupCoverage, CupName, ScoringDefinition, CupStatus, CupTrophy, ProviderSyncFindingKind, ProviderSyncFindingSeverity, SeasonSlotStatus, SlotWindowStatus, Sport, StartPrecision, type ProviderSyncFindingRaise } from '@poolmaster/shared/domain';
import { PrismaCupRepository } from '../../../packages/core-api/src/adapters';
import { STANDARD_PROFILE, placesOf } from '../../support/points-profiles';
import {
  asWriteRouteCalls,
  asWriteRoute,
  cleanupTestData,
  createTestUser,
  ensureSeasonCupDefinition,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationOwners,
} from '../helpers';
import { fixtureSeasonId, freshEventEdition } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { contestOnEvents, firstCoveredSeasonSlotIdRow, writeFixtureConfiguration } from '../../support/contest-rows';
import { PrismaChampionshipRepository } from '../../../packages/core-api/src/adapters/prisma-championship-repository';
import { PrismaLeagueChampionshipYearRepository } from '../../../packages/core-api/src/adapters/prisma-league-championship-year-repository';
import { createEventOnSlots, createSlottedEvent } from '../../support/slotted-events';
import { expectDefined } from '../../support/expect-defined';
import { adaptersOver, seedUnit } from '../../support/adapters-over';
import { dateSyncedSlot, linkUndatedSyncedSlot, testSlotIdIn } from '../../support/test-slots';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { writeSettledStandings, writeSquadFinishes } from '../../support/settled-standings';
import { rowLocksOver } from '../../support/lock-code';
import { insertTestSportLeague } from '../../support/test-sport-league';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

async function seedLeague() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const commissioner = await createTestUser({ firstName: 'Cup', lastName: `Keeper${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `CUP${suffix.toUpperCase()}`, name: `Cup League ${suffix}` } });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: commissioner.user.id, role: 'COMMISSIONER' } });
  const squad = (name: string) => prisma.squad.create({ data: { leagueId: league.id, name: `${name} ${suffix}`, createdBy: commissioner.user.id } });
  const squads = { eagles: await squad('Eagles'), birdies: await squad('Birdies') };

  /** A contest of `championshipYear` on a fresh edition of the fixture tour, or of `sportLeagueId` when given. */
  const contest = async (name: string, options: {
    championshipYear?: number;
    status?: 'DRAFT' | 'OPEN' | 'ACTIVE' | 'COMPLETED';
    startDate?: string;
    sportLeagueId?: string;
    places?: Array<[squadId: string, position: number | null]>;
  } = {}) => {
    const edition = await freshEventEdition(prisma, { championshipYear: options.championshipYear ?? 2026, sportLeagueId: options.sportLeagueId });
    const event = await createSlottedEvent(prisma, { ...edition, name: `${name} ${suffix}`, slots: [{ startsAt: new Date(options.startDate ?? '2026-04-09T12:00:00.000Z') }] });
    const status = options.status ?? 'COMPLETED';
    const row = await prisma.contest.create({
      data: {
        leagueId: league.id,
        ...(await contestOnEvents(prisma, [event.id])),
        name,
        status,
        contestType: 'TIERED',
        endsAt: status === 'COMPLETED' ? new Date('2026-04-12T23:00:00.000Z') : null,
      },
    });
    const places = [];
    for (const [index, [squadId, position]] of (options.places ?? []).entries()) {
      const entry = await prisma.contestEntry.create({ data: { contestId: row.id, squadId, entryNumber: index + 1, name: `Entry ${index + 1}` } });
      places.push({ contestEntryId: entry.id, position, displayPosition: null, scoredPickCount: 4 });
    }
    await writeSettledStandings(prisma, row.id, places);
    // A cup is a Season's (#2014): each year these tests name a cup for has one.
    for (const year of [2024, 2025, 2026, 2027]) {
      await fixtureSeasonId(prisma, edition.sportLeagueId, year);
    }
    return { contest: row, event, seasonSlotId: await firstCoveredSeasonSlotIdRow(prisma, row.id), sportLeagueId: options.sportLeagueId ?? edition.sportLeagueId };
  };
  /** The league's Season Cup key of the sports league's `championshipYear`. */
  const cupKey = async (sportLeagueId: string, championshipYear = 2026, leagueId = league.id) => ({
    leagueId, championshipYear, sportLeagueId, cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId, prisma),
  });
  return { league, commissioner, squads, contest, cupKey };
}

describe('PrismaCupRepository (#841)', () => {
  it('[leaves-others] keeps a finding about a cup as one row per cup (raiseIn counts only the cup raised again), read back naming the cup by its league, year and name, resolved by cup (PrismaProviderSyncFindingRepository.resolveOpenOfCup, the other cup\'s kept open), and refused for a cup of another sport league (#2036)', async () => {
    const prisma = getPrisma();
    const cups = asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())));
    const findings = asWriteRouteCalls(integrationOwners().ingestion.providerSyncFindings);
    const { league, contest, cupKey } = await seedLeague();
    const { sportLeagueId } = await contest('Masters');
    const first = await asWriteRoute(async () => cups.ensure(await cupKey(sportLeagueId)));
    const second = await cups.ensure(await cupKey(sportLeagueId, 2027));
    const waiting = (cupId: string): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId,
      sportEventId: null, providerId: null, providerValue: null, providerValueName: null, cupId,
    });
    const seenAt = new Date('2026-12-01T12:00:00.000Z');

    await findings.raise([waiting(first.id), waiting(second.id)], seenAt);
    await findings.raise([waiting(first.id)], seenAt);
    await findings.resolveOpenOfCup({ kind: ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST, cupId: second.id }, seenAt);

    const rows = await prisma.providerSyncFinding.findMany({ where: { cupId: { in: [first.id, second.id] } }, select: { id: true, cupId: true, seenCount: true, status: true } });
    expect(rows.map(({ cupId, seenCount, status }) => ({ cupId, seenCount, status })).sort((a, b) => (a.seenCount - b.seenCount))).toEqual([
      { cupId: second.id, seenCount: 1, status: 'RESOLVED' },
      { cupId: first.id, seenCount: 2, status: 'OPEN' },
    ]);
    const firstRow = rows.find((row) => row.cupId === first.id);
    await expect(findings.findById(firstRow?.id ?? '')).resolves.toMatchObject({
      cup: { id: first.id, leagueName: league.name, championshipYear: 2026, nameKind: CupName.SEASON, properName: null },
    });

    const otherLeague = await prisma.sportLeague.findFirstOrThrow({ where: { id: { not: sportLeagueId } }, select: { id: true } });
    await expect(prisma.providerSyncFinding.create({
      data: { kind: ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: otherLeague.id, cupId: first.id, firstSeenAt: seenAt, lastSeenAt: seenAt, statusChangedAt: seenAt },
    })).rejects.toThrow(/provider_sync_findings_cup_id_fkey/);
  });

  it('makes one cup per league, Season and cup definition, returning the same cup when asked again', async () => {
    const repo = asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())));
    const { league, contest, cupKey } = await seedLeague();
    const { sportLeagueId } = await contest('Masters');
    const key = await cupKey(sportLeagueId);

    const first = await asWriteRoute(() => repo.ensure(key));
    const again = await repo.ensure(key);
    await repo.ensure({ ...key, championshipYear: 2027 });

    expect(again.id).toBe(first.id);
    expect((await repo.findByLeagueSeason(league.id, 2026)).map((cup) => cup.id)).toEqual([first.id]);
    await expect(repo.findById(first.id)).resolves.toMatchObject(key);
  });

  /** A league's cup contests in two seasons and two tours, plus a draft. */
  async function seedCupContests() {
    const prisma = getPrisma();
    const repo = asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())));
    const { league, contest } = await seedLeague();
    const { sportLeagueId } = await contest('Open', { startDate: '2026-06-18T12:00:00.000Z', status: 'ACTIVE' });
    await contest('Masters', { startDate: '2026-04-09T12:00:00.000Z' });
    await contest('Draft', { status: 'DRAFT' });
    await contest('Last season', { championshipYear: 2025, startDate: '2025-04-10T12:00:00.000Z' });
    const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: 'GOLF' } });
    const otherTour = await prisma.sportLeague.upsert({
      where: { sportId_name: { sportId: sport.id, name: 'Fixture Tour B (cups)' } },
      create: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: 'Fixture Tour B (cups)' },
      update: {},
    });
    await contest('Other tour', { sportLeagueId: otherTour.id, startDate: '2026-05-01T12:00:00.000Z' });
    return { repo, league, sportLeagueId };
  }

  it('findContestsOfSeasons reads the league\'s contests of each Season named, with its season and sports league, by first event start, leaving out drafts, other seasons and other sports leagues (#1166)', async () => {
    const { repo, league, sportLeagueId } = await seedCupContests();
    const other = await seedLeague();

    const both = await repo.findContestsOfSeasons(league.id, [{ championshipYear: 2025, sportLeagueId }, { championshipYear: 2026, sportLeagueId }]);
    const season = await repo.findContestsOfSeasons(league.id, [{ championshipYear: 2026, sportLeagueId }]);

    expect(both.map((row) => [row.contest.name, row.contest.status, row.championshipYear, row.contest.completedAt?.toISOString() ?? null])).toEqual([
      ['Last season', 'COMPLETED', 2025, '2026-04-12T23:00:00.000Z'],
      ['Masters', 'COMPLETED', 2026, '2026-04-12T23:00:00.000Z'],
      ['Open', 'ACTIVE', 2026, null],
    ]);
    expect(season).toEqual(both.slice(1));
    await expect(repo.findContestsOfSeasons(other.league.id, [{ championshipYear: 2026, sportLeagueId }])).resolves.toEqual([]);
    await expect(repo.findContestsOfSeasons(league.id, [])).resolves.toEqual([]);
  });

  it('lists a contest for a cup once one of its covered slots has its event, and not before, the same on the Cups page as where only its places are read', async () => {
    const prisma = getPrisma();
    const repo = new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const { league, contest } = await seedLeague();
    const { contest: started, sportLeagueId } = await contest('First slot placed');
    const { contest: unplaced } = await contest('No slot placed');
    const { sportLeagueSeasonId } = started;
    const emptySlot = () => testSlotIdIn(prisma, sportLeagueId, sportLeagueSeasonId, new Date('2026-08-06T12:00:00.000Z'));
    await prisma.contestSeasonSlot.create({ data: { contestId: started.id, sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: await emptySlot() } });
    await prisma.contestSeasonSlot.deleteMany({ where: { contestId: unplaced.id } });
    await prisma.contestSeasonSlot.create({ data: { contestId: unplaced.id, sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: await emptySlot() } });
    const seasons = [{ championshipYear: 2026, sportLeagueId }];

    expect((await repo.findContestsOfSeasons(league.id, seasons)).map((row) => row.contest.id)).toEqual([started.id]);
    expect((await repo.findCountableContestsOfSeasons(league.id, seasons)).map((row) => [row.contest.id, row.contest.slotDefinitionIds.length])).toEqual([[started.id, 2]]);
  });

  it('ends a slot known by its last day alone when that day ends in its sport league, and names the day; a timed end names none', async () => {
    const prisma = getPrisma();
    const repo = new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const { contest } = await seedLeague();
    const newYork = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `New York Tour ${randomUUID().slice(0, 8)}`, championshipYear: 2026 });
    await prisma.sportLeague.update({ where: { id: newYork.id }, data: { timeZone: 'America/New_York' } });
    const final = await contest('Final', { sportLeagueId: newYork.id });
    const slotOf = async () => expectDefined((await repo.findSeasons([{ sportLeagueId: newYork.id, championshipYear: 2026 }])).at(0)?.slots.at(0));
    const end = (endsAt: string, endsAtPrecision: StartPrecision) => dateSyncedSlot(prisma, final.seasonSlotId, { startsAt: new Date('2026-02-01T20:00:00.000Z'), endsAt: new Date(endsAt), endsAtPrecision });

    await end('2026-02-08T00:00:00.000Z', StartPrecision.DATE);
    await expect(slotOf()).resolves.toMatchObject({ endsAt: new Date('2026-02-09T05:00:00.000Z'), lastDay: '2026-02-08' });
    await end('2026-02-08T23:00:00.000Z', StartPrecision.DATE_TIME);
    await expect(slotOf()).resolves.toMatchObject({ endsAt: new Date('2026-02-08T23:00:00.000Z'), lastDay: null });
  });

  it('reads the league\'s open cups of every season oldest first and of one season, and the seasons one has a listed contest in, leaving out a crowned cup, a season with only a draft and another league (#1166)', async () => {
    const repo = asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())));
    const { league, contest, cupKey } = await seedLeague();
    const other = await seedLeague();
    const { sportLeagueId } = await contest('Masters');
    await contest('Open', { status: 'ACTIVE' });
    await contest('Last season', { championshipYear: 2025 });
    await contest('The season before', { championshipYear: 2024 });
    await contest('Next season draft', { championshipYear: 2027, status: 'DRAFT' });
    const cups = [];
    for (const year of [2024, 2025, 2026, 2027]) cups.push(await repo.ensure(await cupKey(sportLeagueId, year)));
    const [oldest, last, current, next] = cups;
    await repo.crown(oldest.id, { crownedAt: new Date('2024-12-01T12:00:00.000Z'), pointsProfileId: STANDARD_PROFILE.id, contests: [], standings: [] });
    await repo.ensure(await cupKey(sportLeagueId, 2026, other.league.id));

    expect((await repo.findOpenByLeague(league.id)).map((cup) => cup.id)).toEqual([last.id, current.id, next.id]);
    await expect(repo.findOpenByLeagueYear(league.id, 2026)).resolves.toEqual([current]);
    await expect(repo.findOpenByLeagueYear(league.id, 2024)).resolves.toEqual([]);
    // A cup's year is its contests', so the calendar the year pickers list has the crowned cup's and the open ones'.
    const { openContestYears } = await new PrismaLeagueChampionshipYearRepository(getAppPrisma()).readCalendarInput(league.id, new Date('2026-06-01T00:00:00.000Z'));
    expect(openContestYears).toEqual(expect.arrayContaining([2024, 2025, 2026]));
  });

  it('reads each squad\'s settled finish in the contests', async () => {
    const prisma = getPrisma();
    const repo = asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())));
    const { league, squads, contest } = await seedLeague();
    const { contest: masters } = await contest('Masters');
    await writeSquadFinishes(prisma, masters.id, [
      { leagueId: league.id, championshipYear: 2026, squadId: squads.eagles.id, contestId: masters.id, place: 1, tiedCount: 1, rankedEntryCount: 3 },
      { leagueId: league.id, championshipYear: 2026, squadId: squads.birdies.id, contestId: masters.id, place: 2, tiedCount: 2, rankedEntryCount: 3 },
    ]);

    const finishes = await repo.findFinishes([masters.id]);

    expect([...finishes].sort((left, right) => left.place - right.place)).toEqual([
      { contestId: masters.id, squadId: squads.eagles.id, place: 1, tiedCount: 1, rankedEntryCount: 3 },
      { contestId: masters.id, squadId: squads.birdies.id, place: 2, tiedCount: 2, rankedEntryCount: 3 },
    ]);
    await expect(repo.findFinishes([])).resolves.toEqual([]);
  });

  it('crowns an open cup once, freezing its standings and points profile, and refuses a crowned cup without a crowning date', async () => {
    const prisma = getPrisma();
    const repo = asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())));
    const { league, squads, contest, cupKey } = await seedLeague();
    const { sportLeagueId } = await contest('Masters');
    const cup = await asWriteRoute(async () => repo.ensure(await cupKey(sportLeagueId)));
    const crownedAt = new Date('2026-09-30T12:00:00.000Z');
    const standing = (squadId: string, position: number, points: number, trophy: CupTrophy | null) => ({
      cupId: cup.id, squadId, position, displayPosition: String(position), points, wins: position === 1 ? 1 : 0, podiums: 1, contestsCounted: 1, trophy,
    });
    const standings = [standing(squads.eagles.id, 1, 1000, CupTrophy.CHAMPION), standing(squads.birdies.id, 2, 800, CupTrophy.RUNNER_UP)];
    const profile = await asWriteRouteCalls(integrationOwners().profiles.pointsProfiles).findOrCreateForLeague(league.id, placesOf([10, 5]));

    expect(cup).toMatchObject({ status: CupStatus.OPEN, crownedAt: null });
    await expect(prisma.cup.update({ where: { id: cup.id }, data: { status: 'CROWNED' } })).rejects.toThrow();

    const crowned = await repo.crown(cup.id, { crownedAt, pointsProfileId: profile.id, contests: [], standings });
    const again = await repo.crown(cup.id, { crownedAt, pointsProfileId: STANDARD_PROFILE.id, contests: [], standings });

    expect(crowned).toMatchObject({ status: 'crowned', cup: { id: cup.id, status: CupStatus.CROWNED, crownedAt } });
    expect(again).toEqual({ status: 'notCrowned' });
    await expect(repo.findById(cup.id)).resolves.toMatchObject({ status: CupStatus.CROWNED, crownedAt });
    await expect(prisma.cup.findUniqueOrThrow({
      where: { id: cup.id },
      select: { crownedPointsProfileId: true, standings: { orderBy: { position: 'asc' }, select: { cupId: true, squadId: true, position: true, displayPosition: true, points: true, wins: true, podiums: true, contestsCounted: true, trophy: true } } },
    })).resolves.toEqual({ crownedPointsProfileId: profile.id, standings });
  });

  it('reads each sport league\'s cup definitions with their coverage, listed slots and contest types, and none for a league with none (#2036)', async () => {
    const prisma = getPrisma();
    const repo = asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())));
    const { contest } = await seedLeague();
    const { sportLeagueId, seasonSlotId } = await contest('Masters');
    const seasonCupId = await ensureSeasonCupDefinition(sportLeagueId, prisma);
    const { sportLeagueCompetitionSlotId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId } });
    const majors = await prisma.sportLeagueCupDefinition.upsert({
      where: { sportLeagueId_key: { sportLeagueId, key: 'MAJORS' } },
      update: {},
      create: {
        sportLeagueId, key: 'MAJORS', coverage: 'LISTED_SLOTS', nameKind: 'MAJORS', description: 'The majors.',
        slots: { create: [{ sportLeagueCompetitionSlotId }] },
        contestTypes: { create: [{ contestType: 'TIERED' }] },
      },
    });

    const definitions = await repo.findDefinitions([sportLeagueId, sportLeagueId]);

    expect(definitions.map((row) => [row.id, row.coverage, row.nameKind, row.slotDefinitionIds, [...row.contestTypes].sort()])).toEqual([
      [majors.id, CupCoverage.LISTED_SLOTS, CupName.MAJORS, [sportLeagueCompetitionSlotId], ['TIERED']],
      [seasonCupId, CupCoverage.ALL_SLOTS, CupName.SEASON, [], ['BUDGET_PICK', 'TIERED']],
    ]);
    await expect(repo.findDefinitions([])).resolves.toEqual([]);
  });

  it('reads a contest as a cup counts it, with its league, Season, covered slot definitions and whether its setup counts in cups, and null for one that is gone (#2036)', async () => {
    const prisma = getPrisma();
    const repo = asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())));
    const { league, contest } = await seedLeague();
    const { contest: masters, sportLeagueId, seasonSlotId } = await contest('Masters');
    const { sportLeagueCompetitionSlotId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId } });

    const row = await repo.findLeagueContest(masters.id);

    // A contest with no configuration has no template to count in cups.
    expect(row).toMatchObject({ leagueId: league.id, championshipYear: 2026, sportLeagueId, contest: { id: masters.id, countsInCups: false, slotDefinitionIds: [sportLeagueCompetitionSlotId] } });
    await expect(repo.findLeagueContest(randomUUID())).resolves.toBeNull();
  });

  it('reads each Season asked for once, with its unstated schedule and its real slots, each with its status, its end (its window\'s while its games have none) and its event, leaving out test slots and other Seasons (#2036)', async () => {
    const prisma = getPrisma();
    const repo = asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())));
    const { contest, commissioner } = await seedLeague();
    const masters = await contest('Masters');
    const open = await contest('Open');
    const lastSeason = await contest('Last season', { championshipYear: 2025 });
    // The Masters slot completed by a root admin, dated by the sync, with a confirmed window; the
    // Open's final round a synced slot the feed has not dated, with only its window.
    const seasons = adaptersOver(prisma).sportLeagueSeasons;
    const { startsAt: mastersStart } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: masters.seasonSlotId }, select: { startsAt: true } });
    await dateSyncedSlot(prisma, masters.seasonSlotId, { startsAt: expectDefined(mastersStart ?? undefined), endsAt: new Date('2026-04-12T23:00:00.000Z') });
    await seedUnit(prisma, async () => seasons.setSlotWindow(masters.seasonSlotId, { startsAt: new Date('2026-04-09T00:00:00.000Z'), endsAt: new Date('2026-04-13T00:00:00.000Z'), status: SlotWindowStatus.CONFIRMED }, []));
    await setSlotStatusByHand(prisma, [masters.seasonSlotId], SeasonSlotStatus.COMPLETED, commissioner.user.id);
    const openFinal = await linkUndatedSyncedSlot(prisma, open.event);
    await seedUnit(prisma, async () => seasons.setSlotWindow(openFinal, { startsAt: new Date('2026-07-16T00:00:00.000Z'), endsAt: new Date('2026-07-20T00:00:00.000Z'), status: SlotWindowStatus.CONFIRMED }, []));
    // A root admin's test slot in the same Season, with an event on it.
    const qaSlotId = await testSlotIdIn(prisma, masters.sportLeagueId, await fixtureSeasonId(prisma, masters.sportLeagueId, 2026), new Date('2026-08-06T12:00:00.000Z'));
    const qaEvent = await createEventOnSlots(prisma, { sportLeagueId: masters.sportLeagueId, sportLeagueSeasonId: await fixtureSeasonId(prisma, masters.sportLeagueId, 2026), name: `QA run ${randomUUID().slice(0, 8)}`, seasonSlotIds: [qaSlotId] });

    const cupSeasons = await repo.findSeasons([{ sportLeagueId: masters.sportLeagueId, championshipYear: 2026 }]);

    expect(cupSeasons.map((season) => [season.sportLeagueId, season.championshipYear, season.scheduleState])).toEqual([[masters.sportLeagueId, 2026, null]]);
    const slots = cupSeasons.flatMap((season) => season.slots);
    const mastersSlot = slots.find((slot) => slot.event?.name === masters.event.name);
    expect(mastersSlot).toMatchObject({ status: SeasonSlotStatus.COMPLETED, endsAt: new Date('2026-04-12T23:00:00.000Z') });
    // Undated, the Open's end is its window's.
    const { sportLeagueCompetitionSlotId: openFinalDefinitionId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: openFinal }, select: { sportLeagueCompetitionSlotId: true } });
    expect(slots.find((slot) => slot.slotDefinitionId === openFinalDefinitionId)).toMatchObject({ endsAt: new Date('2026-07-20T00:00:00.000Z') });
    expect(slots.some((slot) => slot.event?.name === qaEvent.name || slot.event?.name === lastSeason.event.name)).toBe(false);
    await expect(repo.findSeasons([])).resolves.toEqual([]);
  });

  it('finds the open cups of every league on a slot\'s Season whose definition covers it: every-slot cups and cups listing it, never a crowned one or one listing other slots (#2036)', async () => {
    const prisma = getPrisma();
    const repo = asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())));
    const { squads, contest, cupKey } = await seedLeague();
    const other = await seedLeague();
    const masters = await contest('Masters');
    const open = await contest('Open');
    const { sportLeagueId } = masters;
    const slotDefinitionOf = async (seasonSlotId: string) => (await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId } })).sportLeagueCompetitionSlotId;
    const listing = await prisma.sportLeagueCupDefinition.upsert({
      where: { sportLeagueId_key: { sportLeagueId, key: 'LISTED' } },
      update: {},
      create: { sportLeagueId, key: 'LISTED', coverage: 'LISTED_SLOTS', nameKind: 'MAJORS', description: 'A listed cup.', contestTypes: { create: [{ contestType: 'TIERED' }] } },
    });
    const seasonCup = await asWriteRoute(async () => repo.ensure(await cupKey(sportLeagueId)));
    const otherLeagueCup = await repo.ensure(await cupKey(sportLeagueId, 2026, other.league.id));
    const lastSeasonCup = await repo.ensure(await cupKey(sportLeagueId, 2025));
    const listedCup = await repo.ensure({ ...(await cupKey(sportLeagueId)), cupDefinitionId: listing.id });
    const crowned = await repo.ensure({ ...(await cupKey(sportLeagueId, 2026, other.league.id)), cupDefinitionId: listing.id });
    await repo.crown(crowned.id, { crownedAt: new Date(), pointsProfileId: STANDARD_PROFILE.id, contests: [], standings: [{
      cupId: crowned.id, squadId: squads.eagles.id, position: 1, displayPosition: '1', points: 0, wins: 0, podiums: 0, contestsCounted: 0, trophy: null,
    }] });
    // The listed cups list the Masters' slot definition only.
    if (await slotDefinitionOf(masters.seasonSlotId) === await slotDefinitionOf(open.seasonSlotId)) {
      throw new Error('fixture: the Masters and the Open need slot definitions of their own');
    }
    await prisma.sportLeagueCupDefinitionSlot.create({ data: { sportLeagueId, cupDefinitionId: listing.id, sportLeagueCompetitionSlotId: await slotDefinitionOf(masters.seasonSlotId) } });

    const coveringMasters = await repo.findOpenCupsCoveringSlot(masters.seasonSlotId);
    const coveringOpen = await repo.findOpenCupsCoveringSlot(open.seasonSlotId);

    // The fixture tour's Season is shared with other tests' leagues: read only this test's cups.
    const known = new Set([seasonCup.id, otherLeagueCup.id, lastSeasonCup.id, listedCup.id, crowned.id]);
    const ours = (cups: Array<{ id: string }>) => cups.map((cup) => cup.id).filter((id) => known.has(id)).sort();
    expect(ours(coveringMasters)).toEqual([seasonCup.id, otherLeagueCup.id, listedCup.id].sort());
    expect(ours(coveringOpen)).toEqual([seasonCup.id, otherLeagueCup.id].sort());
    await expect(repo.findOpenCupsCoveringSlot(randomUUID())).resolves.toEqual([]);
  });
});

describe('PrismaChampionshipRepository.findCupContestIds', () => {
  /** A league's contests on the fixture tour, which has Season cups for 2025 and 2026, and one on a tour with no cup. */
  async function cupContests() {
    const prisma = getPrisma();
    const { league, contest, cupKey } = await seedLeague();
    const counting = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { contestType: ContestType.TIERED, countsInCups: true }, orderBy: { id: 'asc' }, select: { id: true } });
    const counted = async (name: string, options: Parameters<typeof contest>[1] = {}) => {
      const made = await contest(name, options);
      await writeFixtureConfiguration(prisma, {
        contestId: made.contest.id,
        templateId: counting.id,
        rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 },
        maxEntriesPerSquad: null,
        scoring: { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 1 }], didNotFinishPoints: 0 } },
      });
      return made;
    };
    const masters = await counted('Masters');
    const lastSeason = await counted('Last season', { championshipYear: 2025 });
    const uncounted = await contest('Uncounted');
    const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: 'GOLF' } });
    const cuplessTour = await prisma.sportLeague.create({
      data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Cupless tour ${randomUUID().slice(0, 8)}` },
    });
    const noCup = await counted('No cup', { sportLeagueId: cuplessTour.id });
    const cups = asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())));
    await asWriteRoute(async () => cups.ensure(await cupKey(masters.sportLeagueId, 2026)));
    await cups.ensure(await cupKey(masters.sportLeagueId, 2025));
    return { league, masters: masters.contest.id, lastSeason: lastSeason.contest.id, uncounted: uncounted.contest.id, noCup: noCup.contest.id };
  }

  it('reads the contests of the years named that a cup on their Season counts, leaving out another year\'s, a contest its setup keeps out, one on a Season with no cup and another league\'s, and none for no year', async () => {
    const { league, masters, lastSeason } = await cupContests();
    const other = await cupContests();
    const repo = asWriteRouteCalls(new PrismaChampionshipRepository(getAppPrisma()));

    await expect(repo.findCupContestIds(league.id, [2026])).resolves.toEqual(new Set([masters]));
    await expect(repo.findCupContestIds(league.id, [2025, 2026])).resolves.toEqual(new Set([masters, lastSeason]));
    await expect(repo.findCupContestIds(other.league.id, [2025])).resolves.toEqual(new Set([other.lastSeason]));
    await expect(repo.findCupContestIds(league.id, [])).resolves.toEqual(new Set());
  });
});
