import { JobStartedAs, AdminEntryReach } from '@poolmaster/shared/domain';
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
  JobTrigger,
  ProviderCode,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  SeasonScheduleState,
  SeasonSlotStatus,
  Sport,
} from '@poolmaster/shared/domain';
import { zErrorEnvelope, zSlotStatusMovesResponse, zSeasonScheduleStateResponse, zSetSeasonScheduleStateResponse, zStandingAdminOverridesResponse } from '@poolmaster/contract/sdk/schemas';
import { CrownDueCupsOf } from '../../../packages/core-api/src/modules/cups/cup-crowning-job-requests';
import { systemJobRequests } from '../../support/failed-jobs';
import { FIXTURE_TOUR_NAME } from '../../support/event-edition';
import { STANDARD_PROFILE } from '../../support/points-profiles';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { testSlotIdIn } from '../../support/test-slots';
import { createEventOnSlots } from '../../support/slotted-events';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { expectFixedQueries } from '../query-scaling';
import {
  asWriteRoute,
  cleanupTestData,
  createTestUser,
  ensureSeasonCupDefinition,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationOwners,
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
  const cup = await asWriteRoute(() => integrationOwners().cups.cups.ensure({ leagueId: league.id, sportLeagueId: sportLeague.id, sportLeagueSeasonId: currentSeasonId, cupDefinitionId }));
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
    expect(standing.rows.flatMap((row) => row.standingOverrides).map(({ id, kind, where, value }) => [id, kind, where, value])).toEqual([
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

  it('[leaves-others] PrismaAdminOverrideRepository.deleteOfSportLeague removes the overrides on the sport league\'s Seasons and Season slots, leaving another sport league\'s', async () => {
    const [mine, other] = [await seasonWithCup(), await seasonWithCup()];
    const entered = { kind: AdminOverrideKind.FILL, enteredByUserId: mine.admin.user.id, enteredAt: new Date(), note: NOTE };
    for (const { sportLeagueSeasonId } of [mine, other]) {
      const slot = await getPrisma().sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: { sportLeagueSeasonId }, select: { id: true } });
      await getPrisma().adminOverride.create({ data: { ...entered, fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, sportLeagueSeasonId } });
      await getPrisma().adminOverride.create({ data: { ...entered, fact: AdminOverrideFact.SEASON_SLOT_START, seasonSlotId: slot.id } });
    }
    const factsOf = async (sportLeagueSeasonId: string) => (await getPrisma().adminOverride.findMany({
      where: { OR: [{ sportLeagueSeasonId }, { seasonSlot: { sportLeagueSeasonId } }] }, select: { fact: true }, orderBy: { fact: 'asc' },
    })).map(({ fact }) => fact);
    const before = await factsOf(other.sportLeagueSeasonId);
    expect(before).toHaveLength(2);

    await asWriteRoute(() => integrationAdapters().adminOverrides.deleteOfSportLeague(mine.sportLeagueId));

    await expect(factsOf(mine.sportLeagueSeasonId)).resolves.toEqual([]);
    await expect(factsOf(other.sportLeagueSeasonId)).resolves.toEqual(before);
    await getPrisma().adminOverride.deleteMany({ where: { OR: [{ sportLeagueSeasonId: other.sportLeagueSeasonId }, { seasonSlot: { sportLeagueSeasonId: other.sportLeagueSeasonId } }] } });
  });

  it('deletes a sport league whose Season holds an override, the override going first, as the Season\'s key restricts its delete', async () => {
    const prisma = getPrisma();
    const sportLeague = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Deleted ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
    const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: sportLeague.id }, select: { currentSeasonId: true } });
    const admin = await createTestUser({ isRootAdmin: true });
    await getApp().inject({ method: 'PUT', url: `/api/v1/sport-leagues/${sportLeague.id}/seasons/${String(currentSeasonId)}/schedule-state`, headers: admin.headers, payload: { scheduleState: SeasonScheduleState.COMPLETE, note: NOTE } });

    const removed = await getApp().inject({ method: 'DELETE', url: `/api/v1/sport-leagues/${sportLeague.id}`, headers: withoutJsonBodyHeaders(admin.headers) });

    expect(removed.statusCode).toBe(204);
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

    await asWriteRoute(() => integrationAdapters().sportLeagueSeasons.writeScheduleState({
      sportLeagueSeasonId,
      scheduleState: SeasonScheduleState.COMPLETE,
      enterableFacts: {
        source: { kind: 'FEED', providerCode: ProviderCode.POOLMASTER },
        at,
        overrideEffects: [{ overrideId: override.id, effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_AGREED, closedValue: null }],
      },
    }, [crown]));

    const seasons = await getPrisma().sportLeagueSeason.findMany({ where: { id: { in: [sportLeagueSeasonId, other.sportLeagueSeasonId] } }, select: { id: true, scheduleState: true } });
    expect(new Map(seasons.map((season) => [season.id, season.scheduleState]))).toEqual(new Map([[sportLeagueSeasonId, SeasonScheduleState.COMPLETE], [other.sportLeagueSeasonId, null]]));
    await expect(getPrisma().adminOverride.findUniqueOrThrow({ where: { id: override.id }, select: { status: true, closeReason: true } })).resolves.toEqual({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_AGREED });
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.CROWN_DUE_CUPS, dedupeKey: crown.dedupeKey } })).resolves.toBe(1);
  });
});

describe('PrismaAdminOverrideRepository.standingOverridesOfLeague of a Season (#2644)', () => {
  it('reads the league\'s standing Season override, which its places name by its Season, leaving out another league\'s', async () => {
    const { sportLeagueId, sportLeagueSeasonId, admin } = await seasonWithCup();
    const other = await seasonWithCup();
    const row = (seasonId: string) => ({ fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, kind: AdminOverrideKind.FILL, sportLeagueSeasonId: seasonId, enteredByUserId: admin.user.id, enteredAt: new Date(), note: NOTE });
    const mine = await getPrisma().adminOverride.create({ data: row(sportLeagueSeasonId), select: { id: true } });
    await getPrisma().adminOverride.create({ data: row(other.sportLeagueSeasonId) });
    const { name } = await getPrisma().sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { name: true } });

    const { adminOverrides, adminOverridePlaces } = integrationAdapters();
    const standing = await adminOverridePlaces.named(await adminOverrides.standingOverridesOfLeague(sportLeagueId, [AdminOverrideFact.SEASON_SCHEDULE_STATE]));

    expect(standing.map(({ id, named }) => ({ id, named }))).toEqual([{
      id: mine.id,
      named: { subject: AdminOverrideSubject.SEASON, sportLeagueId, sportLeagueSeasonId, sportLeagueSeasonName: name },
    }]);
  });
});

describe('a Season\'s SEASON_SCHEDULE_NOT_COMPLETE finding resolves with its statement (#2644)', () => {
  it('[leaves-others] resolveSeasonScheduleNotCompleteIn: PrismaSportLeagueSeasonRepository.writeScheduleState of COMPLETE resolves its own Season\'s open finding in the write, leaving another Season\'s open, and INCOMPLETE resolves none', async () => {
    const mine = await seasonWithCup();
    const other = await seasonWithCup();
    const incomplete = await seasonWithCup();
    const findingOf = (season: { sportLeagueId: string; sportLeagueSeasonId: string }) => ({
      kind: ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: season.sportLeagueId, sportEventId: null,
      sportLeagueSeasonId: season.sportLeagueSeasonId, providerId: null, providerValue: null, providerValueName: null,
    });
    await integrationAdapters().providerSyncFindings.raise([findingOf(mine), findingOf(other), findingOf(incomplete)], new Date());
    const write = (sportLeagueSeasonId: string, scheduleState: SeasonScheduleState) => asWriteRoute(() => integrationAdapters().sportLeagueSeasons.writeScheduleState({
      sportLeagueSeasonId, scheduleState, enterableFacts: { source: { kind: 'FEED', providerCode: ProviderCode.POOLMASTER }, at: new Date(), overrideEffects: [] },
    }, []));

    await write(mine.sportLeagueSeasonId, SeasonScheduleState.COMPLETE);
    await write(incomplete.sportLeagueSeasonId, SeasonScheduleState.INCOMPLETE);

    const rows = await getPrisma().providerSyncFinding.findMany({ where: { kind: ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE, sportLeagueSeasonId: { in: [mine, other, incomplete].map((season) => season.sportLeagueSeasonId) } }, select: { sportLeagueSeasonId: true, status: true } });
    expect(new Map(rows.map((row) => [row.sportLeagueSeasonId, row.status]))).toEqual(new Map([
      [mine.sportLeagueSeasonId, ProviderSyncFindingStatus.RESOLVED],
      [other.sportLeagueSeasonId, ProviderSyncFindingStatus.OPEN],
      [incomplete.sportLeagueSeasonId, ProviderSyncFindingStatus.OPEN],
    ]));
  });
});

describe('a Season\'s SEASON_SCHEDULE_NOT_COMPLETE finding and a statement that rolls back (#2644)', () => {
  it('stays open, with the Season unstated, when the COMPLETE write rolls back on a job it cannot queue', async () => {
    const season = await seasonWithCup();
    await integrationAdapters().providerSyncFindings.raise([{
      kind: ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: season.sportLeagueId, sportEventId: null,
      sportLeagueSeasonId: season.sportLeagueSeasonId, providerId: null, providerValue: null, providerValueName: null,
    }], new Date());
    const crown = systemJobRequests(getAppPrisma()).request(
      BackgroundJobType.CROWN_DUE_CUPS,
      { of: CrownDueCupsOf.SEASON, sportLeagueId: season.sportLeagueId, sportLeagueSeasonId: season.sportLeagueSeasonId },
      { dedupeKey: `${BackgroundJobType.CROWN_DUE_CUPS}:${CrownDueCupsOf.SEASON}:${season.sportLeagueSeasonId}` },
    );
    // Started by a person who is not there: the job's insert breaks its key, last in the write.
    const unqueueable = { ...crown, start: { trigger: JobTrigger.ADMIN, startedByUserId: randomUUID() }, startedAs: JobStartedAs.FOLLOW_UP };

    await expect(asWriteRoute(() => integrationAdapters().sportLeagueSeasons.writeScheduleState({
      sportLeagueSeasonId: season.sportLeagueSeasonId,
      scheduleState: SeasonScheduleState.COMPLETE,
      enterableFacts: { source: { kind: 'FEED', providerCode: ProviderCode.POOLMASTER }, at: new Date(), overrideEffects: [] },
    }, [unqueueable]))).rejects.toThrow();

    await expect(getPrisma().sportLeagueSeason.findUniqueOrThrow({ where: { id: season.sportLeagueSeasonId }, select: { scheduleState: true } })).resolves.toEqual({ scheduleState: null });
    await expect(getPrisma().providerSyncFinding.findMany({ where: { kind: ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE, sportLeagueSeasonId: season.sportLeagueSeasonId }, select: { status: true } }))
      .resolves.toEqual([{ status: ProviderSyncFindingStatus.OPEN }]);
  });
});

describe('PrismaSlotStatusRepository.findSeasonSlot (#2644)', () => {
  it('reads one Season slot by its id with its league, Season, competition and status and its Season\'s schedule state, whether or not an event plays it; null for no such slot', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, sportLeagueSeasonId } = await seasonWithCup();
    const unplayed = await testSlotIdIn(prisma, sportLeagueId, sportLeagueSeasonId, new Date(Date.UTC(YEAR, 8, 1)), new Date(Date.UTC(YEAR, 8, 4)), false);
    const played = await testSlotIdIn(prisma, sportLeagueId, sportLeagueSeasonId, new Date(Date.UTC(YEAR, 9, 1)), new Date(Date.UTC(YEAR, 9, 4)), false);
    await createEventOnSlots(prisma, { name: `Played ${randomUUID().slice(0, 8)}`, sportLeagueId, sportLeagueSeasonId, seasonSlotIds: [played] });
    const slots = integrationAdapters().slotStatuses;
    const competitionOf = async (id: string) => (await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id }, select: { sportLeagueSeasonCompetitionId: true } })).sportLeagueSeasonCompetitionId;

    await expect(slots.findSeasonSlot(unplayed)).resolves.toEqual({
      seasonSlotId: unplayed, sportLeagueId, sportLeagueSeasonId, seasonCompetitionId: await competitionOf(unplayed), status: SeasonSlotStatus.SCHEDULED, isTestData: false, seasonScheduleState: null,
    });
    await expect(slots.findSeasonSlot(played)).resolves.toMatchObject({ seasonSlotId: played, seasonCompetitionId: await competitionOf(played) });
    await prisma.sportLeagueSeason.update({ where: { id: sportLeagueSeasonId }, data: { scheduleState: SeasonScheduleState.COMPLETE } });
    await expect(slots.findSeasonSlot(unplayed)).resolves.toMatchObject({ seasonSlotId: unplayed, seasonScheduleState: SeasonScheduleState.COMPLETE });
    await expect(slots.findSeasonSlot(randomUUID())).resolves.toBeNull();
  });
});

describe('GET /api/v1/sport-leagues/:id/seasons/:id/slots/:id/status-moves (#2644)', () => {
  it('offers a real slot no event plays its completion and its cancellation in a fixed number of statements', async () => {
    const { sportLeagueId, sportLeagueSeasonId, admin } = await seasonWithCup();
    const unplayed = await testSlotIdIn(getPrisma(), sportLeagueId, sportLeagueSeasonId, new Date(Date.UTC(YEAR, 8, 1)), new Date(Date.UTC(YEAR, 8, 4)), false);

    await expectFixedQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/seasons/{sportLeagueSeasonId}/slots/{seasonSlotId}/status-moves',
      fixedBy: 'the statuses a root admin may set a slot no event plays to (adminSlotStatusMoves)',
      call: () => getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${sportLeagueId}/seasons/${sportLeagueSeasonId}/slots/${unplayed}/status-moves`, headers: admin.headers }),
      rowsShown: (response) => {
        expect(response.statusCode).toBe(200);
        const { moves } = zSlotStatusMovesResponse.parse(response.json());
        expect(moves.map((move) => move.toStatus)).toEqual([SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED]);
        return moves.length;
      },
      // The slot with its Season's schedule state, joined (one, #3505), the event that plays it, asked of the events owner (one, #3994), then the contests and leagues a finish reaches, counted once for both moves (four), and whether the slot's championship year still takes a change (#4017).
      statements: 7,
    });
  });
});

describe('PrismaCupRepository open all-slots cups of a Season (#2644)', () => {
  it('[leaves-others] finds and counts the Season\'s open all-slots cups of every league, leaving out a crowned one, a listed-slots one and another Season\'s', async () => {
    const prisma = getPrisma();
    const cups = integrationOwners().cups.cups;
    const mine = await seasonWithCup();
    const other = await seasonWithCup();
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const secondLeague = await prisma.league.create({ data: { cupName: 'Other Cup', leagueCode: `SO${suffix}`, name: `Other League ${suffix}` } });
    const theirs = await asWriteRoute(() => cups.ensure({ leagueId: secondLeague.id, sportLeagueId: mine.sportLeagueId, sportLeagueSeasonId: mine.sportLeagueSeasonId, cupDefinitionId: mine.cupDefinitionId }));
    const crownedLeague = await prisma.league.create({ data: { cupName: 'Crowned Cup', leagueCode: `SK${suffix}`, name: `Crowned League ${suffix}` } });
    const crowned = await asWriteRoute(() => cups.ensure({ leagueId: crownedLeague.id, sportLeagueId: mine.sportLeagueId, sportLeagueSeasonId: mine.sportLeagueSeasonId, cupDefinitionId: mine.cupDefinitionId }));
    await cups.crown(crowned.id, { crownedAt: new Date(), pointsProfileId: STANDARD_PROFILE.id, championshipYear: YEAR, sportLeagueName: FIXTURE_TOUR_NAME, contests: [], standings: [] });
    const listed = await prisma.sportLeagueCupDefinition.create({ data: { sportLeagueId: mine.sportLeagueId, key: 'LISTED', coverage: 'LISTED_SLOTS', nameKind: 'MAJORS', description: 'The listed events only.' } });
    await asWriteRoute(() => cups.ensure({ leagueId: mine.leagueId, sportLeagueId: mine.sportLeagueId, sportLeagueSeasonId: mine.sportLeagueSeasonId, cupDefinitionId: listed.id }));

    const found = await cups.findOpenAllSlotsCupsOfSeason(mine.sportLeagueSeasonId);

    expect(found.map((cup) => cup.id).sort()).toEqual([mine.cupId, theirs.id].sort());
    await expect(cups.countOpenAllSlotsCupsOfSeason(mine.sportLeagueSeasonId)).resolves.toBe(2);
    expect((await cups.findOpenAllSlotsCupsOfSeason(other.sportLeagueSeasonId)).map((cup) => cup.id)).toEqual([other.cupId]);
    await expect(cups.findOpenAllSlotsCupsOfSeason(randomUUID())).resolves.toEqual([]);
  });
});
