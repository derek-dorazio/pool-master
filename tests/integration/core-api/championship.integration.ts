/**
 * The league championship against Postgres (#863): the queries the championship reads.
 */
import { randomUUID } from 'node:crypto';
import { ContestType, Sport } from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { PrismaChampionshipRepository, PrismaLeagueYearReviewRepository } from '../../../packages/core-api/src/adapters';
import {
  cleanupTestData,
  createTestUser,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { fixtureSeasonId, freshEventEdition, keyedSlotDefinitionId, putEventInSlot } from '../../support/event-edition';
import { contestOnEvents, contestTemplateId } from '../../support/contest-rows';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { sportPlay } from '../../support/sport-play';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

async function seedLeague() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const commissioner = await createTestUser({ firstName: 'Champ', lastName: `Keeper${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Keeper Cup', leagueCode: `CHP${suffix.toUpperCase()}`, name: `Championship League ${suffix}` } });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: commissioner.user.id, role: 'COMMISSIONER' } });
  const squad = (name: string) => prisma.squad.create({ data: { leagueId: league.id, name: `${name} ${suffix}`, createdBy: commissioner.user.id } });
  const squads = { eagles: await squad('Eagles'), birdies: await squad('Birdies') };
  /** A contest of `events` fresh editions of the fixture tour, each in a slot of `slotDefinitionId` when given. */
  const contest = async (name: string, options: { status?: 'OPEN' | 'ACTIVE' | 'COMPLETED' | 'DRAFT'; events?: number; endsAt?: Date; settledAt?: Date; slotDefinitionId?: string; championshipYear?: number } = {}) => {
    const editions = [];
    for (let index = 0; index < (options.events ?? 1); index++) {
      const edition = await freshEventEdition(prisma, { championshipYear: options.championshipYear ?? 2026 });
      editions.push(await prisma.sportEvent.create({
        data: {
          ...edition,
          name: `${name} ${index} ${suffix}`,
          startDate: new Date(`${String(options.championshipYear ?? 2026)}-04-09T12:00:00.000Z`),
        },
      }));
    }
    for (const edition of editions) {
      // poolmaster-allow-query-in-loop: a fixture's few events, each put in its slot
      if (options.slotDefinitionId !== undefined) await putEventInSlot(prisma, edition.id, options.slotDefinitionId);
    }
    const sportEventIds = editions.map((event) => event.id);
    const created = await prisma.contest.create({
      data: {
        leagueId: league.id,
        ...(await contestOnEvents(prisma, sportEventIds)),
        name,
        status: options.status ?? 'COMPLETED',
        endsAt: options.endsAt ?? null,
        settledAt: options.settledAt ?? null,
        contestType: 'TIERED',
      },
    });
    return { ...created, sportEventIds };
  };
  return { league, squads, contest };
}

describe('PrismaChampionshipRepository (#863)', () => {
  it('writes a contest\'s squad finishes once, keeping the first when settlement writes them again, and reads them back by league and year with the contest\'s settled time, or only those whose contest settled since a moment', async () => {
    const repo = new PrismaChampionshipRepository(getAppPrisma());
    const { league, squads, contest } = await seedLeague();
    const settledAt = new Date('2026-04-12T23:00:00.000Z');
    const masters = await contest('Masters', { settledAt });
    const finish = (squadId: string, place: number) => ({
      leagueId: league.id,
      championshipYear: 2026,
      squadId,
      contestId: masters.id,
      place,
      tiedCount: 1,
      rankedEntryCount: 2,
      points: place === 1 ? 1000 : 800,
    });

    await expect(repo.insertContestFinishes([finish(squads.eagles.id, 1), finish(squads.birdies.id, 2)])).resolves.toBe(2);
    await expect(repo.insertContestFinishes([finish(squads.eagles.id, 2)])).resolves.toBe(0);
    await expect(repo.insertContestFinishes([])).resolves.toBe(0);

    const rows = await repo.findByLeagueYear(league.id, 2026);
    expect(rows.map((row) => [row.squadId, row.place, row.points, row.settledAt]).sort((left, right) => Number(left[1]) - Number(right[1]))).toEqual([
      [squads.eagles.id, 1, 1000, settledAt],
      [squads.birdies.id, 2, 800, settledAt],
    ]);
    await expect(repo.findByLeagueYear(league.id, 2025)).resolves.toEqual([]);
    // Its contest settled at 23:00: kept from that moment, left out after it (#1782).
    await expect(repo.findByLeagueYear(league.id, 2026, new Date('2026-04-12T23:00:00.000Z'))).resolves.toHaveLength(2);
    await expect(repo.findByLeagueYear(league.id, 2026, new Date('2026-04-12T23:00:00.001Z'))).resolves.toEqual([]);
    await expect(repo.findByLeague(league.id)).resolves.toHaveLength(2);
  });

  it('replaces a re-settled contest\'s squad finishes with its new places, leaving another contest\'s alone, and clears them when nobody places now', async () => {
    const repo = new PrismaChampionshipRepository(getAppPrisma());
    const { league, squads, contest } = await seedLeague();
    const masters = await contest('Masters', { settledAt: new Date('2026-04-12T23:00:00.000Z') });
    const open = await contest('Open', { settledAt: new Date('2026-07-20T23:00:00.000Z') });
    const finish = (contestId: string, squadId: string, place: number) => ({
      leagueId: league.id, championshipYear: 2026, squadId, contestId, place, tiedCount: 1, rankedEntryCount: 2, points: place === 1 ? 1000 : 800,
    });
    await repo.insertContestFinishes([finish(masters.id, squads.eagles.id, 1), finish(masters.id, squads.birdies.id, 2), finish(open.id, squads.eagles.id, 1)]);

    await expect(repo.replaceContestFinishes(masters.id, [finish(masters.id, squads.birdies.id, 1), finish(masters.id, squads.eagles.id, 2)])).resolves.toBe(2);
    const places = async () => (await repo.findByLeague(league.id)).map((row) => [row.contestId, row.squadId, row.place]);
    // In the order their contests settled: the Masters first.
    await expect(places()).resolves.toEqual(expect.arrayContaining([
      [masters.id, squads.birdies.id, 1],
      [masters.id, squads.eagles.id, 2],
      [open.id, squads.eagles.id, 1],
    ]));
    expect((await places())[2]).toEqual([open.id, squads.eagles.id, 1]);

    await expect(repo.replaceContestFinishes(masters.id, [])).resolves.toBe(0);
    await expect(places()).resolves.toEqual([[open.id, squads.eagles.id, 1]]);
  });

  it('refuses a finish whose league or championship year disagrees with its contest\'s or that names another league\'s squad, and refuses to read a finish whose contest has no settled time', async () => {
    const repo = new PrismaChampionshipRepository(getAppPrisma());
    const { league, squads, contest } = await seedLeague();
    const other = await seedLeague();
    const unsettled = await contest('Unsettled');
    const row = { leagueId: league.id, championshipYear: 2026, squadId: squads.eagles.id, contestId: unsettled.id, place: 1, tiedCount: 1, rankedEntryCount: 2, points: 1000 };

    await expect(repo.insertContestFinishes([{ ...row, championshipYear: 2025 }])).rejects.toThrow(/contest_squad_finishes_contest_fkey/);
    await expect(repo.insertContestFinishes([{ ...row, squadId: other.squads.eagles.id }])).rejects.toThrow(/contest_squad_finishes_squad_fkey/);
    await repo.insertContestFinishes([row]);
    await expect(repo.findByLeague(league.id)).rejects.toThrow(`Contest ${unsettled.id} has squad finishes but no settled time.`);
  });

  it('reads the places of every finish a squad has in its league, and none of another squad\'s', async () => {
    const repo = new PrismaChampionshipRepository(getAppPrisma());
    const { league, squads, contest } = await seedLeague();
    const masters = await contest('Masters', { settledAt: new Date('2026-04-12T23:00:00.000Z') });
    const pga = await contest('PGA', { settledAt: new Date('2026-05-12T23:00:00.000Z') });
    const finish = (contestId: string, squadId: string, place: number) => ({
      leagueId: league.id, championshipYear: 2026, squadId, contestId, place, tiedCount: 1, rankedEntryCount: 2, points: 0,
    });
    await repo.insertContestFinishes([
      finish(masters.id, squads.eagles.id, 1),
      finish(masters.id, squads.birdies.id, 2),
      finish(pga.id, squads.eagles.id, 2),
    ]);

    await expect(repo.findSquadPlaces(league.id, squads.eagles.id).then((places) => places.sort((left, right) => left - right))).resolves.toEqual([1, 2]);
    await expect(repo.findSquadPlaces(league.id, randomUUID())).resolves.toEqual([]);
  });

  it('counts each named contest\'s entries, leaving out one with none, and reads the named contests a team entered once each however many entries it has', async () => {
    const prisma = getPrisma();
    const repo = new PrismaChampionshipRepository(getAppPrisma());
    const { squads, contest } = await seedLeague();
    const squares = await contest('Squares');
    const quiet = await contest('Quiet');
    const unnamed = await contest('Unnamed');
    const entry = (contestId: string, squadId: string, entryNumber: number) => prisma.contestEntry.create({ data: { contestId, squadId, name: `Entry ${String(entryNumber)}`, entryNumber } });
    await entry(squares.id, squads.eagles.id, 1);
    await entry(squares.id, squads.eagles.id, 2);
    await entry(squares.id, squads.birdies.id, 1);
    await entry(unnamed.id, squads.eagles.id, 1);

    const counts = await repo.countContestEntries([squares.id, quiet.id]);

    expect([...counts]).toEqual([[squares.id, 3]]);
    await expect(repo.findEnteredContestIds(squads.eagles.id, [squares.id, quiet.id])).resolves.toEqual([squares.id]);
    await expect(repo.findEnteredContestIds(squads.birdies.id, [quiet.id])).resolves.toEqual([]);
  });

  it('answers whether the league has a finish in a year: not for a year with none, nor another league\'s (#1166)', async () => {
    const repo = new PrismaChampionshipRepository(getAppPrisma());
    const { league, squads, contest } = await seedLeague();
    const other = await seedLeague();
    const counted = await contest('Counted', { championshipYear: 2025 });
    await repo.insertContestFinishes([
      { leagueId: league.id, championshipYear: 2025, squadId: squads.eagles.id, contestId: counted.id, place: 1, tiedCount: 1, rankedEntryCount: 2, points: 1000 },
    ]);

    await expect(Promise.all([
      repo.hasCountedFinish(league.id, 2025),
      repo.hasCountedFinish(league.id, 2024),
      repo.hasCountedFinish(league.id, 2026),
      repo.hasCountedFinish(other.league.id, 2025),
    ])).resolves.toEqual([true, false, false, false]);
  });

  it('counts the league\'s open and live contests by their championship year, every one counting, not drafts or finals', async () => {
    const repo = new PrismaChampionshipRepository(getAppPrisma());
    const { league, contest } = await seedLeague();
    await contest('Open', { status: 'OPEN' });
    await contest('Live', { status: 'ACTIVE' });
    await contest('Draft', { status: 'DRAFT' });
    await contest('Final', { status: 'COMPLETED' });
    await contest('Fun', { status: 'ACTIVE' });

    await expect(repo.countUnfinishedContestsByYear(league.id)).resolves.toEqual(new Map([[2026, 3]]));
  });

  it('reads the completed contests of a championship year however late they went final, or those named, each with its sports league and year (#837, #2021)', async () => {
    const repo = new PrismaChampionshipRepository(getAppPrisma());
    const { league, contest } = await seedLeague();
    // Settled with its Season's last event in February, so still the 2025 year's.
    const superBowl = await contest('Super Bowl', { championshipYear: 2025, endsAt: new Date('2026-02-09T04:00:00.000Z') });
    const masters = await contest('Masters', { endsAt: new Date('2026-04-13T22:00:00.000Z') });
    await contest('Live', { championshipYear: 2025, status: 'ACTIVE' });
    const sportLeague = await getPrisma().sportEvent.findUniqueOrThrow({
      where: { id: expectDefined(superBowl.sportEventIds[0]) },
      select: { sportLeague: { select: { name: true } } },
    });

    const contests = await repo.findFinalContests(league.id, { championshipYear: 2025 });

    expect(contests.map((row) => [row.name, row.completedAt?.toISOString() ?? null, row.sportLeagueName, row.contestType, row.championshipYear])).toEqual([
      ['Super Bowl', '2026-02-09T04:00:00.000Z', sportLeague.sportLeague.name, ContestType.TIERED, 2025],
    ]);
    await expect(repo.findFinalContests(league.id, { contestIds: [masters.id] })).resolves.toEqual([expect.objectContaining({ name: 'Masters', championshipYear: 2026 })]);
    await expect(repo.findFinalContests(randomUUID(), { championshipYear: 2025 })).resolves.toEqual([]);
  });

  it('reads only the year\'s contests that went final at or after a moment when asked, so League Home\'s recent finals never read the whole year (#2021)', async () => {
    const repo = new PrismaChampionshipRepository(getAppPrisma());
    const { league, contest } = await seedLeague();
    await contest('Masters', { endsAt: new Date('2026-04-13T22:00:00.000Z') });
    await contest('Week 11', { endsAt: new Date('2026-11-15T05:00:00.000Z') });
    await contest('Undated');

    const recent = await repo.findFinalContests(league.id, { championshipYear: 2026, finishedSince: new Date('2026-11-14T12:00:00.000Z') });

    expect(recent.map((row) => row.name)).toEqual(['Week 11']);
  });

  it('reads the completed contests made from a template as trophy runs: the template, the slot definitions they cover and whether each awards a trophy, the Season and the one before it in its league however many years apart, and a squares contest\'s final-box squad; not a contest with no template, nor another league\'s (#2024)', async () => {
    const prisma = getPrisma();
    const repo = new PrismaChampionshipRepository(getAppPrisma());
    const { league, squads, contest } = await seedLeague();
    const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.GOLF }, select: { id: true, sport: true } });
    const tour = await prisma.sportLeague.create({
      data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Trophy Tour ${randomUUID()}` },
    });
    const major = await keyedSlotDefinitionId(prisma, tour.id, 'MAJOR', { name: 'Major' });
    await prisma.sportLeagueCompetitionSlot.update({ where: { id: major }, data: { awardsTrophy: true } });
    // The tour held no 2020 Season, so 2021's previous Season is 2019's.
    const seasons = { 2019: await fixtureSeasonId(prisma, tour.id, 2019), 2021: await fixtureSeasonId(prisma, tour.id, 2021) };
    const run = async (championshipYear: 2019 | 2021, contestType: ContestType, withTemplate = true) => {
      const event = await prisma.sportEvent.create({
        data: { ...(await freshEventEdition(prisma, { sportLeagueId: tour.id, championshipYear })), name: `Major ${String(championshipYear)} ${randomUUID()}`, startDate: new Date(`${String(championshipYear)}-04-09T12:00:00.000Z`) },
      });
      await putEventInSlot(prisma, event.id, major);
      const row = await prisma.contest.create({
        data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Major ${String(championshipYear)}`, status: 'COMPLETED', contestType, endsAt: new Date(`${String(championshipYear)}-04-14T00:00:00.000Z`) },
      });
      if (withTemplate) {
        const templateId = await contestTemplateId(prisma, row.id);
        await prisma.contestConfiguration.create({ data: { contestId: row.id, templateId, scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId) } });
      }
      return { ...row, event };
    };
    const first = await run(2019, ContestType.TIERED);
    const second = await run(2021, ContestType.TIERED);
    const squares = await run(2021, ContestType.SQUARES);
    await run(2021, ContestType.TIERED, false);
    await contest('Live', { status: 'ACTIVE' });
    const entry = (squadId: string) => prisma.contestEntry.create({ data: { contestId: squares.id, squadId, entryNumber: 1, name: 'Box' } });
    const [eagles, birdies] = [await entry(squads.eagles.id), await entry(squads.birdies.id)];
    const box = (periodNumber: number, contestEntryId: string) => ({ contestId: squares.id, periodNumber, homeScore: 7, awayScore: 3, rowIndex: 7, columnIndex: 3, contestEntryId, settledAt: new Date('2021-04-14T00:00:00.000Z') });
    await prisma.contestSquaresWinner.createMany({ data: [box(4, eagles.id), box(1, birdies.id)] });
    const template = await prisma.contestConfiguration.findUniqueOrThrow({ where: { contestId: second.id }, select: { template: { select: { id: true, name: true, coverageMode: true } } } });

    const contests = await repo.findTrophyContests(league.id);

    expect(contests.map((row) => row.id).sort()).toEqual([first.id, second.id, squares.id].sort());
    expect(contests.find((row) => row.id === second.id)).toEqual({
      id: second.id,
      templateId: template.template.id,
      templateName: template.template.name,
      coverageMode: template.template.coverageMode,
      contestType: ContestType.TIERED,
      slotDefinitions: [{ id: major, name: 'Major', awardsTrophy: true }],
      eventName: second.event.name,
      sportLeagueId: tour.id,
      sportLeagueName: tour.name,
      season: { id: seasons[2021], name: '2021', championshipYear: 2021 },
      previousSeasonId: seasons[2019],
      completedAt: new Date('2021-04-14T00:00:00.000Z'),
      finalBoxSquadId: null,
    });
    expect(contests.find((row) => row.id === first.id)).toMatchObject({ previousSeasonId: null });
    expect(contests.find((row) => row.id === squares.id)).toMatchObject({ finalBoxSquadId: squads.eagles.id });
    await expect(repo.findTrophyContests(randomUUID())).resolves.toEqual([]);
  });

  it('awards no trophy for any week in the reference data: every WEEK slot definition has awardsTrophy false (#2024)', async () => {
    await expect(getPrisma().sportLeagueCompetitionSlot.count({ where: { slotKind: 'WEEK', awardsTrophy: true } })).resolves.toBe(0);
  });
});

describe('PrismaLeagueYearReviewRepository (#872)', () => {
  it('records a league\'s year in review once and reads it back; a second record for the same year answers null and keeps the first', async () => {
    const repo = new PrismaLeagueYearReviewRepository(getAppPrisma());
    const { league } = await seedLeague();
    const sender = await createTestUser({ firstName: 'Review', lastName: `Sender${randomUUID().slice(0, 8)}` });
    const other = await createTestUser({ firstName: 'Second', lastName: `Press${randomUUID().slice(0, 8)}` });

    expect(await repo.findByLeagueYear(league.id, 2025)).toBeNull();
    const first = await repo.create({ leagueId: league.id, championshipYear: 2025, sentByUserId: sender.user.id });
    const again = await repo.create({ leagueId: league.id, championshipYear: 2025, sentByUserId: other.user.id });

    expect(first).toMatchObject({ leagueId: league.id, championshipYear: 2025, sentByUserId: sender.user.id });
    expect(again).toBeNull();
    expect(await repo.findByLeagueYear(league.id, 2025)).toEqual(first);
    expect(await repo.findByLeagueYear(league.id, 2024)).toBeNull();
  });

  it('passes on a failure other than a second press, such as a league that does not exist, instead of answering null', async () => {
    const repo = new PrismaLeagueYearReviewRepository(getAppPrisma());
    const sender = await createTestUser({ firstName: 'Review', lastName: `Orphan${randomUUID().slice(0, 8)}` });

    await expect(repo.create({ leagueId: randomUUID(), championshipYear: 2025, sentByUserId: sender.user.id })).rejects.toThrow(/Foreign key constraint/);
  });
});
