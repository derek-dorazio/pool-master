import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { BackgroundJobType, ProviderCode, Sport } from '@poolmaster/shared/domain';
import type { CreatedSportLeagueSeasonResponse, NextSportLeagueSeasonProposalResponse } from '@poolmaster/shared/dto';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  holdingBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
  withoutJsonBodyHeaders,
} from '../helpers';
import { keyedSlotDefinitionId } from '../../support/event-edition';
import { holdTransaction, waitUntilBlockedBy } from '../contest-lock';
import { syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { expectSameStatementCount } from '../query-scaling';
import { putBackCurrentSeasons } from '../../support/current-season';

// A root admin adds a league's next Season (#1995): the entered facts are written as given, every
// definition is copied in one write, a slot the selected provider places by name is left to the
// sync, and the events sync for the new Season is queued in the same write.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const NCAA_MEN_BASKETBALL = 'NCAA Men\'s Basketball';
const PGA_TOUR = 'PGA TOUR';

function seasonsUrl(sportLeagueId: string, suffix = ''): string {
  return `/api/v1/sport-leagues/${sportLeagueId}/seasons${suffix}`;
}

function postSeason(sportLeagueId: string, admin: TestUserResult, body: Record<string, unknown>) {
  return getApp().inject({ method: 'POST', url: seasonsUrl(sportLeagueId), headers: admin.headers, payload: body });
}

/**
 * A migration's league with its feed selected for the test: its own provider mapping, which the
 * migrated Seasons are mapped to. `restore` removes the Season the test added and turns the feed
 * back off, so the next test finds the league as the migrations left it.
 */
async function seededLeague(prisma: PrismaClient, name: string) {
  const league = await prisma.sportLeague.findFirstOrThrow({
    where: { name },
    select: { id: true, currentSeasonId: true, sportLeagueProviderMappings: { select: { id: true } } },
  });
  const [mapping] = league.sportLeagueProviderMappings;
  await prisma.sportLeague.update({ where: { id: league.id }, data: { selectedProviderMappingId: mapping.id } });
  return {
    id: league.id,
    async restore(addedSeasonId: string | undefined) {
      if (addedSeasonId !== undefined) await removeSeason(prisma, addedSeasonId);
      await prisma.sportLeague.update({ where: { id: league.id }, data: { selectedProviderMappingId: null } });
      await putBackCurrentSeasons(prisma, new Map([[league.id, league.currentSeasonId]]));
    },
  };
}

/** Removes a Season and every row the create wrote for it, children first. */
async function removeSeason(prisma: PrismaClient, sportLeagueSeasonId: string): Promise<void> {
  await prisma.sportLeagueSeasonCompetitionPlayInLink.deleteMany({ where: { seasonSlot: { sportLeagueSeasonId } } });
  await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.deleteMany({ where: { sportLeagueSeasonId } });
  await prisma.sportLeagueSeasonCompetitionSlot.deleteMany({ where: { sportLeagueSeasonId } });
  await prisma.sportLeagueSeasonCompetition.deleteMany({ where: { sportLeagueSeasonId } });
  await prisma.sportLeagueSeasonPhase.deleteMany({ where: { sportLeagueSeasonId } });
  await prisma.sportLeagueSeasonProviderMapping.deleteMany({ where: { sportLeagueSeasonId } });
  await prisma.sportLeagueSeason.delete({ where: { id: sportLeagueSeasonId } });
}

/** What the create copied into the Season, counted beside what the league defines. */
async function copiedCounts(prisma: PrismaClient, sportLeagueId: string, sportLeagueSeasonId: string) {
  const [phases, competitions, slots, seats, playInLinks] = await Promise.all([
    prisma.sportLeagueSeasonPhase.count({ where: { sportLeagueSeasonId } }),
    prisma.sportLeagueSeasonCompetition.count({ where: { sportLeagueSeasonId } }),
    prisma.sportLeagueSeasonCompetitionSlot.count({ where: { sportLeagueSeasonId } }),
    prisma.sportLeagueSeasonCompetitionSlotBracketSeat.count({ where: { sportLeagueSeasonId } }),
    prisma.sportLeagueSeasonCompetitionPlayInLink.count({ where: { seasonSlot: { sportLeagueSeasonId } } }),
  ]);
  const [definedPhases, definedCompetitions, definedSeats, definedPlayInLinks] = await Promise.all([
    prisma.sportLeaguePhase.count({ where: { sportLeagueId } }),
    prisma.sportLeagueCompetition.count({ where: { sportLeagueId } }),
    prisma.sportLeagueCompetitionSlotBracketSeat.count({ where: { slot: { sportLeagueId } } }),
    prisma.sportLeagueCompetitionPlayInLink.count({ where: { slot: { sportLeagueId } } }),
  ]);
  return { phases, competitions, slots, seats, playInLinks, definedPhases, definedCompetitions, definedSeats, definedPlayInLinks };
}

async function syncJobsFor(prisma: PrismaClient, sportLeagueSeasonId: string) {
  const jobs = await prisma.backgroundJob.findMany({ where: { type: BackgroundJobType.SYNC_LEAGUE_EVENTS }, select: { payload: true } });
  return jobs.filter((job) => (job.payload as { sportLeagueSeasonId?: string }).sportLeagueSeasonId === sportLeagueSeasonId);
}

describe('A root admin adds a league\'s next Season', () => {
  it('proposes the latest Season\'s year and dates moved on by the last gap, and shows the latest name and provider id for reference only', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const league = await seededLeague(prisma, NCAA_MEN_BASKETBALL);
    try {
      const latest = await prisma.sportLeagueSeason.findFirstOrThrow({ where: { sportLeagueId: league.id }, orderBy: { startsAt: 'desc' }, select: { name: true, championshipYear: true, startsAt: true, endsAt: true, providerMappings: { select: { providerSeasonId: true } } } });
      const res = await getApp().inject({ method: 'GET', url: seasonsUrl(league.id, '/next-proposal'), headers: withoutJsonBodyHeaders(admin.headers) });
      expect(res.statusCode).toBe(200);
      const next = new Date(latest.startsAt);
      next.setUTCFullYear(next.getUTCFullYear() + 1);
      const nextEnd = new Date(latest.endsAt);
      nextEnd.setUTCFullYear(nextEnd.getUTCFullYear() + 1);
      expect(res.json<NextSportLeagueSeasonProposalResponse>()).toEqual({
        previousName: latest.name,
        previousProviderSeasonId: latest.providerMappings[0]?.providerSeasonId ?? null,
        championshipYear: latest.championshipYear + 1,
        startsAt: next.toISOString(),
        endsAt: nextEnd.toISOString(),
      });
    } finally {
      await league.restore(undefined);
    }
  });

  it('copies a team league\'s phases, competitions, every slot, bracket seats and play-in links, leaves date windows empty, and queues the new Season\'s events sync', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const league = await seededLeague(prisma, NCAA_MEN_BASKETBALL);
    let addedSeasonId: string | undefined;
    try {
      const latest = await prisma.sportLeagueSeason.findFirstOrThrow({ where: { sportLeagueId: league.id }, orderBy: { startsAt: 'desc' }, select: { championshipYear: true, startsAt: true } });
      const year = latest.championshipYear + 1;
      const res = await postSeason(league.id, admin, {
        name: `${year - 1}-${String(year).slice(2)}`,
        championshipYear: year,
        startsAt: `${year - 1}-11-01T04:00:00.000Z`,
        endsAt: `${year}-05-01T03:59:59.999Z`,
        providerSeasonId: String(year - 1),
      });
      expect(res.statusCode).toBe(201);
      addedSeasonId = res.json<CreatedSportLeagueSeasonResponse>().sportLeagueSeasonId;

      const season = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: addedSeasonId }, select: { championshipYear: true, startsAt: true, providerMappings: { select: { providerSeasonId: true } } } });
      expect(season.championshipYear).toBe(year);
      expect(season.startsAt.toISOString()).toBe(`${year - 1}-11-01T04:00:00.000Z`);
      expect(season.providerMappings).toEqual([{ providerSeasonId: String(year - 1) }]);

      const counts = await copiedCounts(prisma, league.id, addedSeasonId);
      expect(counts.phases).toBe(counts.definedPhases);
      expect(counts.competitions).toBe(counts.definedCompetitions);
      expect(counts.slots).toBe(await prisma.sportLeagueCompetitionSlot.count({ where: { sportLeagueId: league.id } }));
      expect(counts.seats).toBe(counts.definedSeats);
      expect(counts.seats).toBeGreaterThan(0);
      expect(counts.playInLinks).toBe(counts.definedPlayInLinks);
      expect(counts.playInLinks).toBeGreaterThan(0);
      // A slot placed by date window waits for its window to be entered (SLOT_DATES_NEEDED).
      const windowed = await prisma.sportLeagueSeasonCompetitionSlot.findMany({
        where: { sportLeagueSeasonId: addedSeasonId, definition: { providerMappings: { some: { matchType: 'DATE_WINDOW' } } } },
        select: { windowStartsAt: true, windowEndsAt: true, windowStatus: true, isTestData: true },
      });
      expect(windowed.length).toBeGreaterThan(0);
      expect(windowed.every((slot) => slot.windowStartsAt === null && slot.windowEndsAt === null && slot.windowStatus === null && !slot.isTestData)).toBe(true);

      expect(await syncJobsFor(prisma, addedSeasonId)).toHaveLength(1);
      // A Season that starts next year is not current yet: the current Season stays.
      const after = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
      expect(after.currentSeasonId).not.toBe(addedSeasonId);
    } finally {
      await league.restore(addedSeasonId);
    }
  });

  it('gives a league whose provider places every slot by tournament name no Season slot, leaving them to the sync', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const league = await seededLeague(prisma, PGA_TOUR);
    let addedSeasonId: string | undefined;
    try {
      const latest = await prisma.sportLeagueSeason.findFirstOrThrow({ where: { sportLeagueId: league.id }, orderBy: { startsAt: 'desc' }, select: { championshipYear: true } });
      const year = latest.championshipYear + 1;
      const res = await postSeason(league.id, admin, {
        name: String(year), championshipYear: year, startsAt: `${year}-01-01T05:00:00.000Z`, endsAt: `${year + 1}-01-01T04:59:59.999Z`, providerSeasonId: String(year),
      });
      expect(res.statusCode).toBe(201);
      addedSeasonId = res.json<CreatedSportLeagueSeasonResponse>().sportLeagueSeasonId;
      const counts = await copiedCounts(prisma, league.id, addedSeasonId);
      expect(counts.phases).toBe(counts.definedPhases);
      expect(counts.competitions).toBe(counts.definedCompetitions);
      expect(counts.slots).toBe(0);
      expect(await syncJobsFor(prisma, addedSeasonId)).toHaveLength(1);
    } finally {
      await league.restore(addedSeasonId);
    }
  });

  it('gives a slot definition the provider has no slot mapping for a Season slot, and one it places by name none', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const { id: sportLeagueId } = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Next Season ${randomUUID()}`, championshipYear: 2025 });
    const mappingId = await syncLeagueTo(prisma, sportLeagueId, 'pga');
    await syncSeasonsTo(prisma, sportLeagueId, mappingId, [2026, 2027]);
    const unmapped = await keyedSlotDefinitionId(prisma, sportLeagueId, 'UNMAPPED');
    const named = await keyedSlotDefinitionId(prisma, sportLeagueId, 'NAMED');
    await prisma.sportLeagueCompetitionSlotProviderMapping.create({
      data: { sportLeagueId, sportLeagueCompetitionSlotId: named, sportLeagueProviderMappingId: mappingId, matchType: 'NAME_PATTERN', providerValue: 'Named Open' },
    });

    const res = await postSeason(sportLeagueId, admin, { name: '2028', championshipYear: 2028, startsAt: '2028-01-01T00:00:00.000Z', endsAt: '2028-12-31T23:59:59.999Z', providerSeasonId: '2028' });
    expect(res.statusCode).toBe(201);
    const { sportLeagueSeasonId } = res.json<CreatedSportLeagueSeasonResponse>();
    const slots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { sportLeagueSeasonId }, select: { sportLeagueCompetitionSlotId: true } });
    expect(slots.map((slot) => slot.sportLeagueCompetitionSlotId)).toEqual([unmapped]);
  });

  it('queues no events sync and raises no finding for a Season made on a provider whose syncs start on load, since its events come with a loaded document', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const { id: sportLeagueId } = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Next Season ${randomUUID()}`, championshipYear: 2025 });
    const code = `on-load-${randomUUID().slice(0, 8)}`;
    const onLoad = await prisma.providerLeague.create({
      data: {
        provider: { connect: { code: ProviderCode.POOLMASTER } }, code, name: `On load ${code}`, sport: { connect: { sport: Sport.GOLF } },
        webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120,
      },
      select: { id: true },
    });
    try {
      const mappingId = await syncLeagueTo(prisma, sportLeagueId, code, ProviderCode.POOLMASTER);
      await syncSeasonsTo(prisma, sportLeagueId, mappingId, [2026, 2027]);

      const res = await postSeason(sportLeagueId, admin, { name: '2028', championshipYear: 2028, startsAt: '2028-01-01T00:00:00.000Z', endsAt: '2028-12-31T23:59:59.999Z', providerSeasonId: '2028' });

      expect(res.statusCode).toBe(201);
      const { sportLeagueSeasonId } = res.json<CreatedSportLeagueSeasonResponse>();
      expect(await syncJobsFor(prisma, sportLeagueSeasonId)).toEqual([]);
      expect(await prisma.providerSyncFinding.findMany({ where: { sportLeagueId }, select: { kind: true } })).toEqual([]);
    } finally {
      await prisma.sportLeague.update({ where: { id: sportLeagueId }, data: { selectedProviderMappingId: null } });
      await prisma.sportLeagueProviderMapping.deleteMany({ where: { providerLeagueId: onLoad.id } });
      await prisma.providerLeague.delete({ where: { id: onLoad.id } });
    }
  });

  it('adds the ChampionshipYear row for a year no Season named before, so the new Season counts for it (#2666)', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const { id: sportLeagueId } = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Next Season ${randomUUID()}`, championshipYear: 2025 });
    const mappingId = await syncLeagueTo(prisma, sportLeagueId, 'pga');
    await syncSeasonsTo(prisma, sportLeagueId, mappingId, [2026, 2027]);
    // 2088 is a year no migration or other test names.
    await prisma.championshipYear.deleteMany({ where: { id: 2088, seasons: { none: {} }, leagueYears: { none: {} }, emailSubjects: { none: {} } } });

    const res = await postSeason(sportLeagueId, admin, { name: '2088', championshipYear: 2088, startsAt: '2088-01-01T00:00:00.000Z', endsAt: '2088-12-31T23:59:59.999Z', providerSeasonId: '2088' });

    expect(res.statusCode).toBe(201);
    const { sportLeagueSeasonId } = res.json<CreatedSportLeagueSeasonResponse>();
    const season = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { year: { select: { id: true } } } });
    expect(season.year).toEqual({ id: 2088 });
  });

  it('refuses a Season not after the latest, one that starts before the latest ends, one that ends before it starts, a provider id another Season has, a league with no feed, and a member', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser();
    const { id: sportLeagueId } = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Next Season ${randomUUID()}`, championshipYear: 2025 });
    const valid = { name: '2028', championshipYear: 2028, startsAt: '2028-01-01T00:00:00.000Z', endsAt: '2028-12-31T23:59:59.999Z', providerSeasonId: '2028' };

    const unsynced = await postSeason(sportLeagueId, admin, valid);
    expect(unsynced.statusCode).toBe(422);
    expect(unsynced.json()).toMatchObject({ error: { code: 'SPORT_LEAGUE_NOT_SYNCED' } });

    const mappingId = await syncLeagueTo(prisma, sportLeagueId, 'pga');
    await syncSeasonsTo(prisma, sportLeagueId, mappingId, [2026, 2027]);
    const refusals: Array<[Record<string, unknown>, number, string]> = [
      [{ ...valid, championshipYear: 2027 }, 422, 'SEASON_NOT_AFTER_LATEST'],
      [{ ...valid, startsAt: '2027-01-01T00:00:00.000Z' }, 422, 'SEASON_NOT_AFTER_LATEST'],
      [{ ...valid, startsAt: '2027-06-01T00:00:00.000Z' }, 422, 'SEASON_OVERLAPS'],
      [{ ...valid, endsAt: valid.startsAt }, 422, 'SEASON_DATES_INVALID'],
      [{ ...valid, providerSeasonId: '2027' }, 409, 'PROVIDER_SEASON_ID_TAKEN'],
    ];
    for (const [body, status, code] of refusals) {
      const res = await postSeason(sportLeagueId, admin, body);
      expect({ status: res.statusCode, code: res.json<{ error: { code: string } }>().error.code }).toEqual({ status, code });
    }
    expect((await postSeason(randomUUID(), admin, valid)).statusCode).toBe(404);
    expect((await postSeason(sportLeagueId, member, valid)).statusCode).toBe(403);
    expect(await prisma.sportLeagueSeason.count({ where: { sportLeagueId, championshipYear: 2028 } })).toBe(0);
  });

  it('refuses a Season with 409 SEASON_EXISTS when another add of the same year commits while this one is writing, adding nothing of its own', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const { id: sportLeagueId } = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Next Season ${randomUUID()}`, championshipYear: 2025 });
    const mappingId = await syncLeagueTo(prisma, sportLeagueId, 'pga');
    await syncSeasonsTo(prisma, sportLeagueId, mappingId, [2026, 2027]);
    // Another root admin's add of 2089 (a year no migration or other test names) has written its Season and not yet committed.
    const other = holdTransaction(prisma, async (tx) => {
      await tx.championshipYear.createMany({ data: [{ id: 2089 }], skipDuplicates: true });
      await tx.sportLeagueSeason.create({ data: { sportLeagueId, name: '2089', championshipYear: 2089, startsAt: new Date('2089-01-01T00:00:00.000Z'), endsAt: new Date('2089-12-31T23:59:59.999Z') } });
    });
    const otherPid = await other.ready;

    // This add read the league's Seasons without it, and waits behind it for the year.
    const add = postSeason(sportLeagueId, admin, { name: '2089', championshipYear: 2089, startsAt: '2089-01-01T00:00:00.000Z', endsAt: '2089-12-31T23:59:59.999Z', providerSeasonId: '2089' });
    try {
      await waitUntilBlockedBy(prisma, otherPid).finally(() => other.release());
      const res = await add;

      expect({ status: res.statusCode, code: res.json<{ error: { code: string } }>().error.code }).toEqual({ status: 409, code: 'SEASON_EXISTS' });
      const seasons = await prisma.sportLeagueSeason.findMany({ where: { sportLeagueId, championshipYear: 2089 }, select: { providerMappings: { select: { id: true } } } });
      // Only the other add's Season, which wrote no provider mapping; this add wrote none of its own.
      expect(seasons.map((season) => season.providerMappings)).toEqual([[]]);
    } finally {
      // 2089 is shared by every file in the shard's database, so its Seasons go whatever the outcome.
      await add.catch(() => undefined);
      const seasons = await prisma.sportLeagueSeason.findMany({ where: { sportLeagueId, championshipYear: 2089 }, select: { id: true } });
      for (const season of seasons) await removeSeason(prisma, season.id);
    }
  });

  it('writes a Season in the same statements for 2 slot definitions as for 20', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    await expectSameStatementCount({
      seed: async (count: number) => {
        // The small run's held sync job is not run during the large one.
        await prisma.backgroundJob.deleteMany();
        const { id: sportLeagueId } = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Next Season ${randomUUID()}`, championshipYear: 2025 });
        const mappingId = await syncLeagueTo(prisma, sportLeagueId, 'pga');
        await syncSeasonsTo(prisma, sportLeagueId, mappingId, [2026, 2027]);
        for (let index = 0; index < count; index += 1) await keyedSlotDefinitionId(prisma, sportLeagueId, `SLOT_${String(index)}`);
        return sportLeagueId;
      },
      call: async (sportLeagueId: string) => {
        // The queued sync waits, so only the request's own statements count.
        const res = await holdingBackgroundJobs(() => postSeason(sportLeagueId, admin, { name: '2028', championshipYear: 2028, startsAt: '2028-01-01T00:00:00.000Z', endsAt: '2028-12-31T23:59:59.999Z', providerSeasonId: '2028' }));
        expect(res.statusCode).toBe(201);
        const { sportLeagueSeasonId } = res.json<CreatedSportLeagueSeasonResponse>();
        // One count, the same in both runs, proving the larger seed's slots were written.
        return prisma.sportLeagueSeasonCompetitionSlot.count({ where: { sportLeagueSeasonId } });
      },
      rowsShown: (slots) => slots,
    });
  });
});
