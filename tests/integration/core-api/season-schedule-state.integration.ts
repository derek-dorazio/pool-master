import { AdminEntryReach } from '@poolmaster/shared/domain';
/**
 * A Season's stated schedule against Postgres (#2644): the root admin routes that read and state it,
 * the override that holds a root admin's statement, its removal, and the repository reads behind them.
 */
import { randomUUID } from 'node:crypto';
import {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideStatus,
  AdminOverrideSubject,
  BackgroundJobType,
  ProviderCode,
  SeasonScheduleState,
  SeasonSlotStatus,
  Sport,
} from '@poolmaster/shared/domain';
import { zErrorEnvelope, zSeasonScheduleStateResponse, zSetSeasonScheduleStateResponse, zStandingAdminOverridesResponse } from '@poolmaster/contract/sdk/schemas';
import { PrismaCupRepository } from '../../../packages/core-api/src/adapters';
import { CrownDueCupsOf } from '../../../packages/core-api/src/modules/cups/cup-crowning-job-requests';
import { systemJobRequests } from '../../support/failed-jobs';
import { STANDARD_PROFILE } from '../../support/points-profiles';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { testSlotIdIn } from '../../support/test-slots';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { rowLocksOver } from '../../support/lock-code';
import {
  asWriteRoute,
  cleanupTestData,
  createTestUser,
  ensureSeasonCupDefinition,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationAdapters,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const YEAR = 2026;
const NOTE = 'The tour published its last event.';

/**
 * A sport league of its own whose Season has two real slots, one finished and one still to play,
 * a test slot still to play, and an office league's open Season cup (every slot) on it.
 */
async function seasonWithCup() {
  const prisma = getPrisma();
  const sportLeague = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Schedule ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
  const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: sportLeague.id }, select: { currentSeasonId: true } });
  if (currentSeasonId === null) throw new Error('fixture: the sport league has no current Season');
  const finished = await testSlotIdIn(prisma, sportLeague.id, currentSeasonId, new Date(Date.UTC(YEAR, 3, 9)), new Date(Date.UTC(YEAR, 3, 12)), false);
  await testSlotIdIn(prisma, sportLeague.id, currentSeasonId, new Date(Date.UTC(YEAR, 6, 16)), new Date(Date.UTC(YEAR, 6, 19)), false);
  // A test slot never counts as the Season's still to play.
  await testSlotIdIn(prisma, sportLeague.id, currentSeasonId, new Date(Date.UTC(YEAR, 7, 1)));
  const admin = await createTestUser({ isRootAdmin: true });
  await setSlotStatusByHand(prisma, [finished], SeasonSlotStatus.COMPLETED, admin.user.id);
  const cupDefinitionId = await ensureSeasonCupDefinition(sportLeague.id, prisma);
  const suffix = randomUUID().slice(0, 6).toUpperCase();
  const league = await prisma.league.create({ data: { cupName: 'Schedule Cup', leagueCode: `SC${suffix}`, name: `Schedule League ${suffix}` } });
  const cup = await new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).ensure({ leagueId: league.id, championshipYear: YEAR, sportLeagueId: sportLeague.id, cupDefinitionId });
  const url = `/api/v1/sport-leagues/${sportLeague.id}/seasons/${currentSeasonId}/schedule-state`;
  return { sportLeagueId: sportLeague.id, sportLeagueSeasonId: currentSeasonId, cupDefinitionId, cupId: cup.id, leagueId: league.id, admin, url };
}

function stateComplete(url: string, headers: Record<string, string>) {
  return getApp().inject({ method: 'PUT', url, headers, payload: { scheduleState: SeasonScheduleState.COMPLETE, note: NOTE } });
}

describe('GET and PUT /api/v1/sport-leagues/:id/seasons/:id/schedule-state (#2644)', () => {
  it('reads an unstated Season with the consequence of stating it complete, and the statement answers that same consequence, then reads back complete with its override and nothing more to offer', async () => {
    const { url, admin } = await seasonWithCup();

    const before = await getApp().inject({ method: 'GET', url, headers: withoutJsonBodyHeaders(admin.headers) });
    const stated = await stateComplete(url, admin.headers);
    const after = await getApp().inject({ method: 'GET', url, headers: withoutJsonBodyHeaders(admin.headers) });

    expect([before.statusCode, stated.statusCode, after.statusCode]).toEqual([200, 200, 200]);
    const read = zSeasonScheduleStateResponse.parse(before.json());
    const entry = zSetSeasonScheduleStateResponse.parse(stated.json());
    expect(read).toEqual({ scheduleState: null, adminOverrideId: null, completeConsequence: { openCupCount: 1, unfinishedSlotCount: 1 } });
    expect(entry.entry).toEqual({ reach: AdminEntryReach.SEASON_SCHEDULE, ...read.completeConsequence });
    expect(zSeasonScheduleStateResponse.parse(after.json())).toEqual({ scheduleState: SeasonScheduleState.COMPLETE, adminOverrideId: entry.adminOverrideId, completeConsequence: null });
  });

  it('refuses a second statement with 409 ADMIN_OVERRIDE_SAME_AS_FEED, and a Season the feed states incomplete with 409 SEASON_SCHEDULE_STATE_FED, opening no override', async () => {
    const { url, admin, sportLeagueSeasonId } = await seasonWithCup();
    await stateComplete(url, admin.headers);
    const again = await stateComplete(url, admin.headers);
    const fed = await seasonWithCup();
    await getPrisma().sportLeagueSeason.update({ where: { id: fed.sportLeagueSeasonId }, data: { scheduleState: SeasonScheduleState.INCOMPLETE } });
    const refused = await stateComplete(fed.url, fed.admin.headers);

    expect([again.statusCode, zErrorEnvelope.parse(again.json()).error.code]).toEqual([409, 'ADMIN_OVERRIDE_SAME_AS_FEED']);
    expect([refused.statusCode, zErrorEnvelope.parse(refused.json()).error.code]).toEqual([409, 'SEASON_SCHEDULE_STATE_FED']);
    await expect(getPrisma().adminOverride.count({ where: { sportLeagueSeasonId } })).resolves.toBe(1);
    await expect(getPrisma().adminOverride.count({ where: { sportLeagueSeasonId: fed.sportLeagueSeasonId } })).resolves.toBe(0);
  });

  it('refuses a Season not of the league with 404 SPORT_LEAGUE_SEASON_NOT_FOUND, and anyone but a root admin with 403', async () => {
    const { sportLeagueId, url } = await seasonWithCup();
    const admin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser();

    const elsewhere = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${sportLeagueId}/seasons/${randomUUID()}/schedule-state`, headers: withoutJsonBodyHeaders(admin.headers) });
    const notAdmin = await stateComplete(url, member.headers);

    expect([elsewhere.statusCode, zErrorEnvelope.parse(elsewhere.json()).error.code]).toEqual([404, 'SPORT_LEAGUE_SEASON_NOT_FOUND']);
    expect(notAdmin.statusCode).toBe(403);
  });

  it('lists the statement among the standing overrides, named by its Season, and its removal clears the Season back to unstated and closes it as released', async () => {
    const { url, admin, sportLeagueSeasonId } = await seasonWithCup();
    const entry = zSetSeasonScheduleStateResponse.parse((await stateComplete(url, admin.headers)).json());

    const standing = zStandingAdminOverridesResponse.parse((await getApp().inject({ method: 'GET', url: '/api/v1/admin-overrides/standing', headers: withoutJsonBodyHeaders(admin.headers) })).json());
    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${entry.adminOverrideId}/removal`, headers: withoutJsonBodyHeaders(admin.headers) });

    const season = await getPrisma().sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { name: true, scheduleState: true } });
    expect(standing.standingOverrides.map(({ id, kind, where, value }) => [id, kind, where, value])).toEqual([
      [entry.adminOverrideId, AdminOverrideKind.FILL, { subject: AdminOverrideSubject.SEASON, sportLeagueSeason: { id: sportLeagueSeasonId, name: season.name } }, { fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, scheduleState: SeasonScheduleState.COMPLETE }],
    ]);
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toMatchObject({ adminOverrideId: entry.adminOverrideId, where: { subject: AdminOverrideSubject.SEASON, sportLeagueSeasonId } });
    expect(season.scheduleState).toBeNull();
    await expect(getPrisma().adminOverride.findUniqueOrThrow({ where: { id: entry.adminOverrideId }, select: { status: true } })).resolves.toEqual({ status: AdminOverrideStatus.CLOSED });
  });
});

describe('the Season\'s override rows (#2644)', () => {
  it('lets only one override of a Season\'s schedule stand at a time', async () => {
    const { sportLeagueSeasonId, admin } = await seasonWithCup();
    const row = { fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, kind: AdminOverrideKind.FILL, sportLeagueSeasonId, enteredByUserId: admin.user.id, enteredAt: new Date(), note: NOTE };
    await getPrisma().adminOverride.create({ data: row });

    await expect(getPrisma().adminOverride.create({ data: row })).rejects.toThrow(/admin_overrides_standing_season_key|Unique constraint/);
  });

  it('deletes a sport league whose Season holds an override, the override going first, as the Season\'s key restricts its delete', async () => {
    const prisma = getPrisma();
    const sportLeague = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Deleted ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
    const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: sportLeague.id }, select: { currentSeasonId: true } });
    const admin = await createTestUser({ isRootAdmin: true });
    await getApp().inject({ method: 'PUT', url: `/api/v1/sport-leagues/${sportLeague.id}/seasons/${String(currentSeasonId)}/schedule-state`, headers: admin.headers, payload: { scheduleState: SeasonScheduleState.COMPLETE, note: NOTE } });

    const uses = await asWriteRoute(() => integrationAdapters().sportLeagues.deleteUnlessUsed(sportLeague.id));

    expect(uses).toMatchObject({ sportEventCount: 0, cupCount: 0 });
    await expect(prisma.sportLeague.count({ where: { id: sportLeague.id } })).resolves.toBe(0);
    await expect(prisma.adminOverride.count({ where: { sportLeagueSeasonId: currentSeasonId } })).resolves.toBe(0);
  });
});

describe('PrismaSportLeagueSeasonRepository schedule reads (#2644)', () => {
  it('reads a Season\'s schedule facts [Cases: a Season of the league, with its real slots not yet finished; a Season not of the league; a league that is gone]', async () => {
    const { sportLeagueId, sportLeagueSeasonId } = await seasonWithCup();
    const seasons = integrationAdapters().sportLeagueSeasons;
    const { name } = await getPrisma().sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { name: true } });

    await expect(seasons.findScheduleStateFacts(sportLeagueId, sportLeagueSeasonId)).resolves.toEqual({ season: { name, scheduleState: null, unfinishedSlotCount: 1 } });
    await expect(seasons.findScheduleStateFacts(sportLeagueId, randomUUID())).resolves.toEqual({ season: null });
    await expect(seasons.findScheduleStateFacts(randomUUID(), sportLeagueSeasonId)).resolves.toBeNull();
  });

  it('reads many Seasons\' schedule states by id in one read, leaving out an unknown id', async () => {
    const stated = await seasonWithCup();
    const unstated = await seasonWithCup();
    await getPrisma().sportLeagueSeason.update({ where: { id: stated.sportLeagueSeasonId }, data: { scheduleState: SeasonScheduleState.COMPLETE } });

    const states = await integrationAdapters().sportLeagueSeasons.findScheduleStates([stated.sportLeagueSeasonId, unstated.sportLeagueSeasonId, randomUUID()]);

    expect(new Map(states)).toEqual(new Map([[stated.sportLeagueSeasonId, SeasonScheduleState.COMPLETE], [unstated.sportLeagueSeasonId, null]]));
    await expect(integrationAdapters().sportLeagueSeasons.findScheduleStates([])).resolves.toEqual(new Map());
  });
});

describe('PrismaSportLeagueSeasonRepository.writeScheduleState (#2644)', () => {
  it('[leaves-others] writes the Season\'s state, closes the standing override the feed\'s value replaces and queues the jobs, in one write, leaving another Season unstated', async () => {
    const { sportLeagueId, sportLeagueSeasonId, admin } = await seasonWithCup();
    const other = await seasonWithCup();
    const override = await getPrisma().adminOverride.create({
      data: { fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, kind: AdminOverrideKind.FILL, sportLeagueSeasonId, enteredByUserId: admin.user.id, enteredAt: new Date(), note: NOTE },
      select: { id: true },
    });
    const at = new Date();
    const crown = systemJobRequests(getAppPrisma()).request(
      BackgroundJobType.CROWN_DUE_CUPS,
      { of: CrownDueCupsOf.SEASON, sportLeagueId, sportLeagueSeasonId },
      { dedupeKey: `${BackgroundJobType.CROWN_DUE_CUPS}:${CrownDueCupsOf.SEASON}:${sportLeagueSeasonId}` },
    );

    await integrationAdapters().sportLeagueSeasons.writeScheduleState({
      sportLeagueSeasonId,
      scheduleState: SeasonScheduleState.COMPLETE,
      enterableFacts: {
        source: { kind: 'FEED', providerCode: ProviderCode.POOLMASTER },
        at,
        overrideEffects: [{ overrideId: override.id, effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_AGREED, closedValue: null }],
      },
    }, [crown]);

    const seasons = await getPrisma().sportLeagueSeason.findMany({ where: { id: { in: [sportLeagueSeasonId, other.sportLeagueSeasonId] } }, select: { id: true, scheduleState: true } });
    expect(new Map(seasons.map((season) => [season.id, season.scheduleState]))).toEqual(new Map([[sportLeagueSeasonId, SeasonScheduleState.COMPLETE], [other.sportLeagueSeasonId, null]]));
    await expect(getPrisma().adminOverride.findUniqueOrThrow({ where: { id: override.id }, select: { status: true, closeReason: true } })).resolves.toEqual({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_AGREED });
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.CROWN_DUE_CUPS, dedupeKey: crown.dedupeKey } })).resolves.toBe(1);
  });
});

describe('PrismaAdminOverrideRepository.standingOverridesOfLeague of a Season (#2644)', () => {
  it('reads the league\'s standing Season override named by its Season, leaving out another league\'s', async () => {
    const { sportLeagueId, sportLeagueSeasonId, admin } = await seasonWithCup();
    const other = await seasonWithCup();
    const row = (seasonId: string) => ({ fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, kind: AdminOverrideKind.FILL, sportLeagueSeasonId: seasonId, enteredByUserId: admin.user.id, enteredAt: new Date(), note: NOTE });
    const mine = await getPrisma().adminOverride.create({ data: row(sportLeagueSeasonId), select: { id: true } });
    await getPrisma().adminOverride.create({ data: row(other.sportLeagueSeasonId) });
    const { name } = await getPrisma().sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { name: true } });

    const standing = await integrationAdapters().adminOverrides.standingOverridesOfLeague(sportLeagueId, [AdminOverrideFact.SEASON_SCHEDULE_STATE]);

    expect(standing.map(({ id, named }) => ({ id, named }))).toEqual([{
      id: mine.id,
      named: { subject: AdminOverrideSubject.SEASON, sportLeagueId, sportLeagueSeasonId, sportLeagueSeasonName: name },
    }]);
  });
});

describe('PrismaCupRepository open all-slots cups of a Season (#2644)', () => {
  it('[leaves-others] finds and counts the Season\'s open all-slots cups of every league, leaving out a crowned one, a listed-slots one and another Season\'s', async () => {
    const prisma = getPrisma();
    const cups = new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const mine = await seasonWithCup();
    const other = await seasonWithCup();
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const secondLeague = await prisma.league.create({ data: { cupName: 'Other Cup', leagueCode: `SO${suffix}`, name: `Other League ${suffix}` } });
    const theirs = await cups.ensure({ leagueId: secondLeague.id, championshipYear: YEAR, sportLeagueId: mine.sportLeagueId, cupDefinitionId: mine.cupDefinitionId });
    const crownedLeague = await prisma.league.create({ data: { cupName: 'Crowned Cup', leagueCode: `SK${suffix}`, name: `Crowned League ${suffix}` } });
    const crowned = await cups.ensure({ leagueId: crownedLeague.id, championshipYear: YEAR, sportLeagueId: mine.sportLeagueId, cupDefinitionId: mine.cupDefinitionId });
    await cups.crown(crowned.id, { crownedAt: new Date(), pointsProfileId: STANDARD_PROFILE.id, standings: [] });
    const listed = await prisma.sportLeagueCupDefinition.create({ data: { sportLeagueId: mine.sportLeagueId, key: 'LISTED', coverage: 'LISTED_SLOTS', nameKind: 'MAJORS', description: 'The listed events only.' } });
    await cups.ensure({ leagueId: mine.leagueId, championshipYear: YEAR, sportLeagueId: mine.sportLeagueId, cupDefinitionId: listed.id });

    const found = await cups.findOpenAllSlotsCupsOfSeason(mine.sportLeagueSeasonId);

    expect(found.map((cup) => cup.id).sort()).toEqual([mine.cupId, theirs.id].sort());
    await expect(cups.countOpenAllSlotsCupsOfSeason(mine.sportLeagueSeasonId)).resolves.toBe(2);
    expect((await cups.findOpenAllSlotsCupsOfSeason(other.sportLeagueSeasonId)).map((cup) => cup.id)).toEqual([other.cupId]);
    await expect(cups.findOpenAllSlotsCupsOfSeason(randomUUID())).resolves.toEqual([]);
  });
});
