/**
 * The roster sync (#2025, #2337) against real Postgres: the league's current Season's roster rows,
 * each naming its team's row in the Season's team list, written from a feed's roster through the
 * Prisma repository, with the players they name. Only the provider
 * is stood in for. No mocks of the database.
 */
import { apiErrorDefinitions } from '../../support/api-error-definitions';
import { expect } from '@jest/globals';
import { zAdminOverrideActionResponse, zAdminOverrideResponse, zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { randomUUID } from 'node:crypto';
import { type BackgroundJobOutcome, AdminOverrideFact, AdminOverrideKind, JobTrigger, ParticipantType, eventDatesFromSlots, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, Sport, SyncWriteDisposition, SyncWriteSubject, PositionProviderCodeMeaning } from '@poolmaster/shared/domain';
import type { SyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import type { ProviderRosterPlayer } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { LeagueRosterSync } from '../../../packages/core-api/src/modules/ingestion/roster/league-roster-sync';
import { expectSameStatementCount } from '../query-scaling';
import { fixtureSeasonId } from '../../support/event-edition';
import { inMemorySyncRuns } from '../../support/in-memory-sync-runs';
import { syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { expectDefined } from '../../support/expect-defined';
import { fetchThenWrite } from '../../support/fetch-then-write';
import { cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, integrationAdapters, integrationOwners, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, integrationRosterParticipants, integrationJobUnitOfWork, asJobUnit, integrationIdentityMappings } from '../helpers';
import { FetchingJobRunMarks, ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';
import { allRead, writtenRowsOf } from '../../support/feed-rows';

/** A roster write that met no standing override of a player's name (#3285). */
const FEED_NAMES_NO_OVERRIDES = { source: { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE }, at: new Date('2026-10-05T00:00:00Z'), overrideEffects: [] } as const;

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * A synced football league of the test's own: a current Season, QB (eligible) and K (not), both
 * mapped, and the Chiefs mapped from feed id 17 with their row in the Season's team list.
 */
async function rosteredLeague() {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Roster Sync ${randomUUID().slice(0, 8)}`, championshipYear: 2025 });
  const mappingId = await syncLeagueTo(prisma, league.id, 'nfl');
  const [seasonId] = await syncSeasonsTo(prisma, league.id, mappingId, [2026]);
  const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
  for (const [code, isFieldEligible, displayOrder] of [['QB', true, 1], ['K', false, 2]] as const) {
    const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code, displayOrder, isFieldEligible } });
    await prisma.sportLeaguePositionProviderMapping.create({ data: { sportLeagueId: league.id, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: position.id, sportLeagueProviderMappingId: mappingId, providerCode: code } });
  }
  const chiefs = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Kansas City Chiefs', participantType: ParticipantType.TEAM } });
  await prisma.sportLeagueParticipantProviderMapping.create({
    data: { participantId: chiefs.id, sportLeagueId: league.id, participantType: ParticipantType.TEAM, providerId: provider.id, externalId: '17' },
  });
  await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, participantId: chiefs.id } });
  return { league, seasonId, chiefs, providerId: provider.id };
}

function rosterSync(roster: () => ProviderRosterPlayer[]) {
  // A not-in-Season team's finding is written and resolved for real (#2422); the unmapped raise is watched.
  const stored = integrationSyncFindings(getAppPrisma());
  const findings = {
    raise: stored.raise.bind(stored),
    resolveOfLeague: stored.resolveOfLeague.bind(stored),
    resolveOfProviderExceptValues: stored.resolveOfProviderExceptValues.bind(stored),
    playersHeldForMapping: stored.playersHeldForMapping.bind(stored),
    raiseOverrideFlags: stored.raiseOverrideFlags.bind(stored),
    resolveOfClosedOverrides: stored.resolveOfClosedOverrides.bind(stored),
    raiseUnmappedParticipants: jest.fn(async (..._input: unknown[]) => undefined),
    checkRunOutcome: jest.fn(async () => undefined),
  };
  const syncRuns = inMemorySyncRuns();
  const runLedger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, { checkRunOutcome: findings.checkRunOutcome, checkEvent: async () => undefined });
  const jobUnit = integrationJobUnitOfWork(getAppPrisma());
  const sync = new LeagueRosterSync({
    errorDefinitions: apiErrorDefinitions,
    years: OPEN_CHAMPIONSHIP_YEARS,
    now: () => new Date(),
    sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
    seasons: integrationAdapters(getAppPrisma()).sportLeagueSeasons,
    rosterSource: { listSeasonRoster: async () => allRead(roster()) },
    rosters: integrationOwners().participants.sportLeagueRosters,
    ...integrationRosterParticipants(getAppPrisma()),
    findings,
    runMarks: new FetchingJobRunMarks(runLedger, jobUnit),
    runLedger,
    domainEvents: { collectAll: async () => ({ jobs: [], queued: () => undefined }) },
  });
  // As the runner runs it: the fetch with no unit of work open, then its write in the job's unit of work.
  return { run: (sportLeagueId: string) => fetchThenWrite(sync.fetch({ sportLeagueId }, { jobId: randomUUID(), attempt: 1, trigger: JobTrigger.SCHEDULE }), jobUnit) as Promise<BackgroundJobOutcome>, findings, syncRuns };
}

const rowsOf = async (sportLeagueSeasonId: string) => (await getPrisma().sportLeagueSeasonTeamRosterPlayer.findMany({
  where: { sportLeagueSeasonId },
  select: { player: { select: { name: true, participantType: true } }, seasonTeam: { select: { sportLeagueSeasonId: true, team: { select: { name: true } } } }, position: { select: { code: true } }, lastSeenAt: true },
  orderBy: { player: { name: 'asc' } },
})).map(({ seasonTeam, ...row }) => {
  // A row's team is always one of its own Season's teams.
  expect(seasonTeam.sportLeagueSeasonId).toBe(sportLeagueSeasonId);
  return { ...row, team: seasonTeam.team };
});

describe('the roster sync', () => {
  it('rosters each player whose code names a position on a mapped team as a new player of the league, one no field picks too, and leaves off the rest (#3715)', async () => {
    const { league, seasonId } = await rosteredLeague();
    const { run } = rosterSync(() => [
      { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
      { externalId: '35', name: 'Harrison Butker', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'K' },
      { externalId: '36', name: 'Nick Bolton', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'LB' },
      { externalId: '39', name: 'Free Agent', teamExternalId: null, teamName: null, positionCode: 'QB' },
    ]);

    await run(league.id);

    // The kicker's position is no field's, but he is the Chiefs' player: he is rostered, so his box score lines map.
    // The linebacker's code names no position of the league, and the free agent has no team.
    expect(await rowsOf(seasonId)).toEqual([
      { player: { name: 'Harrison Butker', participantType: ParticipantType.INDIVIDUAL }, team: { name: 'Kansas City Chiefs' }, position: { code: 'K' }, lastSeenAt: expect.any(Date) },
      { player: { name: 'Patrick Mahomes', participantType: ParticipantType.INDIVIDUAL }, team: { name: 'Kansas City Chiefs' }, position: { code: 'QB' }, lastSeenAt: expect.any(Date) },
    ]);
    await expect(getPrisma().sportLeagueParticipantProviderMapping.count({ where: { sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL } })).resolves.toBe(2);
  });

  it('offers a player the roster holds at a position no field picks to no field: not in an event\'s player rows and not rated (#3715)', async () => {
    const { league, seasonId, chiefs } = await rosteredLeague();
    const prisma = getPrisma();
    const { run } = rosterSync(() => [
      { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
      { externalId: '35', name: 'Harrison Butker', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'K' },
    ]);
    await run(league.id);
    const app = getAppPrisma();
    const names = async (ids: readonly string[]) => (await prisma.sportLeagueParticipant.findMany({ where: { id: { in: [...ids] } }, select: { name: true } })).map((row) => row.name);

    const seasonTeamIds = await integrationAdapters(app).bracketSeats.findSeasonTeamIdsOf(seasonId, [chiefs.id]);
    const fieldRows = await integrationOwners(app).participants.sportLeagueRosters.findFieldPlayersOfSeasonTeams(seasonId, [...seasonTeamIds.values()]);
    const rated = await integrationAdapters(app).ratingFacts.findRosterRows(league.id, seasonId);

    expect(await names(fieldRows.map((row) => row.playerParticipantId))).toEqual(['Patrick Mahomes']);
    expect(await names(rated.map((row) => row.participantId))).toEqual(['Patrick Mahomes']);
  });

  it('makes no player for one a provider switch\'s re-map left for a root admin to map while that finding is open, and rosters him once it is resolved', async () => {
    const { league, seasonId, providerId } = await rosteredLeague();
    await integrationSyncFindings(getAppPrisma()).raise([{
      kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.id,
      sportEventId: null,
      providerId,
      providerValue: '33',
      providerValueName: 'Patrick Mahomes',
    }]);
    const { run } = rosterSync(() => [
      { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
      { externalId: '15', name: 'Backup Quarterback', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
    ]);

    const held = await run(league.id);

    expect((await rowsOf(seasonId)).map((row) => row.player.name)).toEqual(['Backup Quarterback']);
    expect(held.result).toMatchObject({ heldForMapping: 1, written: { created: 2 } });

    await getPrisma().providerSyncFinding.updateMany({ where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED }, data: { status: ProviderSyncFindingStatus.RESOLVED } });
    await run(league.id);

    expect((await rowsOf(seasonId)).map((row) => row.player.name)).toEqual(['Backup Quarterback', 'Patrick Mahomes']);
  });

  it('writes a Season\'s first roster in the same statements for 2 new players as for 20', async () => {
    await expectSameStatementCount({
      seed: async (players) => {
        const { league, seasonId } = await rosteredLeague();
        const roster = Array.from({ length: players }, (_, index): ProviderRosterPlayer => (
          { externalId: String(100 + index), name: `Rookie ${String(index)}`, teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' }
        ));
        return { league, seasonId, run: rosterSync(() => roster).run };
      },
      call: async ({ league, seasonId, run }) => {
        await run(league.id);
        return rowsOf(seasonId);
      },
      rowsShown: (rows) => rows.length,
    });
  });

  it('keeps a player the feed no longer lists, with the time it last listed them, and renames one it names differently', async () => {
    const { league, seasonId } = await rosteredLeague();
    let roster: ProviderRosterPlayer[] = [
      { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
      { externalId: '34', name: 'Carson Wentz', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
    ];
    const { run } = rosterSync(() => roster);
    await run(league.id);
    const [, wentz] = await rowsOf(seasonId);

    roster = [{ externalId: '33', name: 'Patrick Mahomes II', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' }];
    await run(league.id);

    const rows = await rowsOf(seasonId);
    expect(rows.map((row) => row.player.name)).toEqual(['Carson Wentz', 'Patrick Mahomes II']);
    expect(rows[0].lastSeenAt).toEqual(wentz.lastSeenAt);
    expect(rows[1].lastSeenAt.getTime()).toBeGreaterThanOrEqual(wentz.lastSeenAt.getTime());
    await expect(getPrisma().sportLeagueParticipant.count({ where: { sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL } })).resolves.toBe(2);
  });

  describe('a root admin\'s correction of a player\'s name meets the roster sync (#3285)', () => {
    /** A league whose roster sync has written Patrick Mahomes once, then his name corrected by a root admin. */
    async function correctedPlayer() {
      const { league } = await rosteredLeague();
      let roster: ProviderRosterPlayer[] = [{ externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' }];
      const { run } = rosterSync(() => roster);
      await run(league.id);
      const prisma = getPrisma();
      const player = await prisma.sportLeagueParticipant.findFirstOrThrow({ where: { sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL }, select: { id: true } });
      const rootAdmin = await createTestUser({ isRootAdmin: true });
      const admin = rootAdmin.user;
      await prisma.sportLeagueParticipant.update({ where: { id: player.id }, data: { name: 'Patrick Mahomes II', firstName: 'Patrick', lastName: 'Mahomes' } });
      const override = await prisma.adminOverride.create({ data: { fact: AdminOverrideFact.PARTICIPANT_NAME, participantId: player.id, kind: AdminOverrideKind.CORRECTION, enteredByUserId: admin.id, enteredAt: new Date('2026-10-01T12:00:00.000Z'), note: 'His full name.' }, select: { id: true } });
      const listing = (name: string) => { roster = [{ ...roster[0], name }]; };
      const nameOf = () => prisma.sportLeagueParticipant.findUniqueOrThrow({ where: { id: player.id }, select: { name: true, firstName: true, lastName: true } });
      const overrideOf = () => prisma.adminOverride.findUniqueOrThrow({ where: { id: override.id }, select: { status: true, closeReason: true, heldFeedValue: true } });
      const flagged = () => prisma.providerSyncFinding.count({ where: { adminOverrideId: override.id, kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, status: ProviderSyncFindingStatus.OPEN } });
      const remove = () => getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${override.id}/removal`, headers: rootAdmin.headers, payload: {} });
      return { run: () => run(league.id), listing, nameOf, overrideOf, flagged, remove };
    }

    it('refuses a note sent with only a short name, which no override records, with 422 ADMIN_OVERRIDE_NOTE_UNUSED, saving neither (#4653)', async () => {
      const { league } = await rosteredLeague();
      const prisma = getPrisma();
      const team = await prisma.sportLeagueParticipant.findFirstOrThrow({ where: { sportLeagueId: league.id }, select: { id: true, shortName: true } });
      const rootAdmin = await createTestUser({ isRootAdmin: true });

      const noted = await getApp().inject({ method: 'PATCH', url: `/api/v1/participants/${team.id}`, headers: rootAdmin.headers, payload: { shortName: 'KC2', note: 'The name the club uses.' } });

      expect([noted.statusCode, zErrorEnvelope.parse(noted.json()).error.code]).toEqual([422, 'ADMIN_OVERRIDE_NOTE_UNUSED']);
      await expect(prisma.sportLeagueParticipant.findUniqueOrThrow({ where: { id: team.id }, select: { shortName: true } })).resolves.toEqual({ shortName: team.shortName });
    });

    it('[by-admin] removes the correction holding the roster\'s name by writing that name now, as the feed\'s, closing it as released with its finding', async () => {
      const { run, nameOf, overrideOf, flagged, remove } = await correctedPlayer();
      await run();

      const removed = await remove();

      expect(removed.statusCode).toBe(200);
      expect(zAdminOverrideActionResponse.parse(removed.json()).consequence).toMatchObject({ removal: 'WRITES_HELD_FEED_VALUE', feedValue: { fact: 'PARTICIPANT_NAME', name: 'Patrick Mahomes', firstName: 'Patrick', lastName: 'Mahomes' } });
      await expect(nameOf()).resolves.toEqual({ name: 'Patrick Mahomes', firstName: 'Patrick', lastName: 'Mahomes' });
      await expect(overrideOf()).resolves.toMatchObject({ status: 'CLOSED', closeReason: 'RELEASED_BY_ADMIN' });
      await expect(flagged()).resolves.toBe(0);
    });

    it('[by-admin] removes the correction, holding no feed name, by leaving the admin\'s name for the roster sync\'s next run, which writes the feed\'s name and holds nothing', async () => {
      const { run, nameOf, overrideOf, remove } = await correctedPlayer();

      const removed = await remove();
      const nameAfterRemoval = await nameOf();
      await run();

      expect(removed.statusCode).toBe(200);
      expect(zAdminOverrideActionResponse.parse(removed.json()).consequence).toMatchObject({ removal: 'FEEDS_NEXT_WRITE' });
      expect(nameAfterRemoval).toEqual({ name: 'Patrick Mahomes II', firstName: 'Patrick', lastName: 'Mahomes' });
      await expect(nameOf()).resolves.toEqual({ name: 'Patrick Mahomes', firstName: 'Patrick', lastName: 'Mahomes' });
      await expect(overrideOf()).resolves.toMatchObject({ status: 'CLOSED', closeReason: 'RELEASED_BY_ADMIN', heldFeedValue: null });
    });

    it('[by-admin] offers no Remove for a correction of a participant in a league no sync of participants reads a provider for, holding no feed value, and refuses it 409', async () => {
      const prisma = getPrisma();
      const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Unsynced ${randomUUID().slice(0, 8)}`, championshipYear: 2025 });
      const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Hand Team', participantType: ParticipantType.TEAM }, select: { id: true } });
      const rootAdmin = await createTestUser({ isRootAdmin: true });
      const override = await prisma.adminOverride.create({ data: { fact: AdminOverrideFact.PARTICIPANT_NAME, participantId: team.id, kind: AdminOverrideKind.CORRECTION, enteredByUserId: rootAdmin.user.id, enteredAt: new Date('2026-10-01T12:00:00.000Z'), note: 'Its own name.' }, select: { id: true } });

      const read = await getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/${override.id}`, headers: rootAdmin.headers });
      const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${override.id}/removal`, headers: rootAdmin.headers, payload: {} });

      expect(read.statusCode).toBe(200);
      expect(zAdminOverrideResponse.parse(read.json()).adminOverride.actions.map(({ action }) => action)).not.toContain('REMOVE_OVERRIDE');
      expect([removed.statusCode, zErrorEnvelope.parse(removed.json()).error.code]).toEqual([409, 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED']);
    });

    it('[by-sync] holds the correction against the name the roster lists: the player keeps the admin\'s name, the feed\'s is held with the first and last names the row holds, and flagged once', async () => {
      const { run, nameOf, overrideOf, flagged } = await correctedPlayer();

      await run();
      await run();

      await expect(nameOf()).resolves.toEqual({ name: 'Patrick Mahomes II', firstName: 'Patrick', lastName: 'Mahomes' });
      await expect(overrideOf()).resolves.toEqual({ status: 'OPEN', closeReason: null, heldFeedValue: { name: 'Patrick Mahomes', firstName: 'Patrick', lastName: 'Mahomes' } });
      await expect(flagged()).resolves.toBe(1);
    });

    it('[by-sync] closes the correction as agreed once the roster lists the same name, flagging nothing', async () => {
      const { run, listing, nameOf, overrideOf, flagged } = await correctedPlayer();
      listing('Patrick Mahomes II');

      await run();

      await expect(nameOf()).resolves.toEqual({ name: 'Patrick Mahomes II', firstName: 'Patrick', lastName: 'Mahomes' });
      await expect(overrideOf()).resolves.toMatchObject({ status: 'CLOSED', closeReason: 'FEED_AGREED' });
      await expect(flagged()).resolves.toBe(0);
    });
  });

  it('records on its run a change row for each player created, renamed or left unmatched, and none for a player seen unchanged', async () => {
    const { league } = await rosteredLeague();
    let roster: ProviderRosterPlayer[] = [{ externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' }];
    const { run, syncRuns } = rosterSync(() => roster);
    const changeRowsOfLastRun = () => {
      const details = syncRuns.move.mock.calls.at(-1)?.[1].details as { writeDiagnostics: SyncWriteDiagnostics };
      return writtenRowsOf(details.writeDiagnostics).map(({ entityType, disposition, externalId, before, after }) => ({ entityType, disposition, externalId, before, after }));
    };

    await run(league.id);
    expect(changeRowsOfLastRun()).toEqual([
      expect.objectContaining({ entityType: SyncWriteSubject.SPORT_LEAGUE_PARTICIPANT, disposition: SyncWriteDisposition.CREATED, externalId: '33' }),
      expect.objectContaining({ entityType: SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER, disposition: SyncWriteDisposition.CREATED, externalId: '33' }),
    ]);

    roster = [
      { externalId: '33', name: 'Patrick Mahomes II', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
      { externalId: '90', name: 'Pat Nobody', teamExternalId: '99', teamName: 'Nowhere', positionCode: 'QB' },
    ];
    const second = await run(league.id);
    expect(changeRowsOfLastRun()).toEqual([
      { entityType: SyncWriteSubject.SPORT_LEAGUE_PARTICIPANT, disposition: SyncWriteDisposition.UPDATED, externalId: '33', before: { name: 'Patrick Mahomes' }, after: { name: 'Patrick Mahomes II' } },
      { entityType: SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER, disposition: SyncWriteDisposition.NOT_MATCHED, externalId: '90', before: undefined, after: undefined },
    ]);
    expect(second.changedCount).toBe(1);
  });

  it('leaves off a player whose team id is mapped to a player rather than a team, and raises an unmapped participant finding for it', async () => {
    const { league, seasonId, providerId } = await rosteredLeague();
    const prisma = getPrisma();
    const notATeam = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Someone', participantType: ParticipantType.INDIVIDUAL } });
    await prisma.sportLeagueParticipantProviderMapping.create({
      data: { participantId: notATeam.id, sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL, providerId, externalId: '50' },
    });
    const { run, findings } = rosterSync(() => [{ externalId: '51', name: 'Pat Doe', teamExternalId: '50', teamName: null, positionCode: 'QB' }]);

    await run(league.id);

    expect(await rowsOf(seasonId)).toEqual([]);
    expect(findings.raiseUnmappedParticipants).toHaveBeenCalledWith(expect.objectContaining({ participants: [{ externalId: '50', name: null }] }));
  });

  it('leaves off a player whose team is mapped but has no row in the Season\'s team list, writes no team row, and raises one not-in-Season warning on the team rather than an unmapped participant', async () => {
    const { league, seasonId, chiefs, providerId } = await rosteredLeague();
    const prisma = getPrisma();
    await prisma.sportLeagueSeasonTeam.deleteMany({ where: { participantId: chiefs.id } });
    const { run, findings } = rosterSync(() => [
      { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
      { externalId: '34', name: 'Carson Wentz', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
    ]);

    const outcome = await run(league.id);

    expect(await rowsOf(seasonId)).toEqual([]);
    expect(await prisma.sportLeagueSeasonTeam.count({ where: { sportLeagueId: league.id } })).toBe(0);
    expect(findings.raiseUnmappedParticipants).toHaveBeenCalledWith(expect.objectContaining({ participants: [] }));
    expect(outcome.result).toMatchObject({ rostered: 0, teamUnmapped: 0, teamNotInSeason: 2 });
    expect(await prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: league.id },
      select: { kind: true, severity: true, status: true, providerId: true, participantId: true, providerValue: true },
    })).toEqual([{
      kind: ProviderSyncFindingKind.ROSTER_TEAM_NOT_IN_SEASON,
      severity: ProviderSyncFindingSeverity.WARNING,
      status: ProviderSyncFindingStatus.OPEN,
      providerId,
      participantId: chiefs.id,
      providerValue: null,
    }]);
  });

  it('resolves the team\'s not-in-Season warning on the first roster sync after the Season lists the team, and rosters its players', async () => {
    const { league, seasonId, chiefs } = await rosteredLeague();
    const prisma = getPrisma();
    await prisma.sportLeagueSeasonTeam.deleteMany({ where: { participantId: chiefs.id } });
    const { run } = rosterSync(() => [{ externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' }]);
    await run(league.id);
    await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, participantId: chiefs.id } });

    await run(league.id);

    expect((await rowsOf(seasonId)).map((row) => row.player.name)).toEqual(['Patrick Mahomes']);
    expect(await prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.ROSTER_TEAM_NOT_IN_SEASON },
      select: { status: true, participantId: true },
    })).toEqual([{ status: ProviderSyncFindingStatus.RESOLVED, participantId: chiefs.id }]);
  });

  it('leaves off a player the feed lists on several teams with none stated, raising one warning naming them, and resolves it once the feed lists them on one team', async () => {
    const { league, seasonId, providerId } = await rosteredLeague();
    const prisma = getPrisma();
    let traded: ProviderRosterPlayer = { externalId: '35', name: 'Corey Perry', teamExternalId: null, teamName: null, positionCode: 'QB', teamsUnstated: true };
    const { run } = rosterSync(() => [traded, { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' }]);
    const unstated = () => prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.ROSTER_PLAYER_TEAMS_UNSTATED },
      select: { severity: true, status: true, providerId: true, participantId: true, providerValue: true, providerValueName: true },
    });

    const outcome = await run(league.id);

    expect((await rowsOf(seasonId)).map((row) => row.player.name)).toEqual(['Patrick Mahomes']);
    expect(outcome.result).toMatchObject({ rostered: 1, teamsUnstated: 1 });
    expect(await unstated()).toEqual([{
      severity: ProviderSyncFindingSeverity.WARNING,
      status: ProviderSyncFindingStatus.OPEN,
      providerId,
      participantId: null,
      providerValue: '35',
      providerValueName: 'Corey Perry',
    }]);

    traded = { ...traded, teamExternalId: '17', teamName: 'Kansas City Chiefs', teamsUnstated: undefined };
    await run(league.id);

    expect((await rowsOf(seasonId)).map((row) => row.player.name)).toEqual(['Corey Perry', 'Patrick Mahomes']);
    expect((await unstated()).map((finding) => finding.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });

  it('leaves off a player on a team whose feed sends no position, raising one warning naming them, and resolves it once the feed gives a position', async () => {
    const { league, seasonId, providerId } = await rosteredLeague();
    const prisma = getPrisma();
    let unplaced: ProviderRosterPlayer = { externalId: '36', name: 'Isiah Pacheco', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: null };
    const { run } = rosterSync(() => [unplaced, { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' }]);
    const unstated = () => prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.ROSTER_PLAYER_POSITION_UNSTATED },
      select: { severity: true, status: true, providerId: true, participantId: true, providerValue: true, providerValueName: true },
    });

    await run(league.id);

    expect((await rowsOf(seasonId)).map((row) => row.player.name)).toEqual(['Patrick Mahomes']);
    expect(await unstated()).toEqual([{
      severity: ProviderSyncFindingSeverity.WARNING,
      status: ProviderSyncFindingStatus.OPEN,
      providerId,
      participantId: null,
      providerValue: '36',
      providerValueName: 'Isiah Pacheco',
    }]);

    unplaced = { ...unplaced, positionCode: 'QB' };
    await run(league.id);

    expect((await rowsOf(seasonId)).map((row) => row.player.name)).toEqual(['Isiah Pacheco', 'Patrick Mahomes']);
    expect((await unstated()).map((finding) => finding.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });

  it('reads a code the league states as the feed\'s spelling of no position as a player with none, raising the unstated-position warning and no unmapped one (#3602)', async () => {
    const { league, seasonId } = await rosteredLeague();
    const prisma = getPrisma();
    const mapping = await prisma.sportLeaguePositionProviderMapping.findFirstOrThrow({ where: { sportLeagueId: league.id }, select: { sportLeagueProviderMappingId: true } });
    await prisma.sportLeaguePositionProviderMapping.create({ data: { sportLeagueId: league.id, meaning: PositionProviderCodeMeaning.STATES_NO_POSITION, sportLeaguePositionId: null, sportLeagueProviderMappingId: mapping.sportLeagueProviderMappingId, providerCode: 'NA' } });
    const { run } = rosterSync(() => [
      { externalId: '37', name: 'Spelled None', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'NA' },
      { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
    ]);

    await run(league.id);

    expect((await rowsOf(seasonId)).map((row) => row.player.name)).toEqual(['Patrick Mahomes']);
    expect(await prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: league.id, kind: { in: [ProviderSyncFindingKind.ROSTER_PLAYER_POSITION_UNSTATED, ProviderSyncFindingKind.POSITION_UNMAPPED] } },
      select: { kind: true, providerValue: true },
    })).toEqual([{ kind: ProviderSyncFindingKind.ROSTER_PLAYER_POSITION_UNSTATED, providerValue: '37' }]);
  });

  it('refuses a "no position" code row that names a position, and a position code row that names none', async () => {
    const { league } = await rosteredLeague();
    const prisma = getPrisma();
    const mapping = await prisma.sportLeaguePositionProviderMapping.findFirstOrThrow({ where: { sportLeagueId: league.id }, select: { sportLeagueProviderMappingId: true, sportLeaguePositionId: true } });
    const row = (meaning: PositionProviderCodeMeaning, sportLeaguePositionId: string | null) => prisma.sportLeaguePositionProviderMapping.create({
      data: { sportLeagueId: league.id, meaning, sportLeaguePositionId, sportLeagueProviderMappingId: mapping.sportLeagueProviderMappingId, providerCode: `X${randomUUID().slice(0, 4)}` },
    });

    await expect(row(PositionProviderCodeMeaning.STATES_NO_POSITION, mapping.sportLeaguePositionId)).rejects.toThrow(/sport_league_position_provider_mappings_meaning_position_check/);
    await expect(row(PositionProviderCodeMeaning.NAMES_POSITION, null)).rejects.toThrow(/sport_league_position_provider_mappings_meaning_position_check/);
  });

  it('leaves off a player whose position code the league has no row for, raising one unmapped-position warning per code, and rosters him and resolves it on the next full sync once the code is mapped (#3602, #3715)', async () => {
    const { league, seasonId, providerId } = await rosteredLeague();
    const prisma = getPrisma();
    const { run } = rosterSync(() => [
      { externalId: '40', name: 'Trent McDuffie', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'CB' },
      { externalId: '41', name: 'Jaylen Watson', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'CB' },
      { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
    ]);
    const unmapped = () => prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.POSITION_UNMAPPED },
      select: { severity: true, status: true, providerId: true, providerValue: true, providerValueName: true },
    });

    await run(league.id);

    expect((await rowsOf(seasonId)).map((row) => row.player.name)).toEqual(['Patrick Mahomes']);
    expect(await unmapped()).toEqual([{ severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.OPEN, providerId, providerValue: 'CB', providerValueName: 'Trent McDuffie' }]);

    const mapping = await prisma.sportLeaguePositionProviderMapping.findFirstOrThrow({ where: { sportLeagueId: league.id }, select: { sportLeagueProviderMappingId: true } });
    const corner = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'CB', displayOrder: 3, isFieldEligible: false } });
    await prisma.sportLeaguePositionProviderMapping.create({ data: { sportLeagueId: league.id, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: corner.id, sportLeagueProviderMappingId: mapping.sportLeagueProviderMappingId, providerCode: 'CB' } });
    await run(league.id);

    // A corner is no field's pick, but the league's player (#3715): once his code is mapped he is rostered.
    expect((await rowsOf(seasonId)).map((row) => row.player.name)).toEqual(['Jaylen Watson', 'Patrick Mahomes', 'Trent McDuffie']);
    expect((await unmapped()).map((finding) => finding.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });

  it('leaves an unmapped-position warning open when a roster read fails part way, resolving nothing', async () => {
    const { league } = await rosteredLeague();
    const prisma = getPrisma();
    let fails = false;
    const { run } = rosterSync(() => {
      if (fails) throw new Error('The feed answered 503 on page 2');
      return [{ externalId: '40', name: 'Trent McDuffie', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'CB' }];
    });
    await run(league.id);
    fails = true;

    await expect(run(league.id)).rejects.toThrow(/503/);

    expect((await prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.POSITION_UNMAPPED },
      select: { status: true },
    })).map((finding) => finding.status)).toEqual([ProviderSyncFindingStatus.OPEN]);
  });

  it('maps each position by the identity mapping action, the ones no field picks too, so a roster naming positions by our own codes rosters every player, raises no unmapped warning and resolves the open ones', async () => {
    const prisma = getPrisma();
    const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Own Codes ${randomUUID().slice(0, 8)}`, championshipYear: 2025 });
    const mappingId = await syncLeagueTo(prisma, league.id, 'nfl');
    const [seasonId] = await syncSeasonsTo(prisma, league.id, mappingId, [2026]);
    const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true, code: true } });
    for (const [code, isFieldEligible, displayOrder] of [['QB', true, 1], ['CB', false, 2]] as const) {
      await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code, displayOrder, isFieldEligible } });
    }
    const chiefs = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Kansas City Chiefs', participantType: ParticipantType.TEAM } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: chiefs.id, sportLeagueId: league.id, participantType: ParticipantType.TEAM, providerId: provider.id, externalId: '17' } });
    await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: expectDefined(seasonId), participantId: chiefs.id } });
    const { run } = rosterSync(() => [
      { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
      { externalId: '40', name: 'Trent McDuffie', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'CB' },
    ]);
    const openUnmapped = async () => (await prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.POSITION_UNMAPPED, status: ProviderSyncFindingStatus.OPEN },
      select: { providerValue: true },
      orderBy: { providerValue: 'asc' },
    })).map((finding) => finding.providerValue);
    await run(league.id);
    expect(await openUnmapped()).toEqual(['CB', 'QB']);

    const stored = integrationSyncFindings(getAppPrisma());
    await asJobUnit(() => integrationIdentityMappings(stored)
      .applyAt(league.id, { sportLeagueProviderMappingId: mappingId, providerRowId: provider.id, providerCode: provider.code }));

    expect(await openUnmapped()).toEqual([]);
    await run(league.id);
    expect(await openUnmapped()).toEqual([]);
    expect((await rowsOf(expectDefined(seasonId))).map((row) => row.player.name)).toEqual(['Patrick Mahomes', 'Trent McDuffie']);
    expect(await prisma.sportLeaguePositionProviderMapping.findMany({
      where: { sportLeagueId: league.id },
      select: { providerCode: true, meaning: true },
      orderBy: { providerCode: 'asc' },
    })).toEqual([{ providerCode: 'CB', meaning: PositionProviderCodeMeaning.NAMES_POSITION }, { providerCode: 'QB', meaning: PositionProviderCodeMeaning.NAMES_POSITION }]);
  });

  it('refuses to write a roster row naming another Season\'s team row', async () => {
    const { league, seasonId, chiefs, providerId } = await rosteredLeague();
    const prisma = getPrisma();
    const earlierSeasonId = await fixtureSeasonId(prisma, league.id, 2020);
    const earlierChiefs = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: earlierSeasonId, participantId: chiefs.id }, select: { id: true } });
    const player = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Pat Doe', participantType: ParticipantType.INDIVIDUAL } });
    const position = await prisma.sportLeaguePosition.findFirstOrThrow({ where: { sportLeagueId: league.id, code: 'QB' } });

    await expect(asJobUnit(() => integrationOwners().participants.sportLeagueRosters.applyRoster({
      sportLeagueId: league.id,
      sportLeagueSeasonId: seasonId,
      providerId,
      newPlayers: [],
      renamedPlayers: [], ourKeysProviderIds: [], enterableFacts: FEED_NAMES_NO_OVERRIDES,
      newRows: [{ participantId: player.id, seasonTeamId: earlierChiefs.id, sportLeaguePositionId: position.id }],
      movedRows: [],
      seenPlayerIds: [player.id],
      seenAt: new Date(),
      jobs: [],
    }))).rejects.toThrow(/sport_league_season_team_roster_players_season_team_fkey|Foreign key constraint/);
    expect(await rowsOf(seasonId)).toEqual([]);
  });

  it('[leaves-others] reads what each of a provider mapping\'s position codes means, a position or the feed\'s spelling of none, and none of another league\'s', async () => {
    const { league } = await rosteredLeague();
    await rosteredLeague();
    const prisma = getPrisma();
    const mapping = await prisma.sportLeaguePositionProviderMapping.findFirstOrThrow({ where: { sportLeagueId: league.id }, select: { sportLeagueProviderMappingId: true } });
    await prisma.sportLeaguePositionProviderMapping.create({ data: { sportLeagueId: league.id, meaning: PositionProviderCodeMeaning.STATES_NO_POSITION, sportLeaguePositionId: null, sportLeagueProviderMappingId: mapping.sportLeagueProviderMappingId, providerCode: 'NA' } });
    const idByCode = new Map((await prisma.sportLeaguePosition.findMany({ where: { sportLeagueId: league.id }, select: { id: true, code: true } })).map((position) => [position.code, position.id]));

    const codes = await integrationOwners().ingestion.providerDefinitionMappings.findPositionCodes(mapping.sportLeagueProviderMappingId);

    expect([...codes].sort((left, right) => left.providerCode.localeCompare(right.providerCode))).toEqual([
      { providerCode: 'K', meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: idByCode.get('K') },
      { providerCode: 'NA', meaning: PositionProviderCodeMeaning.STATES_NO_POSITION },
      { providerCode: 'QB', meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: idByCode.get('QB') },
    ]);
  });

  it('PrismaBracketSeatRepository.findSeasonTeamIdsOf answers each team\'s row in the Season asked about, leaving out its row in another Season and a team the Season does not list', async () => {
    const { league, seasonId, chiefs } = await rosteredLeague();
    const prisma = getPrisma();
    const unlisted = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Unlisted Team', participantType: ParticipantType.TEAM } });
    await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, league.id, 2020), participantId: chiefs.id } });
    const { id } = await prisma.sportLeagueSeasonTeam.findFirstOrThrow({ where: { sportLeagueSeasonId: seasonId, participantId: chiefs.id }, select: { id: true } });
    const { bracketSeats } = integrationAdapters();

    await expect(bracketSeats.findSeasonTeamIdsOf(seasonId, [chiefs.id, unlisted.id])).resolves.toEqual(new Map([[chiefs.id, id]]));
    await expect(bracketSeats.findSeasonTeamIdsOf(seasonId, [])).resolves.toEqual(new Map());
  });

  it('finds no team, player or roster row for a feed that lists no team and no player', async () => {
    const { league, seasonId, providerId } = await rosteredLeague();

    const ids = await integrationOwners().participants.sportLeagueRosters.findRosterIds({
      sportLeagueId: league.id, sportLeagueSeasonId: seasonId, providerId, teamExternalIds: [], playerExternalIds: [],
    });

    expect(ids).toEqual({ participantIdByTeamExternalId: new Map(), playerIdByExternalId: new Map(), rowByPlayerId: new Map() });
  });

  it('keeps a rostered player out of the league\'s team lookups when the provider numbers them as it numbers a team', async () => {
    const { league, seasonId, chiefs } = await rosteredLeague();
    const { run } = rosterSync(() => [{ externalId: '17', name: 'Player Seventeen', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' }]);
    await run(league.id);
    const event = await getPrisma().sportEvent.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, name: 'Week 1', startDate: expectDefined(eventDatesFromSlots([{ startsAt: new Date('2026-09-10T00:00:00.000Z'), endsAt: null, endsAtPrecision: null }])).startDate } });

    const mappings = await integrationOwners().participants.participantProviderMappings
      .findByExternalIdsOnEvent(event.id, ProviderCode.BALLDONTLIE, ['17']);

    expect(mappings.map((mapping) => mapping.participantId)).toEqual([chiefs.id]);
  });
});

describe('the series leagues\' roster position mappings (reference data)', () => {
  /**
   * Each code an active players fixture states (shaped from the vendor's document) and the
   * position the league's reference mappings give it, or none: G-F is a guard, an F-C a forward,
   * and a pitcher's SP a position open to no pick.
   */
  it.each([
    { code: 'nba', positions: { G: 'G', 'G-F': 'G', 'F-C': 'F', C: 'C', F: 'F' } },
    { code: 'wnba', positions: { F: 'F', G: 'G', 'F-C': 'F' } },
    { code: 'mlb', positions: { '1B': '1B', SS: 'SS', SP: 'SP', LF: 'OF' } },
  ])('maps each position code the $code active players endpoint states to a position of its league', async ({ code, positions }) => {
    const mappings = await getPrisma().sportLeaguePositionProviderMapping.findMany({
      where: { providerCode: { in: Object.keys(positions) }, sportLeagueProviderMapping: { providerLeague: { code, provider: { code: ProviderCode.BALLDONTLIE } } } },
      select: { providerCode: true, position: { select: { code: true } } },
    });

    expect(Object.fromEntries(mappings.map((mapping) => [mapping.providerCode, mapping.position?.code]))).toEqual(positions);
  });
});
