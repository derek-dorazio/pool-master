/**
 * The provider sync jobs run twice (rules/testing-rules.md §8A): each job runs against Postgres,
 * then again, and the second run writes nothing more than the sync run every try records. Only the
 * provider is stood in for. docs/BACKGROUND-JOBS.md's "Why a retry is safe" column is the claim
 * each test holds the job to.
 */
import { expect } from '@jest/globals';
import { whileTableRefuses } from '../refused-writes';
import { randomUUID } from 'node:crypto';
import {
  type BackgroundJobOutcome, BackgroundJobType, JobTrigger, ProviderSyncRunStatus, ParticipantType, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, Sport,
  PositionProviderCodeMeaning,
} from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs';
import { resolveMappedParticipantFindingsJobHandler } from '../../../packages/core-api/src/modules/ingestion/findings/mapped-participant-findings-job';
import { PrismaSportLeagueRepository } from '../../../packages/core-api/src/adapters/prisma-sport-catalog-repositories';
import { PrismaSportLeagueRosterRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-roster-repository';
import { PrismaSportLeagueSeasonRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { PrismaProviderSyncRunRepository } from '../../../packages/core-api/src/adapters/prisma-provider-sync-run-repository';
import type { ProviderRosterPlayer } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { LeagueRosterSync } from '../../../packages/core-api/src/modules/ingestion/roster/league-roster-sync';
import { FetchingJobRunMarks, ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { testDomainEvents } from '../../support/domain-events';
import { syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { insertTestSportLeague } from '../../support/test-sport-league';
import {
  cleanupTestData, getAppPrisma, getPrisma, integrationBackgroundJobs, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, integrationRosterParticipants, integrationJobUnitOfWork,
  asJobUnit,
} from '../helpers';
import { expectSecondRunWritesNothing, LAST_LISTED, SYNC_RUN_PER_TRY } from '../run-twice';
import { rowLocksOver } from '../../support/lock-code';
import { viaJobHandler } from '../../support/in-memory-background-jobs';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());


const jobContext = () => ({ jobId: randomUUID(), attempt: 1, trigger: JobTrigger.SCHEDULE, renewLease: async () => true });

describe('SYNC_LEAGUE_ROSTER job', () => {
  /** A synced football league with a current Season, an eligible QB position and the Chiefs in its team list, mapped from feed id 17. */
  async function rosteredLeague() {
    const prisma = getPrisma();
    const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Roster Twice ${randomUUID().slice(0, 8)}`, championshipYear: 2025 });
    const mappingId = await syncLeagueTo(prisma, league.id, 'nfl');
    const [seasonId] = await syncSeasonsTo(prisma, league.id, mappingId, [2026]);
    const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true, code: true } });
    const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'QB', displayOrder: 1, isFieldEligible: true } });
    await prisma.sportLeaguePositionProviderMapping.create({ data: { sportLeagueId: league.id, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: position.id, sportLeagueProviderMappingId: mappingId, providerCode: 'QB' } });
    const chiefs = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Kansas City Chiefs', participantType: ParticipantType.TEAM } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: chiefs.id, sportLeagueId: league.id, participantType: ParticipantType.TEAM, providerId: provider.id, externalId: '17' } });
    await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, participantId: chiefs.id } });
    return { league, seasonId };
  }

  const ROSTER: ProviderRosterPlayer[] = [
    { externalId: '33', name: 'Patrick Mahomes', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
    { externalId: '34', name: 'Carson Wentz', teamExternalId: '17', teamName: 'Kansas City Chiefs', positionCode: 'QB' },
  ];

  /** The job over the real repositories, run as the runner runs it: the fetch with no unit of work open, then its write in the job's unit of work. */
  function rosterJob(sportLeagueId: string, listSeasonRoster: () => Promise<ProviderRosterPlayer[]> = async () => ROSTER) {
    const appPrisma = getAppPrisma();
    const findings = integrationSyncFindings(appPrisma);
    const rosterRunLedger = new ProviderSyncRunLedger(new PrismaProviderSyncRunRepository(appPrisma), () => new Date(), undefined, findings);
    const jobUnit = integrationJobUnitOfWork(appPrisma);
    const sync = new LeagueRosterSync({
      years: OPEN_CHAMPIONSHIP_YEARS,
      now: () => new Date(),
      sportLeagues: new PrismaSportLeagueRepository(appPrisma, rowLocksOver(appPrisma)),
      seasons: new PrismaSportLeagueSeasonRepository(appPrisma),
      rosterSource: { listSeasonRoster },
      rosters: new PrismaSportLeagueRosterRepository(appPrisma, rowLocksOver(appPrisma)),
      ...integrationRosterParticipants(appPrisma),
      findings,
      runMarks: new FetchingJobRunMarks(rosterRunLedger, jobUnit),
      runLedger: rosterRunLedger,
      domainEvents: testDomainEvents({ queue: integrationBackgroundJobs(appPrisma).queue }),
    });
    return () => viaJobHandler(async () => { const write = await sync.fetch({ sportLeagueId }, jobContext()); return jobUnit.run(write); }) as Promise<BackgroundJobOutcome>;
  }

  /** What a roster run leaves: the league's players, their roster rows, the mapped-player jobs, and its runs' statuses. */
  const leftBy = async (sportLeagueId: string, sportLeagueSeasonId: string) => ({
    players: await getPrisma().sportLeagueParticipant.count({ where: { sportLeagueId, participantType: ParticipantType.INDIVIDUAL } }),
    rosterRows: await getPrisma().sportLeagueSeasonTeamRosterPlayer.count({ where: { sportLeagueSeasonId } }),
    mappedPlayerJobs: await getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS, sportLeagueId } }),
    runs: (await getPrisma().providerSyncRun.findMany({ where: { sportLeagueId }, select: { status: true } })).map((run) => run.status),
  });

  it('keeps no player, roster row or mapped-player job when the run cannot be marked COMPLETED, the job\'s last write, and leaves the run FAILED', async () => {
    const { league, seasonId } = await rosteredLeague();

    await expect(whileTableRefuses(getPrisma(), 'provider_sync_runs', 'UPDATE', rosterJob(league.id), 'NEW.status = \'COMPLETED\'')).rejects.toThrow('test refuses UPDATE on provider_sync_runs');

    expect(await leftBy(league.id, seasonId)).toEqual({ players: 0, rosterRows: 0, mappedPlayerJobs: 0, runs: [ProviderSyncRunStatus.FAILED] });
  });

  it('writes nothing and leaves the run FAILED when the provider fails the roster read', async () => {
    const { league, seasonId } = await rosteredLeague();

    await expect(rosterJob(league.id, () => Promise.reject(new Error('the provider is down')))()).rejects.toThrow('the provider is down');

    expect(await leftBy(league.id, seasonId)).toEqual({ players: 0, rosterRows: 0, mappedPlayerJobs: 0, runs: [ProviderSyncRunStatus.FAILED] });
  });

  it('[run-twice] a second run of the same roster makes no second player, roster row, mapping or mapped-player job, and only refreshes when each player was last listed', async () => {
    const { league, seasonId } = await rosteredLeague();
    const runJob = rosterJob(league.id);

    const first = await runJob();
    expect(first.result).toMatchObject({ written: { created: 4, updated: 0 } });
    await expect(getPrisma().sportLeagueSeasonTeamRosterPlayer.count({ where: { sportLeagueSeasonId: seasonId } })).resolves.toBe(2);
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS, sportLeagueId: league.id } })).resolves.toBe(1);

    const second = await expectSecondRunWritesNothing(runJob, {
      addsOnly: SYNC_RUN_PER_TRY,
      ignoreColumns: {
        sport_league_season_team_roster_players: LAST_LISTED,
        sport_league_participant_provider_mappings: LAST_LISTED,
      },
    });
    expect(second.result).toMatchObject({ written: { created: 0, updated: 0 } });
  });
});

describe('RESOLVE_MAPPED_PARTICIPANT_FINDINGS job', () => {
  it('[run-twice] a second run resolves nothing more, leaves the finding of an id not mapped open, and keeps no row of its try', async () => {
    const prisma = getPrisma();
    const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Mapped Twice ${randomUUID().slice(0, 8)}`, championshipYear: 2025 });
    const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true, code: true } });
    const findings = integrationSyncFindings(getAppPrisma());
    await findings.raise(['33', '99'].map((providerValue) => ({
      kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.id,
      sportEventId: null,
      providerId: provider.id,
      providerValue,
      providerValueName: null,
    })));
    const handler = resolveMappedParticipantFindingsJobHandler(findings);
    const payload = { sportLeagueId: league.id, provider, externalIds: ['33'] };

    await expect(asJobUnit(() => handler(payload))).resolves.toEqual({ changedCount: 1 });

    await expect(expectSecondRunWritesNothing(() => asJobUnit(() => handler(payload)))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    const open = await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.id, status: ProviderSyncFindingStatus.OPEN }, select: { providerValue: true } });
    expect(open).toEqual([{ providerValue: '99' }]);
  });
});
