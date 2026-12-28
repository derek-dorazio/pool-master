/**
 * Points and championship profiles against Postgres (#2035): the seeded platform rows, a league's
 * own custom points, which profiles a league can pick, and removing one nothing names.
 */
import { randomUUID } from 'node:crypto';
import { ChampionshipCounting, PointsProfileKind } from '@poolmaster/shared/domain';
import {
  PrismaLeagueChampionshipYearRepository,
  PrismaLeagueRepository,
} from '../../../packages/core-api/src/adapters';
import { asWriteRoute, cleanupTestData, eachCallAsWriteRoute, getAppPrisma, getPrisma, integrationOwners, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { rowLocksOver } from '../../support/lock-code';
import { ALL_CONTESTS_PROFILE, CLOSED_ON_DEFAULTS, CUP_CONTESTS_PROFILE, emptyYearRecord, FIELD_BEATEN_PROFILE, STANDARD_PROFILE, TOP_TEN_PROFILE, placesOf } from '../../support/points-profiles';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

async function seedLeague() {
  const suffix = randomUUID().slice(0, 8);
  return getPrisma().league.create({ data: { cupName: 'Test Cup', leagueCode: `PTS${suffix.toUpperCase()}`, name: `Points League ${suffix}` } });
}

describe('points profiles (#2035)', () => {
  it('starts a league on Standard counting all contests, and seeds the three platform profiles with their places', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.pointsProfiles, ['findOrCreateForLeague', 'deleteUnlessUsed']);
    const league = await seedLeague();

    const pickable = await repo.findForLeague(league.id);

    expect([league.platformPointsProfileId, league.platformChampionshipProfileId]).toEqual([STANDARD_PROFILE.id, ALL_CONTESTS_PROFILE.id]);
    expect(pickable).toEqual([FIELD_BEATEN_PROFILE, STANDARD_PROFILE, TOP_TEN_PROFILE]);
  });

  it('makes a league its own custom points once, reuses them for the same places, and lists them only to that league while it is on them', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.pointsProfiles, ['findOrCreateForLeague', 'deleteUnlessUsed']);
    const league = await seedLeague();
    const other = await seedLeague();

    const own = await repo.findOrCreateForLeague(league.id, placesOf([10, 6, 3]));
    const again = await repo.findOrCreateForLeague(league.id, placesOf([10, 6, 3]));
    const changed = await repo.findOrCreateForLeague(league.id, placesOf([12, 6]));
    const beforePicking = await repo.findForLeague(league.id);
    await getPrisma().league.update({ where: { id: league.id }, data: { platformPointsProfileId: own.id } });

    expect(own).toMatchObject({ code: null, kind: PointsProfileKind.TABLE, pointsAfterTable: 0, ownerLeagueId: league.id, places: placesOf([10, 6, 3]) });
    expect(again.id).toBe(own.id);
    expect(changed.id).not.toBe(own.id);
    expect(beforePicking.map((profile) => profile.id)).not.toContain(own.id);
    expect((await repo.findForLeague(league.id)).map((profile) => profile.id)).toEqual([FIELD_BEATEN_PROFILE.id, STANDARD_PROFILE.id, TOP_TEN_PROFILE.id, own.id]);
    expect((await repo.findForLeague(other.id)).map((profile) => profile.id)).not.toContain(own.id);
  });

  it('PrismaPointsProfileRepository.isPickableByLeague says yes to a platform profile and the league\'s own one it is on, and no to its own one it is not on, another league\'s and an unknown id', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.pointsProfiles, ['findOrCreateForLeague', 'deleteUnlessUsed']);
    const league = await seedLeague();
    const other = await seedLeague();
    const on = await repo.findOrCreateForLeague(league.id, placesOf([10, 6, 3]));
    const unnamed = await repo.findOrCreateForLeague(league.id, placesOf([12, 6]));
    await getPrisma().league.update({ where: { id: league.id }, data: { platformPointsProfileId: on.id } });

    const answers = await Promise.all([TOP_TEN_PROFILE.id, on.id, unnamed.id, randomUUID()].map((id) => repo.isPickableByLeague(league.id, id)));

    expect(answers).toEqual([true, true, false, false]);
    await expect(repo.isPickableByLeague(other.id, on.id)).resolves.toBe(false);
  });

  it('lists the platform points profiles by code and leaves out a league\'s own', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.pointsProfiles, ['findOrCreateForLeague', 'deleteUnlessUsed']);
    const own = await repo.findOrCreateForLeague((await seedLeague()).id, placesOf([9, 4]));

    const platform = await repo.findPlatform();

    expect(platform).toEqual([FIELD_BEATEN_PROFILE, STANDARD_PROFILE, TOP_TEN_PROFILE]);
    expect(platform.map((profile) => profile.id)).not.toContain(own.id);
  });

  it('[leaves-others] PrismaPointsProfileRepository.deleteUnlessUsed removes a league\'s own profile nothing names, keeps one a closed year names, and never removes a platform one', async () => {
    const repo = eachCallAsWriteRoute(integrationOwners().profiles.pointsProfiles, ['findOrCreateForLeague', 'deleteUnlessUsed']);
    const league = await seedLeague();
    const unused = await repo.findOrCreateForLeague(league.id, placesOf([5]));
    const frozen = await repo.findOrCreateForLeague(league.id, placesOf([9, 4]));
    await getPrisma().league.update({ where: { id: league.id }, data: { platformPointsProfileId: frozen.id } });
    await new PrismaLeagueChampionshipYearRepository(getAppPrisma()).close({ leagueId: league.id, championshipYear: 2025 }, new Date('2026-01-01T00:00:00.000Z'), emptyYearRecord({ ...CLOSED_ON_DEFAULTS, platformPointsProfileId: frozen.id }), []);
    await getPrisma().league.update({ where: { id: league.id }, data: { platformPointsProfileId: STANDARD_PROFILE.id } });

    await expect(repo.deleteUnlessUsed(unused.id)).resolves.toBe('DELETED');
    await expect(repo.deleteUnlessUsed(frozen.id)).resolves.toBe('IN_USE');
    await expect(repo.deleteUnlessUsed(STANDARD_PROFILE.id)).resolves.toBe('NOT_FOUND');
    await expect(repo.findByIds([unused.id, frozen.id, STANDARD_PROFILE.id])).resolves.toHaveLength(2);
  });

  it('freezes a closed year on the profiles the league is on when it closes', async () => {
    const years = new PrismaLeagueChampionshipYearRepository(getAppPrisma());
    const league = await seedLeague();
    await getPrisma().league.update({ where: { id: league.id }, data: { platformPointsProfileId: TOP_TEN_PROFILE.id, platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id } });

    await years.close({ leagueId: league.id, championshipYear: 2025 }, new Date('2026-01-01T00:00:00.000Z'), emptyYearRecord({ platformPointsProfileId: TOP_TEN_PROFILE.id, platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id }), []);
    await getPrisma().league.update({ where: { id: league.id }, data: { platformPointsProfileId: STANDARD_PROFILE.id } });

    expect(await getPrisma().leagueChampionshipYear.findUniqueOrThrow({
      where: { leagueId_championshipYear: { leagueId: league.id, championshipYear: 2025 } },
      select: { platformPointsProfileId: true, platformChampionshipProfileId: true },
    })).toEqual({
      platformPointsProfileId: TOP_TEN_PROFILE.id,
      platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id,
    });
  });

  it('makes a league\'s own custom points with the league row naming it', async () => {
    const league = await seedLeague();
    const leagues = new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const pointsProfiles = eachCallAsWriteRoute(integrationOwners().profiles.pointsProfiles, ['findOrCreateForLeague', 'deleteUnlessUsed']);

    const saved = await asWriteRoute(async () => leagues.replaceCupSettings(league.id, {
      cupName: league.cupName,
      platformPointsProfileId: (await pointsProfiles.findOrCreateForLeague(league.id, placesOf([8, 4]))).id,
      platformChampionshipProfileId: league.platformChampionshipProfileId,
      hallOfLameVisible: league.hallOfLameVisible,
    }));

    const own = await getPrisma().platformPointsProfile.findMany({ where: { ownerLeagueId: league.id }, select: { id: true } });
    expect(own).toEqual([{ id: saved.platformPointsProfileId }]);
  });

  it('refuses a profile with both a code and an owner, and points below 0', async () => {
    const league = await seedLeague();

    await expect(getPrisma().platformPointsProfile.create({ data: { code: `OWNED_${randomUUID().slice(0, 4)}`, kind: 'TABLE', ownerLeagueId: league.id } })).rejects.toThrow();
    await expect(getPrisma().platformPointsProfile.create({ data: { kind: 'TABLE', ownerLeagueId: league.id, places: { create: [{ place: 1, points: -1 }] } } })).rejects.toThrow();
  });
});

describe('championship profiles (#2035)', () => {
  it('seeds All contests and Cup contests', async () => {
    const repo = integrationOwners().profiles.championshipProfiles;

    await expect(repo.findAll()).resolves.toEqual([ALL_CONTESTS_PROFILE, CUP_CONTESTS_PROFILE]);
    expect(CUP_CONTESTS_PROFILE.counting).toBe(ChampionshipCounting.CUP_CONTESTS);
  });

  it('reads profiles by id, each once, and asks nothing for no ids', async () => {
    const championship = integrationOwners().profiles.championshipProfiles;
    const points = eachCallAsWriteRoute(integrationOwners().profiles.pointsProfiles, ['findOrCreateForLeague', 'deleteUnlessUsed']);

    await expect(championship.findByIds([CUP_CONTESTS_PROFILE.id, CUP_CONTESTS_PROFILE.id])).resolves.toEqual([CUP_CONTESTS_PROFILE]);
    await expect(championship.findByIds([])).resolves.toEqual([]);
    await expect(points.findByIds([])).resolves.toEqual([]);
  });
});
