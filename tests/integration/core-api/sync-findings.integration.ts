import { refusedFieldOf } from '@poolmaster/contract/error-details';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { asTestLaidJob } from '../../support/in-memory-background-jobs';
import { executeFeedRun } from '../../support/fetch-then-write';
import type { AppDatabase } from '../../../packages/core-api/src/core/unit-of-work';
import { appClientOver } from '../../support/adapters-over';
/**
 * Sync findings (#1999) against real Postgres: one row per kind and subject however often the sync
 * raises it, what a raise does to a resolved or waived finding, the retention cleanup, the startup
 * webhook check, and the root admin's routes over them. No mocks.
 */
import { balldontlieTestProvider } from '../../support/balldontlie-provider-rows';
import { buildProviderMapping } from '../../factories';
import { whileTableRefuses } from '../refused-writes';
import { holdTransaction, waitUntilBlockedBy } from '../contest-lock';
import { testDomainEvents, testJobQueue } from '../../support/domain-events';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  JobStartedAs,
  BackgroundJobType,
  JobTrigger,
  LeaguePhase,
  ProviderCode,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingReason,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  ProviderSyncRunStatus,
  Sport,
  type ProviderSyncFindingRaise,
} from '@poolmaster/shared/domain';
import {
  ProviderSyncFindingCountsResponseSchema,
  ProviderSyncFindingResponseSchema,
  ProviderSyncFindingSlotChoiceListResponseSchema,
  SportLeagueOverviewListResponseSchema,
} from '@poolmaster/shared/dto';
import { zErrorEnvelope, zFindingsListResponse } from '@poolmaster/contract/sdk/schemas';
import type { IngestionJobRecord } from '../../../packages/core-api/src/modules/ingestion/core/event-feed-sync';
import { ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { syncRunOutcome } from '../../support/sync-run-payload';
import { ProviderRateLimitWatch } from '../../../packages/core-api/src/modules/ingestion/findings/provider-rate-limit-watch';
import { ProviderSyncFindingService } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { NightlyCleanupScheduler } from '../../../packages/core-api/src/core/nightly-cleanup';
import { heldHere } from '../../support/job-locks';
import { SyncFindingRetention } from '../../../packages/core-api/src/modules/ingestion/findings/sync-finding-retention';
import { indexCheck } from '../index-check';
import { FINDINGS_PAGE_READ_WHOLE } from '../../../packages/core-api/src/modules/ingestion/findings/findings-reads-whole';
import { asJobUnit, asWriteRoute, asWriteRouteCalls, cleanupTestData, createTestUser, eachCallAsWriteRoute, getApp, getAppPrisma, getPrisma, integrationBackgroundJobs, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, integrationOverrideOffers, integrationParticipantService, integrationOwners } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { nameSlotDefinitionFor } from '../../support/sync-slots';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { fixtureSeasonId, freshEventEdition } from '../../support/event-edition';
import { oneEventSlotId, testSlotIdIn } from '../../support/test-slots';
import { createSlottedEvent, createEventOnSlots } from '../../support/slotted-events';
import { fakeLogger } from '../../support/fake-logger';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { outsideUnitOfWork } from '../../../packages/core-api/src/core/unit-of-work';
import { syncedBy } from '../../support/selected-mapping';
import { providerRowsReading } from '../../support/provider-rows-reading';
import { emptySyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { JOB_UNIT_OF_WORK, TEST_TUNING } from '../../support/system-config';
import { syncFindingActionDefinitions, syncFindingKindDefinitions } from '../../support/sync-finding-definitions';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';
import { syncFindingsIn } from '../../support/findings-rows';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const NOW = new Date('2027-04-15T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

async function golfLeague(): Promise<{ id: string; name: string }> {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  return prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Findings Tour ${randomUUID().slice(0, 8)}` },
    select: { id: true, name: true },
  });
}

async function balldontlie() {
  return getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
}

function unmapped(sportLeagueId: string, providerId: string, externalId: string, severity: ProviderSyncFindingRaise['severity'] = ProviderSyncFindingSeverity.WARNING): ProviderSyncFindingRaise {
  return {
    kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT,
    severity,
    sportLeagueId,
    sportEventId: null,
    providerId,
    providerValue: externalId,
    providerValueName: null,
  };
}

describe('the sync findings table', () => {
  /** The repository, each status move run as a write route runs it (#3697). */
  const repository = () => eachCallAsWriteRoute(integrationOwners().ingestion.providerSyncFindings, [
    'escalateOpenOfLeagueValues', 'resolveOpenMovedSubjects', 'resolveOpenOfEventAtProvider', 'resolveOpenOfLeagueCompetitionValues', 'resolveOpenOfLeagueExceptParticipants', 'resolveOpenOfLeagueValues', 'resolveOpenOfLeagues', 'resolveOpenOfSeasonEventsExceptValues', 'resolveOpenOfSeasonValueExceptSlots',
  ]);

  it('keeps one row per kind and subject: a second raise counts the sighting and takes the new severity, and opens nothing new', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();

    const first = await repository().raise([unmapped(league.id, provider.id, 'g-1'), unmapped(league.id, provider.id, 'g-1')], NOW);
    const second = await repository().raise([unmapped(league.id, provider.id, 'g-1', ProviderSyncFindingSeverity.ERROR)], new Date(NOW.getTime() + 60_000));

    expect(first).toHaveLength(1);
    expect(second).toEqual([]);
    const rows = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seenCount: 2, severity: ProviderSyncFindingSeverity.ERROR, status: ProviderSyncFindingStatus.OPEN, firstSeenAt: NOW });
  });

  it('writes the follow-up jobs it is given in the raise\'s own transaction: both land, or, when the job fails after the finding is written, neither (#3060)', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const job = (key: string) => asTestLaidJob(() => testJobQueue().request(BackgroundJobType.RECHECK_REMINDERS, { of: 'ALL_CONTESTS' }, { dedupeKey: `raise-test:${key}` }));
    const jobsOf = (key: string) => getPrisma().backgroundJob.count({ where: { dedupeKey: `raise-test:${key}` } });

    await repository().raise([unmapped(league.id, provider.id, 'g-1')], NOW, [job('kept')]);
    // The finding is written first; its job, started by a user who is not there, fails after it.
    await expect(repository().raise([unmapped(league.id, provider.id, 'g-2')], NOW, [{ ...job('rolled-back'), start: { trigger: JobTrigger.ADMIN, startedByUserId: randomUUID() }, startedAs: JobStartedAs.FOLLOW_UP }])).rejects.toThrow();

    await expect(jobsOf('kept')).resolves.toBe(1);
    await expect(jobsOf('rolled-back')).resolves.toBe(0);
    await expect(getPrisma().providerSyncFinding.count({ where: { providerValue: 'g-2' } })).resolves.toBe(0);
  });

  it('stores why a finding was raised as its reason and count, writes a later raise\'s reason over it, and keeps it when a raise gives none', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const game = (why: Pick<ProviderSyncFindingRaise, 'reason' | 'reasonCount'>): ProviderSyncFindingRaise => ({
      ...unmapped(league.id, provider.id, 'old-g1'), kind: ProviderSyncFindingKind.REMAP_GAME_UNMATCHED, severity: ProviderSyncFindingSeverity.ERROR, ...why,
    });
    const reasonOf = async () => getPrisma().providerSyncFinding.findFirstOrThrow({ where: { sportLeagueId: league.id }, select: { reason: true, reasonCount: true, providerValueName: true } });

    await repository().raise([game({ reason: ProviderSyncFindingReason.GAME_AMBIGUOUS_ON_DAY, reasonCount: 2 })], NOW);
    const first = await reasonOf();
    await repository().raise([game({ reason: ProviderSyncFindingReason.GAME_NONE_ON_DAY, reasonCount: null })], new Date(NOW.getTime() + 60_000));
    const second = await reasonOf();
    await repository().raise([game({})], new Date(NOW.getTime() + 120_000));

    expect([first, second, await reasonOf()]).toEqual([
      { reason: ProviderSyncFindingReason.GAME_AMBIGUOUS_ON_DAY, reasonCount: 2, providerValueName: null },
      { reason: ProviderSyncFindingReason.GAME_NONE_ON_DAY, reasonCount: null, providerValueName: null },
      { reason: ProviderSyncFindingReason.GAME_NONE_ON_DAY, reasonCount: null, providerValueName: null },
    ]);
  });

  it('refuses a second row for a subject with no event or value, as the NULLS NOT DISTINCT unique index says', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const data = {
      kind: ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING,
      severity: ProviderSyncFindingSeverity.ERROR,
      sportLeagueId: league.id,
      providerId: provider.id,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
      statusChangedAt: NOW,
    };
    await getPrisma().providerSyncFinding.create({ data });

    await expect(getPrisma().providerSyncFinding.create({ data })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('opens a resolved finding again when the sync sees it again, and leaves a waived one waived', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const [resolved, waived] = await repository().raise([unmapped(league.id, provider.id, 'g-r'), unmapped(league.id, provider.id, 'g-w')], NOW);
    await getPrisma().providerSyncFinding.update({ where: { id: resolved.id }, data: { status: ProviderSyncFindingStatus.RESOLVED } });
    await getPrisma().providerSyncFinding.update({ where: { id: waived.id }, data: { status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'Amateur, never scored' } });

    const opened = await repository().raise([unmapped(league.id, provider.id, 'g-r'), unmapped(league.id, provider.id, 'g-w')], NOW);

    expect(opened.map((finding) => finding.id)).toEqual([resolved.id]);
    const statuses = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id }, select: { id: true, status: true, waiveNote: true } });
    expect(statuses).toEqual(expect.arrayContaining([
      { id: resolved.id, status: ProviderSyncFindingStatus.OPEN, waiveNote: null },
      { id: waived.id, status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'Amateur, never scored' },
    ]));
  });

  it('reads the open findings of each kind about its league\'s values in one read, leaving out a resolved one, another league\'s and another kind\'s, and none for no filters (#2375)', async () => {
    const league = await golfLeague();
    const other = await golfLeague();
    const provider = await balldontlie();
    const unplaced = (sportLeagueId: string, providerValue: string): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.GAMES_UNPLACED, severity: ProviderSyncFindingSeverity.INFO, sportLeagueId, sportEventId: null, providerId: provider.id, providerValue, providerValueName: null,
    });
    const conflict = (providerValue: string): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.GAME_PLACEMENT_CONFLICT, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: league.id, sportEventId: null, providerId: provider.id, providerValue, providerValueName: null,
    });
    const [season, , gameA, gameB, resolvedGame] = await repository().raise(
      [unplaced(league.id, '2027'), unplaced(other.id, '2027'), conflict('game-a'), conflict('game-b'), conflict('game-c'), unmapped(league.id, provider.id, 'game-a')],
      NOW,
    );
    await getPrisma().providerSyncFinding.update({ where: { id: resolvedGame.id }, data: { status: ProviderSyncFindingStatus.RESOLVED } });

    const found = await repository().findOpenOfLeagueValues([
      { kind: ProviderSyncFindingKind.GAMES_UNPLACED, sportLeagueId: league.id, providerValues: ['2027'] },
      { kind: ProviderSyncFindingKind.GAME_PLACEMENT_CONFLICT, sportLeagueId: league.id, providerValues: ['game-a', 'game-b', 'game-c'] },
    ]);

    expect(found.map((finding) => finding.id).sort()).toEqual([season.id, gameA.id, gameB.id].sort());
    await expect(repository().findOpenOfLeagueValues([])).resolves.toEqual([]);
  });

  it('[leaves-others] PrismaProviderSyncFindingRepository.resolveOpenOfEventAtProvider resolves one event\'s open finding of a kind, leaving the same kind on another event open', async () => {
    const prisma = getPrisma();
    const provider = await balldontlie();
    // One edition per event: a series has one event a year.
    const event = async (name: string) => createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name, slots: [{ startsAt: NOW }] });
    const [week1, week2] = [await event('Week 1'), await event('Week 2')];
    const { sportLeagueId } = week1;
    const noField = (sportEventId: string): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.NO_PROVIDER_PARTICIPANTS, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId, sportEventId, providerId: provider.id, providerValue: null, providerValueName: null,
    });
    await repository().raise([noField(week1.id), noField(week2.id)], NOW);

    const resolved = await repository().resolveOpenOfEventAtProvider({ kind: ProviderSyncFindingKind.NO_PROVIDER_PARTICIPANTS, sportLeagueId, sportEventId: week1.id, provider }, NOW);

    expect(resolved).toBe(1);
    const statuses = await prisma.providerSyncFinding.findMany({ where: { sportLeagueId, kind: ProviderSyncFindingKind.NO_PROVIDER_PARTICIPANTS }, select: { sportEventId: true, status: true } });
    expect(statuses).toEqual(expect.arrayContaining([
      { sportEventId: week1.id, status: ProviderSyncFindingStatus.RESOLVED },
      { sportEventId: week2.id, status: ProviderSyncFindingStatus.OPEN },
    ]));
  });

  it('[leaves-others] PrismaProviderSyncFindingRepository.resolveOpenOfLeagueCompetitionValues resolves the open unmapped-group findings of each competition and value named, leaving the same value of another competition and another value of the same competition open (#3398)', async () => {
    const prisma = getPrisma();
    const provider = await balldontlie();
    const league = await golfLeague();
    const phase = await prisma.sportLeaguePhase.create({ data: { sportLeagueId: league.id, phase: LeaguePhase.POSTSEASON, isSynced: true }, select: { id: true, phase: true } });
    const competition = (code: string, orderIndex: number) => prisma.sportLeagueCompetition.create({
      data: { sportLeagueId: league.id, sportLeaguePhaseId: phase.id, leaguePhase: phase.phase, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code, orderIndex },
      select: { id: true },
    });
    const [east, west] = [await competition('EAST_CUP', 101), await competition('WEST_CUP', 102)];
    const unmappedGroup = (sportLeagueCompetitionId: string, providerValue: string): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: league.id, sportEventId: null, providerId: provider.id, providerValue, providerValueName: null, sportLeagueCompetitionId,
    });
    await repository().raise([unmappedGroup(east.id, 'A'), unmappedGroup(west.id, 'A'), unmappedGroup(east.id, 'B')], NOW);

    const resolved = await repository().resolveOpenOfLeagueCompetitionValues({ kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED, sportLeagueId: league.id, providers: [provider], competitionValues: [{ sportLeagueCompetitionId: east.id, providerValue: 'A' }] }, NOW);

    expect(resolved).toBe(1);
    const statuses = await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.id }, select: { sportLeagueCompetitionId: true, providerValue: true, status: true } });
    expect(new Set(statuses.map((row) => [row.sportLeagueCompetitionId === east.id ? 'east' : 'west', row.providerValue, row.status].join(' ')))).toEqual(new Set([
      `east A ${ProviderSyncFindingStatus.RESOLVED}`,
      `west A ${ProviderSyncFindingStatus.OPEN}`,
      `east B ${ProviderSyncFindingStatus.OPEN}`,
    ]));
    await expect(repository().resolveOpenOfLeagueCompetitionValues({ kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED, sportLeagueId: league.id, providers: [provider], competitionValues: [] }, NOW)).resolves.toBe(0);
  });

  it('resolves a Season\'s open findings about its events but those still found, leaving another Season\'s of the same league open (#2431)', async () => {
    const prisma = getPrisma();
    const provider = await balldontlie();
    const league = await golfLeague();
    const event = async (championshipYear: number, name: string) => createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { championshipYear, sportLeagueId: league.id })), name, slots: [{ startsAt: NOW }] });
    const [dropped, back, nextYear] = [await event(2027, 'Dropped Open'), await event(2027, 'Back Open'), await event(2028, 'Next Open')];
    const unlisted = (sportEventId: string, providerValue: string): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: league.id, sportEventId, providerId: provider.id, providerValue, providerValueName: null,
    });
    await repository().raise([unlisted(dropped.id, 'dropped'), unlisted(back.id, 'back'), unlisted(nextYear.id, 'next')], NOW);
    const season2027 = await fixtureSeasonId(prisma, league.id, 2027);

    const resolved = await repository().resolveOpenOfSeasonEventsExceptValues({ kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED, sportLeagueId: league.id, sportLeagueSeasonId: season2027, provider, exceptProviderValues: ['dropped'] }, NOW);

    expect(resolved).toBe(1);
    const statuses = await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.id }, select: { providerValue: true, status: true }, orderBy: { providerValue: 'asc' } });
    expect(statuses).toEqual([
      { providerValue: 'back', status: ProviderSyncFindingStatus.RESOLVED },
      { providerValue: 'dropped', status: ProviderSyncFindingStatus.OPEN },
      { providerValue: 'next', status: ProviderSyncFindingStatus.OPEN },
    ]);
  });

  it('[leaves-others] PrismaProviderSyncFindingRepository.resolveOpenMovedSubjects closes a player\'s not-in-Game findings naming another team than the one raised now, an unmapped one included, and keeps the one naming that team and another player\'s open', async () => {
    const prisma = getPrisma();
    const provider = await balldontlie();
    const { id: sportEventId, sportLeagueId } = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Box Score Week', slots: [{ startsAt: NOW }] });
    const [chiefs, ravens] = await Promise.all(['Chiefs', 'Ravens'].map((name) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name, participantType: 'TEAM' }, select: { id: true } })));
    const notInGame = (player: string, participantId: string | null): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId, sportEventId,
      providerId: provider.id, providerValue: player, providerValueName: null, participantId,
    });
    // Player 33's line once named a team the league did not map, then the Ravens; it names the Chiefs now.
    await repository().raise([notInGame('33', null), notInGame('33', ravens.id), notInGame('33', chiefs.id), notInGame('44', null)], NOW);

    const resolved = await repository().resolveOpenMovedSubjects({
      kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME,
      sportLeagueId,
      provider,
      subjects: [{ sportEventId, providerValue: '33', participantId: chiefs.id }],
    }, NOW);

    expect(resolved).toBe(2);
    const rows = await prisma.providerSyncFinding.findMany({ where: { sportEventId }, select: { providerValue: true, participantId: true, status: true } });
    expect(rows).toEqual(expect.arrayContaining([
      { providerValue: '33', participantId: null, status: ProviderSyncFindingStatus.RESOLVED },
      { providerValue: '33', participantId: ravens.id, status: ProviderSyncFindingStatus.RESOLVED },
      { providerValue: '33', participantId: chiefs.id, status: ProviderSyncFindingStatus.OPEN },
      { providerValue: '44', participantId: null, status: ProviderSyncFindingStatus.OPEN },
    ]));

    // A line that now names no mapped team closes the one naming a team, and keeps its own.
    await expect(repository().resolveOpenMovedSubjects({
      kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME,
      sportLeagueId,
      provider,
      subjects: [{ sportEventId, providerValue: '44', participantId: null }],
    }, NOW)).resolves.toBe(0);
    // No subjects resolve nothing, without a statement.
    await expect(repository().resolveOpenMovedSubjects({ kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME, sportLeagueId, provider, subjects: [] }, NOW)).resolves.toBe(0);
  });

  it('[leaves-others] PrismaProviderSyncFindingRepository.escalateOpenOfLeagueValues turns only the league\'s open findings about the values given to a new severity, counting the sighting, and leaves a resolved one resolved and a new subject unraised', async () => {
    const prisma = getPrisma();
    const provider = await balldontlie();
    const { sportLeagueId } = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Edition', slots: [{ startsAt: NOW }] });
    const unlisted = (providerValue: string): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED, severity: ProviderSyncFindingSeverity.INFO, sportLeagueId, sportEventId: null, providerId: provider.id, providerValue, providerValueName: providerValue,
    });
    await repository().raise([unlisted('players'), unlisted('memorial'), unlisted('masters')], NOW);
    await repository().resolveOpenOfLeagueValues({ kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED, sportLeagueId, providers: [provider], providerValues: ['masters'] }, NOW);
    const later = new Date(NOW.getTime() + 60_000);

    const escalated = await repository().escalateOpenOfLeagueValues(
      { kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED, sportLeagueId, provider, providerValues: ['players', 'masters', 'never-raised'] },
      ProviderSyncFindingSeverity.WARNING,
      later,
    );

    expect(escalated).toBe(1);
    const rows = await prisma.providerSyncFinding.findMany({
      where: { sportLeagueId, kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED },
      select: { providerValue: true, severity: true, status: true, seenCount: true, lastSeenAt: true },
      orderBy: { providerValue: 'asc' },
    });
    expect(rows).toEqual([
      { providerValue: 'masters', severity: ProviderSyncFindingSeverity.INFO, status: ProviderSyncFindingStatus.RESOLVED, seenCount: 1, lastSeenAt: NOW },
      { providerValue: 'memorial', severity: ProviderSyncFindingSeverity.INFO, status: ProviderSyncFindingStatus.OPEN, seenCount: 1, lastSeenAt: NOW },
      { providerValue: 'players', severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.OPEN, seenCount: 2, lastSeenAt: later },
    ]);
  });

  it('keeps two slot findings on two slots of one event as two rows, each resolved on its own, and one row per slot when raised again', async () => {
    const prisma = getPrisma();
    const edition = await freshEventEdition(prisma);
    const [first, second] = [await testSlotIdIn(prisma, edition.sportLeagueId, edition.sportLeagueSeasonId, NOW), await testSlotIdIn(prisma, edition.sportLeagueId, edition.sportLeagueSeasonId, NOW)];
    const event = await createEventOnSlots(prisma, { ...edition, name: 'Two Slots', seasonSlotIds: [first, second] });
    const changed = (seasonSlotId: string): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: event.sportLeagueId, sportEventId: event.id,
      providerId: null, providerValue: null, providerValueName: null, seasonSlotId,
    });
    const [firstFinding] = await repository().raise([changed(first), changed(second)], NOW);

    await prisma.providerSyncFinding.update({ where: { id: firstFinding.id }, data: { status: ProviderSyncFindingStatus.RESOLVED } });
    await repository().raise([changed(second)], NOW);

    const rows = await prisma.providerSyncFinding.findMany({ where: { sportEventId: event.id }, select: { seasonSlotId: true, status: true, seenCount: true } });
    expect(rows).toEqual(expect.arrayContaining([
      { seasonSlotId: first, status: ProviderSyncFindingStatus.RESOLVED, seenCount: 1 },
      { seasonSlotId: second, status: ProviderSyncFindingStatus.OPEN, seenCount: 2 },
    ]));
    expect(rows).toHaveLength(2);
  });

  it('[leaves-others] PrismaProviderSyncFindingRepository.resolveOpenOfSeasonValueExceptSlots keeps one unnamed-event finding per Season slot of a slate, and resolves the slate\'s others but the slots still unnamed (#2442)', async () => {
    const prisma = getPrisma();
    const provider = await balldontlie();
    const edition = await freshEventEdition(prisma);
    const [stillUnnamed, namedNow] = [await testSlotIdIn(prisma, edition.sportLeagueId, edition.sportLeagueSeasonId, NOW), await testSlotIdIn(prisma, edition.sportLeagueId, edition.sportLeagueSeasonId, NOW)];
    const event = await createEventOnSlots(prisma, { ...edition, name: 'Slot Holder', seasonSlotIds: [stillUnnamed, namedNow] });
    const unnamed = (seasonSlotId: string): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.EVENT_NAME_MISSING, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: event.sportLeagueId, sportEventId: null,
      providerId: provider.id, providerValue: '2026', providerValueName: null, seasonSlotId,
    });
    await repository().raise([unnamed(stillUnnamed), unnamed(namedNow)], NOW);

    const resolved = await repository().resolveOpenOfSeasonValueExceptSlots({ kind: ProviderSyncFindingKind.EVENT_NAME_MISSING, sportLeagueId: event.sportLeagueId, provider, providerValue: '2026', exceptSeasonSlotIds: [stillUnnamed] }, NOW);

    expect(resolved).toBe(1);
    const rows = await prisma.providerSyncFinding.findMany({ where: { kind: ProviderSyncFindingKind.EVENT_NAME_MISSING }, select: { seasonSlotId: true, status: true } });
    expect(rows).toEqual(expect.arrayContaining([
      { seasonSlotId: stillUnnamed, status: ProviderSyncFindingStatus.OPEN },
      { seasonSlotId: namedNow, status: ProviderSyncFindingStatus.RESOLVED },
    ]));
    expect(rows).toHaveLength(2);
  });

  it('raises a rating finding naming its team as its participant, and resolves every team\'s but those a check still finds', async () => {
    const prisma = getPrisma();
    const league = await golfLeague();
    const [kept, cleared] = await Promise.all(['Kept Team', 'Cleared Team'].map((name) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name, participantType: 'TEAM' }, select: { id: true } })));
    const missing = (participantId: string): ProviderSyncFindingRaise => ({
      kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: league.id, sportEventId: null,
      providerId: null, providerValue: null, providerValueName: null, participantId,
    });
    await repository().raise([missing(kept.id), missing(cleared.id)], NOW);

    const resolved = await repository().resolveOpenOfLeagueExceptParticipants({ kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, sportLeagueId: league.id, exceptParticipantIds: [kept.id] }, NOW);

    expect(resolved).toBe(1);
    const rows = await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.id }, select: { participantId: true, providerValue: true, status: true } });
    expect(rows).toEqual(expect.arrayContaining([
      { participantId: kept.id, providerValue: null, status: ProviderSyncFindingStatus.OPEN },
      { participantId: cleared.id, providerValue: null, status: ProviderSyncFindingStatus.RESOLVED },
    ]));
    // The Findings page's whole read, run under its route's own declaration (#2825).
    const found = (await indexCheck.readingWholeAs(FINDINGS_PAGE_READ_WHOLE, () => repository().findAll())).find((finding) => finding.participant?.id === kept.id);
    expect(found?.participant).toEqual({ id: kept.id, name: 'Kept Team' });
  });

  it('[leaves-others] PrismaProviderSyncFindingRepository.resolveOpenOfLeagues resolves the OPEN findings of the kind of any of several sport leagues in one statement, leaving another league\'s and another kind\'s open', async () => {
    const prisma = getPrisma();
    const [first, second, other] = [await golfLeague(), await golfLeague(), await golfLeague()];
    const waiting = (sportLeagueId: string, kind: ProviderSyncFindingKind = ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST): ProviderSyncFindingRaise => ({
      kind, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId, sportEventId: null, providerId: null, providerValue: null, providerValueName: null,
    });
    await repository().raise([waiting(first.id), waiting(second.id), waiting(other.id), waiting(first.id, ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING)], NOW);

    const resolved = await repository().resolveOpenOfLeagues({ kind: ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST, sportLeagueIds: [first.id, second.id] }, NOW);

    expect(resolved).toBe(2);
    const rows = await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: { in: [first.id, second.id, other.id] } }, select: { sportLeagueId: true, kind: true, status: true } });
    expect(rows).toEqual(expect.arrayContaining([
      { sportLeagueId: first.id, kind: ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST, status: ProviderSyncFindingStatus.RESOLVED },
      { sportLeagueId: second.id, kind: ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST, status: ProviderSyncFindingStatus.RESOLVED },
      { sportLeagueId: other.id, kind: ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST, status: ProviderSyncFindingStatus.OPEN },
      { sportLeagueId: first.id, kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, status: ProviderSyncFindingStatus.OPEN },
    ]));
    expect(rows).toHaveLength(4);
  });

  it('refuses, in the database, a finding naming a team or a Season slot of another league than its own', async () => {
    const prisma = getPrisma();
    const [own, other] = [await golfLeague(), await golfLeague()];
    const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: other.id, name: 'Other League Team', participantType: 'TEAM' }, select: { id: true } });
    const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Other League Slot', slots: [{ startsAt: NOW }], isTestData: true });
    const slot = await oneEventSlotId(prisma, event.id);
    const data = { severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: own.id, firstSeenAt: NOW, lastSeenAt: NOW, statusChangedAt: NOW };

    await expect(prisma.providerSyncFinding.create({ data: { ...data, kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, participantId: team.id } })).rejects.toThrow(/provider_sync_findings_participant_id_fkey/);
    await expect(prisma.providerSyncFinding.create({ data: { ...data, kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED, seasonSlotId: slot } })).rejects.toThrow(/provider_sync_findings_season_slot_id_fkey/);
  });

  it('counts the open findings about no override of the severities asked per sport league, leaving out a resolved or waived one, another severity and a league with none of them', async () => {
    const [league, otherLeague, infoOnlyLeague] = [await golfLeague(), await golfLeague(), await golfLeague()];
    const provider = await balldontlie();
    const { ERROR, WARNING, INFO } = ProviderSyncFindingSeverity;
    await repository().raise([
      unmapped(league.id, provider.id, 'g-error', ERROR),
      unmapped(league.id, provider.id, 'g-warning', WARNING),
      unmapped(otherLeague.id, provider.id, 'g-warning', WARNING),
      unmapped(league.id, provider.id, 'g-info', INFO),
      unmapped(infoOnlyLeague.id, provider.id, 'g-info', INFO),
    ], NOW);
    const [resolved] = await repository().raise([unmapped(league.id, provider.id, 'g-resolved', ERROR)], NOW);
    const [waived] = await repository().raise([unmapped(otherLeague.id, provider.id, 'g-waived', WARNING)], NOW);
    await getPrisma().providerSyncFinding.update({ where: { id: resolved.id }, data: { status: ProviderSyncFindingStatus.RESOLVED } });
    await getPrisma().providerSyncFinding.update({ where: { id: waived.id }, data: { status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'expected' } });
    const ours = new Set([league.id, otherLeague.id, infoOnlyLeague.id]);
    const countsOf = async (severities: ProviderSyncFindingSeverity[]) => (await repository().countOpenNotAboutOverridesByLeague(severities)).filter((entry) => ours.has(entry.sportLeagueId));

    expect(await countsOf([ERROR, WARNING])).toEqual(expect.arrayContaining([{ sportLeagueId: league.id, count: 2 }, { sportLeagueId: otherLeague.id, count: 1 }]));
    expect(await countsOf([ERROR, WARNING])).toHaveLength(2);
    expect(await countsOf([INFO])).toEqual(expect.arrayContaining([{ sportLeagueId: league.id, count: 1 }, { sportLeagueId: infoOnlyLeague.id, count: 1 }]));
    expect(await countsOf([INFO])).toHaveLength(2);
  });

  it('refuses a waived finding with no note, as its check constraint says', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const [finding] = await repository().raise([unmapped(league.id, provider.id, 'g-1')], NOW);

    await expect(getPrisma().providerSyncFinding.update({ where: { id: finding.id }, data: { status: ProviderSyncFindingStatus.WAIVED, waiveNote: '  ' } }))
      .rejects.toThrow(/provider_sync_findings_waive_note_required/);
  });

  it('[leaves-others] PrismaProviderSyncFindingRepository.deleteResolvedBatchBefore: the nightly cleanup deletes findings resolved over 90 days ago, and keeps newer resolved, open and waived ones however old', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const old = new Date(NOW.getTime() - 91 * DAY_MS);
    const raised = await repository().raise(['old-resolved', 'new-resolved', 'old-open', 'old-waived'].map((id) => unmapped(league.id, provider.id, id)), old);
    const [oldResolved, newResolved, oldOpen, oldWaived] = raised;
    await getPrisma().providerSyncFinding.update({ where: { id: oldResolved.id }, data: { status: ProviderSyncFindingStatus.RESOLVED, statusChangedAt: old } });
    await getPrisma().providerSyncFinding.update({ where: { id: newResolved.id }, data: { status: ProviderSyncFindingStatus.RESOLVED, statusChangedAt: new Date(NOW.getTime() - DAY_MS) } });
    await getPrisma().providerSyncFinding.update({ where: { id: oldWaived.id }, data: { status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'Known', statusChangedAt: old } });

    // Through its starter, the nightly clean-up, whose deletes commit batch by batch (#3697).
    await new NightlyCleanupScheduler({ tickMs: TEST_TUNING.checkEvery.housekeepingMs, steps: [new SyncFindingRetention(repository(), TEST_TUNING.kept.resolvedFindingsDays, TEST_TUNING.size.deleteBatch)], jobLock: heldHere(), now: () => NOW }).run(NOW);

    const kept = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id }, select: { id: true } });
    expect(kept.map((row) => row.id).sort()).toEqual([newResolved.id, oldOpen.id, oldWaived.id].sort());
  });
});

/**
 * The app's client with one interruption: on the first raise only, another writer adds `conflict`
 * between the raise's read and its insert, as a second sync task can.
 */
function clientRacedOnce(conflict: () => Promise<unknown>): AppDatabase {
  const prisma = getPrisma();
  let raced = false;
  return appClientOver(new Proxy(prisma, {
    get(target, property, receiver) {
      if (property !== '$transaction') return Reflect.get(target, property, receiver) as unknown;
      return (run: (tx: Prisma.TransactionClient) => Promise<unknown>) => target.$transaction((tx) => run(new Proxy(tx, {
        get(txTarget, txProperty, txReceiver) {
          if (txProperty !== 'providerSyncFinding') return Reflect.get(txTarget, txProperty, txReceiver) as unknown;
          return new Proxy(txTarget.providerSyncFinding, {
            get(table, method, tableReceiver) {
              const original = Reflect.get(table, method, tableReceiver) as unknown;
              if (method !== 'createManyAndReturn' || raced || typeof original !== 'function') return original;
              return async (...args: unknown[]) => {
                raced = true;
                await conflict();
                return (original as (...callArgs: unknown[]) => Promise<unknown>).apply(table, args);
              };
            },
          });
        },
      })));
    },
  }));
}

describe('the sync findings table, edge cases', () => {
  it('tries a raise once more when another writer adds the same subject first, and counts the sighting on that row', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const racer = clientRacedOnce(() => outsideUnitOfWork(() => integrationOwners().ingestion.providerSyncFindings.raise([unmapped(league.id, provider.id, 'g-race')], NOW)));

    const opened = await integrationOwners(racer).ingestion.providerSyncFindings.raise([unmapped(league.id, provider.id, 'g-race')], NOW);

    expect(opened).toEqual([]);
    const rows = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id } });
    expect(rows).toEqual([expect.objectContaining({ providerValue: 'g-race', seenCount: 2, status: ProviderSyncFindingStatus.OPEN })]);
  });

  it('passes on a failure that is not a duplicate subject, without trying again', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const racer = clientRacedOnce(() => Promise.reject(new Error('connection reset')));

    await expect(integrationOwners(racer).ingestion.providerSyncFindings.raise([unmapped(league.id, provider.id, 'g-x')], NOW)).rejects.toThrow('connection reset');
    await expect(getPrisma().providerSyncFinding.count({ where: { sportLeagueId: league.id } })).resolves.toBe(0);
  });

  it('raises nothing for no findings, and deletes nothing when no finding is old enough', async () => {
    const repository = eachCallAsWriteRoute(integrationOwners().ingestion.providerSyncFindings, ['setStatus']);

    await expect(repository.raise([], NOW)).resolves.toEqual([]);
    await expect(repository.deleteResolvedBatchBefore(NOW, 10)).resolves.toBe(0);
  });

  it('answers null for a status change on a finding that is gone, and passes on any other failure', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const repository = eachCallAsWriteRoute(integrationOwners().ingestion.providerSyncFindings, ['setStatus']);
    const [finding] = await repository.raise([unmapped(league.id, provider.id, 'g-1')], NOW);
    const change = { from: ProviderSyncFindingStatus.OPEN, status: ProviderSyncFindingStatus.RESOLVED, waiveNote: null, changedAt: NOW };

    await expect(repository.setStatus(randomUUID(), { ...change, changedByUserId: (await createTestUser({ isRootAdmin: true })).user.id })).resolves.toBeNull();
    // An admin with no account is a foreign key failure, not a missing finding.
    await expect(repository.setStatus(finding.id, { ...change, changedByUserId: randomUUID() })).rejects.toMatchObject({ code: 'P2003' });
  });

  it('waits for a sync\'s resolve still in flight on the finding, then moves nothing from the OPEN the admin saw and answers null (#3022)', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const repository = eachCallAsWriteRoute(integrationOwners().ingestion.providerSyncFindings, ['setStatus']);
    const [finding] = await repository.raise([unmapped(league.id, provider.id, 'g-in-flight')], NOW);
    const admin = await createTestUser({ isRootAdmin: true });
    // The sync's resolve, written and not yet committed.
    const sync = holdTransaction(getPrisma(), (tx) => tx.providerSyncFinding.update({ where: { id: finding.id }, data: { status: ProviderSyncFindingStatus.RESOLVED } }));
    const holderPid = await sync.ready;

    const waiving = repository.setStatus(finding.id, { from: ProviderSyncFindingStatus.OPEN, status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'Never scores', changedAt: NOW, changedByUserId: admin.user.id });
    await waitUntilBlockedBy(getPrisma(), holderPid);
    await sync.release();

    await expect(waiving).resolves.toBeNull();
    await expect(getPrisma().providerSyncFinding.findUniqueOrThrow({ where: { id: finding.id } })).resolves.toMatchObject({ status: ProviderSyncFindingStatus.RESOLVED, waiveNote: null });
  });

  it('answers as reopened only the findings its guarded write reopened: one an admin waived while the raise was under way stays WAIVED and is not answered', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const repository = integrationOwners().ingestion.providerSyncFindings;
    const [waived, reopened] = await repository.raise([unmapped(league.id, provider.id, 'g-waived'), unmapped(league.id, provider.id, 'g-reopened')], NOW);
    await getPrisma().providerSyncFinding.updateMany({ where: { id: { in: [waived.id, reopened.id] } }, data: { status: ProviderSyncFindingStatus.RESOLVED } });
    // An admin's waive of the first, written and not yet committed, as the sync sees both again.
    const admin = holdTransaction(getPrisma(), (tx) => tx.providerSyncFinding.update({ where: { id: waived.id }, data: { status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'Never scores' } }));
    const holderPid = await admin.ready;

    const raising = repository.raise([unmapped(league.id, provider.id, 'g-waived'), unmapped(league.id, provider.id, 'g-reopened')], NOW);
    await waitUntilBlockedBy(getPrisma(), holderPid);
    await admin.release();

    await expect(raising).resolves.toEqual([expect.objectContaining({ id: reopened.id })]);
    await expect(getPrisma().providerSyncFinding.findUniqueOrThrow({ where: { id: waived.id } })).resolves.toMatchObject({ status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'Never scores' });
    await expect(getPrisma().providerSyncFinding.findUniqueOrThrow({ where: { id: reopened.id } })).resolves.toMatchObject({ status: ProviderSyncFindingStatus.OPEN });
  });

  it('PrismaProviderSyncFindingRepository.setStatus [leaves-others]: moves a finding from the status the admin saw, and leaves one the sync moved since as the sync left it, answering null (#3022)', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const repository = eachCallAsWriteRoute(integrationOwners().ingestion.providerSyncFindings, ['setStatus']);
    const [seen, movedSince] = await repository.raise([unmapped(league.id, provider.id, 'g-seen'), unmapped(league.id, provider.id, 'g-moved')], NOW);
    const admin = await createTestUser({ isRootAdmin: true });
    // The sync resolves the second after the admin read it OPEN.
    await getPrisma().providerSyncFinding.update({ where: { id: movedSince.id }, data: { status: ProviderSyncFindingStatus.RESOLVED } });
    const waive = { from: ProviderSyncFindingStatus.OPEN, status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'Never scores', changedAt: NOW, changedByUserId: admin.user.id };

    await expect(repository.setStatus(seen.id, waive)).resolves.toMatchObject({ id: seen.id, status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'Never scores' });
    await expect(repository.setStatus(movedSince.id, waive)).resolves.toBeNull();
    await expect(getPrisma().providerSyncFinding.findUniqueOrThrow({ where: { id: movedSince.id } })).resolves.toMatchObject({ status: ProviderSyncFindingStatus.RESOLVED, waiveNote: null, statusChangedByUserId: null });
  });
});

describe('the startup webhook check', () => {
  it('raises an ERROR on each league a Provider syncs while its webhooks are on without a secret, and resolves them once the secret is set', async () => {
    const league = await golfLeague();
    await syncLeagueTo(getPrisma(), league.id, 'pga');
    const provider = await balldontlie();
    const synced = await getPrisma().sportLeague.findMany({ where: { id: league.id }, select: { id: true } });
    const service = new ProviderSyncFindingService({
      kindDefinitions: syncFindingKindDefinitions,
      actionDefinitions: syncFindingActionDefinitions,
      jobs: testJobQueue(),
      ownRequestJobs: testJobQueue().as(JobStartedAs.OWN_REQUEST),
      domainEvents: testDomainEvents(),
      repository: integrationOwners().ingestion.providerSyncFindings,
      offers: integrationOverrideOffers(getAppPrisma()),
      queuedJobs: integrationAdapters(getAppPrisma()).backgroundJobs,
      providers: providerRowsReading([balldontlieTestProvider({ id: provider.id, leagues: [] })]),
      participants: integrationParticipantService(getAppPrisma(), testDomainEvents()),
      slotDefinitions: integrationAdapters().slotDefinitions,
      slotNamePatterns: integrationAdapters().providerDefinitionMappings,
      slotRevisions: integrationAdapters().slotStatuses,
      now: () => NOW,
    });
    const syncedLeagues = synced.map(({ id }) => ({ id, syncProviders: syncedBy(buildProviderMapping({ providerCode: ProviderCode.BALLDONTLIE })) }));

    await asJobUnit(() => service.checkWebhookSecrets({ syncedLeagues, isMissingSecret: () => true }));
    const raised = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id } });
    await asJobUnit(() => service.checkWebhookSecrets({ syncedLeagues, isMissingSecret: () => false }));
    const after = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id } });

    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING, severity: ProviderSyncFindingSeverity.ERROR, providerId: provider.id, status: ProviderSyncFindingStatus.OPEN })]);
    expect(after.map((row) => row.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });
});

describe('the startup webhook check, a league dropped from the synced set', () => {
  it('resolves the missing webhook secret finding of a league the Provider no longer syncs on the next check, while the leagues it still syncs keep theirs', async () => {
    const kept = await golfLeague();
    const dropped = await golfLeague();
    await syncLeagueTo(getPrisma(), kept.id, 'pga');
    await syncLeagueTo(getPrisma(), dropped.id, 'pga');
    const provider = await balldontlie();
    const service = new ProviderSyncFindingService({
      kindDefinitions: syncFindingKindDefinitions,
      actionDefinitions: syncFindingActionDefinitions,
      jobs: testJobQueue(),
      ownRequestJobs: testJobQueue().as(JobStartedAs.OWN_REQUEST),
      domainEvents: testDomainEvents(),
      repository: integrationOwners().ingestion.providerSyncFindings,
      offers: integrationOverrideOffers(getAppPrisma()),
      queuedJobs: integrationAdapters(getAppPrisma()).backgroundJobs,
      providers: providerRowsReading([balldontlieTestProvider({ id: provider.id, leagues: [] })]),
      participants: integrationParticipantService(getAppPrisma(), testDomainEvents()),
      slotDefinitions: integrationAdapters().slotDefinitions,
      slotNamePatterns: integrationAdapters().providerDefinitionMappings,
      slotRevisions: integrationAdapters().slotStatuses,
      now: () => NOW,
    });
    const synced = (ids: string[]) => ids.map((id) => ({ id, syncProviders: syncedBy(buildProviderMapping({ providerCode: ProviderCode.BALLDONTLIE })) }));

    await asJobUnit(() => service.checkWebhookSecrets({ syncedLeagues: synced([kept.id, dropped.id]), isMissingSecret: () => true }));
    await asJobUnit(() => service.checkWebhookSecrets({ syncedLeagues: synced([kept.id]), isMissingSecret: () => true }));
    const rows = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: { in: [kept.id, dropped.id] } }, select: { sportLeagueId: true, status: true } });

    expect(Object.fromEntries(rows.map((row) => [row.sportLeagueId, row.status]))).toEqual({
      [kept.id]: ProviderSyncFindingStatus.OPEN,
      [dropped.id]: ProviderSyncFindingStatus.RESOLVED,
    });
  });
});

describe('the rate-limit finding', () => {
  it('raises a WARNING on a league a rate-limiting Provider syncs, escalates it to ERROR at the league\'s quiet threshold on the same row, and resolves it at the Provider\'s next answer, each write in a unit of work of its own over the app\'s client, logging no failure (#3683)', async () => {
    const league = await golfLeague();
    await syncLeagueTo(getPrisma(), league.id, 'pga');
    const provider = await balldontlie();
    // The tests' app client refuses a write outside a unit of work, as the server's does, so a
    // watch that wrote with none open fails here (#3683).
    const app = getAppPrisma();
    const providers = integrationOwners(app).ingestion.providerSettings;
    const logger = fakeLogger();
    const pgaQuietMinutes = (await providers.findByCode(ProviderCode.BALLDONTLIE))?.leagues.find((each) => each.code === 'pga')?.quietAfterMinutes ?? 0;
    let clock = NOW.getTime();
    const watch = new ProviderRateLimitWatch({
      recheckMs: TEST_TUNING.checkEvery.fastMs,
      findings: new ProviderSyncFindingService({
        kindDefinitions: syncFindingKindDefinitions,
        actionDefinitions: syncFindingActionDefinitions,
        jobs: testJobQueue(),
        ownRequestJobs: testJobQueue().as(JobStartedAs.OWN_REQUEST),
        domainEvents: testDomainEvents(),
        repository: integrationOwners(app).ingestion.providerSyncFindings,
        offers: integrationOverrideOffers(app),
        queuedJobs: integrationAdapters(app).backgroundJobs,
        providers,
        participants: integrationParticipantService(app, testDomainEvents()),
        slotDefinitions: integrationAdapters(app).slotDefinitions,
        slotNamePatterns: integrationAdapters(app).providerDefinitionMappings,
        slotRevisions: integrationAdapters(app).slotStatuses,
        now: () => new Date(clock),
      }),
      providers,
      syncedLeagues: async () => (await integrationAdapters(app).sportLeagueSyncs.findEventSynced()).filter((each) => each.id === league.id),
      unitOfWork: new PrismaUnitOfWork(app, JOB_UNIT_OF_WORK),
      now: () => new Date(clock),
      logger,
    });
    const observer = watch.observerFor(ProviderCode.BALLDONTLIE);
    const findings = () => getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id } });
    const at = async (minutes: number, ending: 'refused' | 'answered') => {
      clock = NOW.getTime() + minutes * 60_000;
      observer[ending]();
      await watch.settled();
    };

    await at(0, 'answered');
    await at(1, 'refused');
    await at(16, 'refused');
    const warned = await findings();
    await at(1 + pgaQuietMinutes, 'refused');
    const escalated = await findings();
    await at(2 + pgaQuietMinutes, 'answered');
    const after = await findings();

    expect(pgaQuietMinutes).toBeGreaterThan(15);
    expect(warned).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.PROVIDER_RATE_LIMITED, severity: ProviderSyncFindingSeverity.WARNING, providerId: provider.id, status: ProviderSyncFindingStatus.OPEN })]);
    expect(escalated).toEqual([expect.objectContaining({ id: warned[0]?.id, severity: ProviderSyncFindingSeverity.ERROR, status: ProviderSyncFindingStatus.OPEN })]);
    expect(after).toEqual([expect.objectContaining({ id: warned[0]?.id, status: ProviderSyncFindingStatus.RESOLVED })]);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe('the sync findings routes (contract)', () => {
  async function seedUnmappedFinding() {
    const league = await golfLeague();
    const provider = await balldontlie();
    const [finding] = await integrationOwners().ingestion.providerSyncFindings.raise([{ ...unmapped(league.id, provider.id, `golfer-${randomUUID().slice(0, 6)}`), providerValueName: 'Avery Hart' }], NOW);
    return { league, provider, findingId: finding.id };
  }

  it('lists a finding with its league, Provider and offered actions, and answers one by id; an unknown id is 404 SYNC_FINDING_NOT_FOUND and a member is refused', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser({});
    const { league, provider, findingId } = await seedUnmappedFinding();

    const listRes = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings', headers: rootAdmin.headers });
    const oneRes = await getApp().inject({ method: 'GET', url: `/api/v1/ingestion/sync-findings/${findingId}`, headers: rootAdmin.headers });
    const missingRes = await getApp().inject({ method: 'GET', url: `/api/v1/ingestion/sync-findings/${randomUUID()}`, headers: rootAdmin.headers });
    const memberRes = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings', headers: member.headers });

    expect(listRes.statusCode).toBe(200);
    const listed = syncFindingsIn(zFindingsListResponse.parse(listRes.json())).find((finding) => finding.id === findingId);
    expect(listed).toMatchObject({
      kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT,
      status: ProviderSyncFindingStatus.OPEN,
      sportLeague: { id: league.id, name: league.name, sport: Sport.GOLF },
      provider: { id: provider.id, name: provider.name },
      providerValueName: 'Avery Hart',
      statusChangedBy: null,
      actions: [ProviderSyncFindingAction.MAP_PARTICIPANT, ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE],
    });
    expect(ProviderSyncFindingResponseSchema.parse(oneRes.json()).finding).toEqual(listed);
    expect(missingRes.statusCode).toBe(404);
    expect(zErrorEnvelope.parse(missingRes.json()).error.code).toBe('SYNC_FINDING_NOT_FOUND');
    expect(memberRes.statusCode).toBe(403);
  });

  it('counts the open findings that need an action across every league and per league, an error and a warning but not an information-only, a resolved or a waived one, gives each league that count as its Sports Issues number, marks each listed finding so and lists errors first; a member is refused', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser({});
    const league = await golfLeague();
    const otherLeague = await golfLeague();
    const provider = await balldontlie();
    const repository = eachCallAsWriteRoute(integrationOwners().ingestion.providerSyncFindings, ['setStatus']);
    // Raised oldest first, so most-recently-seen order alone would list the information-only one first.
    const [error] = await repository.raise([unmapped(league.id, provider.id, 'golfer-error', ProviderSyncFindingSeverity.ERROR)], new Date(NOW.getTime() - 2 * DAY_MS));
    const [warning] = await repository.raise([unmapped(otherLeague.id, provider.id, 'golfer-warning', ProviderSyncFindingSeverity.WARNING)], new Date(NOW.getTime() - DAY_MS));
    const [info, resolved, waived] = await repository.raise([
      unmapped(league.id, provider.id, 'golfer-info', ProviderSyncFindingSeverity.INFO),
      unmapped(league.id, provider.id, 'golfer-resolved', ProviderSyncFindingSeverity.ERROR),
      unmapped(league.id, provider.id, 'golfer-waived', ProviderSyncFindingSeverity.WARNING),
    ], NOW);
    await repository.setStatus(resolved.id, { from: ProviderSyncFindingStatus.OPEN, status: ProviderSyncFindingStatus.RESOLVED, waiveNote: null, changedAt: NOW, changedByUserId: rootAdmin.user.id });
    await repository.setStatus(waived.id, { from: ProviderSyncFindingStatus.OPEN, status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'Never scores', changedAt: NOW, changedByUserId: rootAdmin.user.id });

    const countRes = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/sync-findings/counts', headers: rootAdmin.headers });
    const listRes = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings', headers: rootAdmin.headers });
    const memberRes = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/sync-findings/counts', headers: member.headers });
    const overviewRes = await getApp().inject({ method: 'GET', url: '/api/v1/sport-leagues/overview', headers: rootAdmin.headers });

    expect(countRes.statusCode).toBe(200);
    expect(ProviderSyncFindingCountsResponseSchema.parse(countRes.json())).toEqual({
      needsAction: 2,
      sportLeagues: [{ sportLeagueId: league.id, count: 1 }, { sportLeagueId: otherLeague.id, count: 1 }].sort((a, b) => a.sportLeagueId.localeCompare(b.sportLeagueId)),
      withoutSportLeague: 0,
    });
    // The Sports page's Issues number is the same read's entry for its league (#3303): never counted apart.
    const issueCounts = new Map(SportLeagueOverviewListResponseSchema.parse(overviewRes.json()).sportLeagues.map((row) => [row.id, row.issueCount]));
    expect([issueCounts.get(league.id), issueCounts.get(otherLeague.id)]).toEqual([1, 1]);
    const listed = syncFindingsIn(zFindingsListResponse.parse(listRes.json()));
    const needsAction = new Map(listed.map((finding) => [finding.id, finding.needsAction]));
    expect(Object.fromEntries([error, warning, info, resolved, waived].map((finding) => [finding.id, needsAction.get(finding.id)]))).toEqual({
      [error.id]: true, [warning.id]: true, [info.id]: false, [resolved.id]: false, [waived.id]: false,
    });
    // The menu's count and the list's flags are one rule: the count is the list's needsAction rows, whatever else the table holds.
    expect(listed.filter((finding) => finding.needsAction)).toHaveLength(ProviderSyncFindingCountsResponseSchema.parse(countRes.json()).needsAction);
    expect(listed.filter((finding) => [error.id, warning.id, info.id].includes(finding.id)).map((finding) => finding.severity)).toEqual([
      ProviderSyncFindingSeverity.ERROR, ProviderSyncFindingSeverity.WARNING, ProviderSyncFindingSeverity.INFO,
    ]);
    expect(memberRes.statusCode).toBe(403);
  });

  it('waives only with a note, names the admin who did, offers only Reopen after, and refuses an action not offered with 409', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true, firstName: 'Robin', lastName: 'Admin' });
    const { findingId } = await seedUnmappedFinding();
    const post = (payload: Record<string, unknown>) => getApp().inject({ method: 'POST', url: `/api/v1/ingestion/sync-findings/${findingId}/status`, headers: rootAdmin.headers, payload });

    const noNoteRes = await post({ action: 'WAIVE', seenStatus: 'OPEN', waiveNote: '   ' });
    const waivedRes = await post({ action: 'WAIVE', seenStatus: 'OPEN', waiveNote: 'An amateur the feed lists; never scored' });
    const resolveRes = await post({ action: 'RESOLVE', seenStatus: 'WAIVED' });
    const reopenedRes = await post({ action: 'REOPEN', seenStatus: 'WAIVED' });

    expect(noNoteRes.statusCode).toBe(422);
    expect(zErrorEnvelope.parse(noNoteRes.json()).error.code).toBe('SYNC_FINDING_WAIVE_NOTE_REQUIRED');
    expect(refusedFieldOf(noNoteRes.json<ErrorEnvelope>().error)).toBe('waiveNote');
    expect(ProviderSyncFindingResponseSchema.parse(waivedRes.json()).finding).toMatchObject({
      status: ProviderSyncFindingStatus.WAIVED,
      waiveNote: 'An amateur the feed lists; never scored',
      statusChangedBy: { id: rootAdmin.user.id, displayName: 'Robin Admin' },
      actions: [ProviderSyncFindingAction.REOPEN],
    });
    expect(resolveRes.statusCode).toBe(409);
    expect(zErrorEnvelope.parse(resolveRes.json()).error.code).toBe('SYNC_FINDING_ACTION_NOT_OFFERED');
    expect(ProviderSyncFindingResponseSchema.parse(reopenedRes.json()).finding).toMatchObject({ status: ProviderSyncFindingStatus.OPEN, waiveNote: null });
  });

  it('refuses a waive from the OPEN the admin saw once the sync has resolved the finding, with 409 SYNC_FINDING_STATUS_CHANGED, leaving it RESOLVED (#3022)', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const { findingId } = await seedUnmappedFinding();
    // The admin read it OPEN; the sync then stopped seeing it and resolved it.
    await getPrisma().providerSyncFinding.update({ where: { id: findingId }, data: { status: ProviderSyncFindingStatus.RESOLVED } });

    const res = await getApp().inject({ method: 'POST', url: `/api/v1/ingestion/sync-findings/${findingId}/status`, headers: rootAdmin.headers, payload: { action: 'WAIVE', seenStatus: 'OPEN', waiveNote: 'Never scores' } });

    expect(res.statusCode).toBe(409);
    expect(zErrorEnvelope.parse(res.json()).error.code).toBe('SYNC_FINDING_STATUS_CHANGED');
    await expect(getPrisma().providerSyncFinding.findUniqueOrThrow({ where: { id: findingId } })).resolves.toMatchObject({ status: ProviderSyncFindingStatus.RESOLVED, waiveNote: null });
  });

  it('lists a tournament-name finding\'s slot choices and links one, which adds the name as its pattern and resolves the finding; a pattern another slot holds is 409 SLOT_NAME_PATTERN_TAKEN', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const prisma = getPrisma();
    const league = await golfLeague();
    const provider = await balldontlie();
    const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, 'pga');
    const [seasonId] = await syncSeasonsTo(prisma, league.id, sportLeagueProviderMappingId, [2027]);
    const memorial = await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, pattern: 'the memorial tournament', seasonIds: [seasonId], covered: false });
    const open = await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, pattern: 'u.s. open', seasonIds: [seasonId], covered: false });
    const nameFinding = (providerValue: string) => ({
      kind: ProviderSyncFindingKind.SLOT_NAME_UNMATCHED, severity: ProviderSyncFindingSeverity.INFO, sportLeagueId: league.id, sportEventId: null, providerId: provider.id, providerValue, providerValueName: providerValue,
    });
    const [finding, taken] = await integrationOwners().ingestion.providerSyncFindings.raise([nameFinding('memorial tournament'), nameFinding('the memorial tournament')], NOW);
    const link = (findingId: string, slotDefinitionId: string) => getApp().inject({ method: 'POST', url: `/api/v1/ingestion/sync-findings/${findingId}/slot-link`, headers: rootAdmin.headers, payload: { slotDefinitionId } });

    const choicesRes = await getApp().inject({ method: 'GET', url: `/api/v1/ingestion/sync-findings/${finding.id}/slot-choices`, headers: rootAdmin.headers });
    const linkedRes = await link(finding.id, memorial);
    const takenRes = await link(taken.id, open);

    expect(choicesRes.statusCode).toBe(200);
    expect(ProviderSyncFindingSlotChoiceListResponseSchema.parse(choicesRes.json()).slots.map((slot) => [slot.slotDefinitionId, slot.patterns]))
      .toEqual(expect.arrayContaining([[memorial, ['the memorial tournament']], [open, ['u.s. open']]]));
    expect(ProviderSyncFindingResponseSchema.parse(linkedRes.json()).finding).toMatchObject({ id: finding.id, status: ProviderSyncFindingStatus.RESOLVED });
    expect(takenRes.statusCode).toBe(409);
    expect(zErrorEnvelope.parse(takenRes.json()).error.code).toBe('SLOT_NAME_PATTERN_TAKEN');
    expect(await prisma.sportLeagueCompetitionSlotProviderMapping.findMany({ where: { sportLeagueCompetitionSlotId: open }, select: { providerValue: true } })).toEqual([{ providerValue: 'u.s. open' }]);
  });

  it('offers and links only slots of the mapping the league\'s sync reads, when the league maps two leagues of the finding\'s Provider', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const prisma = getPrisma();
    const league = await golfLeague();
    const provider = await balldontlie();
    const [seasonId] = await syncSeasonsTo(prisma, league.id, await syncLeagueTo(prisma, league.id, 'pga'), [2027]);
    const unread = (await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: league.id }, select: { id: true } })).id;
    const decoy = await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId: unread, pattern: 'the memorial tournament', seasonIds: [seasonId], covered: false });
    // The league's sync now reads its second mapping to BALLDONTLIE.
    const selected = await syncLeagueTo(prisma, league.id, 'nfl');
    const read = await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId: selected, pattern: 'u.s. open', seasonIds: [seasonId], covered: false });
    const [finding] = await integrationOwners().ingestion.providerSyncFindings.raise([{
      kind: ProviderSyncFindingKind.SLOT_NAME_UNMATCHED, severity: ProviderSyncFindingSeverity.INFO, sportLeagueId: league.id, sportEventId: null, providerId: provider.id, providerValue: 'us open', providerValueName: 'US Open',
    }], NOW);

    const choicesRes = await getApp().inject({ method: 'GET', url: `/api/v1/ingestion/sync-findings/${finding.id}/slot-choices`, headers: rootAdmin.headers });
    const decoyRes = await getApp().inject({ method: 'POST', url: `/api/v1/ingestion/sync-findings/${finding.id}/slot-link`, headers: rootAdmin.headers, payload: { slotDefinitionId: decoy } });
    const linkedRes = await getApp().inject({ method: 'POST', url: `/api/v1/ingestion/sync-findings/${finding.id}/slot-link`, headers: rootAdmin.headers, payload: { slotDefinitionId: read } });

    expect(ProviderSyncFindingSlotChoiceListResponseSchema.parse(choicesRes.json()).slots.map((slot) => slot.slotDefinitionId)).toEqual([read]);
    expect(decoyRes.statusCode).toBe(404);
    expect(linkedRes.statusCode).toBe(200);
    expect(await prisma.sportLeagueCompetitionSlotProviderMapping.findMany({ where: { sportLeagueCompetitionSlotId: read }, select: { sportLeagueProviderMappingId: true, providerValue: true }, orderBy: { providerValue: 'asc' } }))
      .toEqual([{ sportLeagueProviderMappingId: selected, providerValue: 'u.s. open' }, { sportLeagueProviderMappingId: selected, providerValue: 'us open' }]);
  });

  it('leaves no slot name pattern behind when resolving the linked finding fails, since the link is one unit of work', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const prisma = getPrisma();
    const league = await golfLeague();
    const provider = await balldontlie();
    const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, 'pga');
    const [seasonId] = await syncSeasonsTo(prisma, league.id, sportLeagueProviderMappingId, [2027]);
    const memorial = await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, pattern: 'the memorial tournament', seasonIds: [seasonId], covered: false });
    const [finding] = await integrationOwners().ingestion.providerSyncFindings.raise([{
      kind: ProviderSyncFindingKind.SLOT_NAME_UNMATCHED, severity: ProviderSyncFindingSeverity.INFO, sportLeagueId: league.id, sportEventId: null, providerId: provider.id, providerValue: 'memorial tournament', providerValueName: 'Memorial Tournament',
    }], NOW);

    const linkRes = await whileTableRefuses(prisma, 'provider_sync_findings', 'UPDATE', () => getApp().inject({
      method: 'POST', url: `/api/v1/ingestion/sync-findings/${finding.id}/slot-link`, headers: rootAdmin.headers, payload: { slotDefinitionId: memorial },
    }));

    expect(linkRes.statusCode).toBe(500);
    expect(await prisma.sportLeagueCompetitionSlotProviderMapping.findMany({ where: { sportLeagueCompetitionSlotId: memorial }, select: { providerValue: true } }))
      .toEqual([{ providerValue: 'the memorial tournament' }]);
    expect((await prisma.providerSyncFinding.findUniqueOrThrow({ where: { id: finding.id } })).status).toBe(ProviderSyncFindingStatus.OPEN);
  });

  it('leaves the participant unbound when resolving the mapped finding fails, since the mapping is one unit of work', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const { league, findingId } = await seedUnmappedFinding();
    const prisma = getPrisma();
    const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Rowan Hale', participantType: 'INDIVIDUAL' } });

    const mapRes = await whileTableRefuses(prisma, 'provider_sync_findings', 'UPDATE', () => getApp().inject({
      method: 'POST', url: `/api/v1/ingestion/sync-findings/${findingId}/participant-mapping`, headers: rootAdmin.headers, payload: { participantId: participant.id },
    }));

    expect(mapRes.statusCode).toBe(500);
    expect(await prisma.sportLeagueParticipantProviderMapping.findMany({ where: { participantId: participant.id } })).toEqual([]);
  });

  it('maps an unmapped participant finding to a participant of its league, which binds the feed id and resolves it; a participant of another league is 422', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const { league, provider, findingId } = await seedUnmappedFinding();
    const other = await golfLeague();
    const prisma = getPrisma();
    const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Avery Hart', participantType: 'INDIVIDUAL' } });
    const stranger = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: other.id, name: 'Avery Hart', participantType: 'INDIVIDUAL' } });
    const map = (participantId: string) => getApp().inject({ method: 'POST', url: `/api/v1/ingestion/sync-findings/${findingId}/participant-mapping`, headers: rootAdmin.headers, payload: { participantId } });

    const otherLeagueRes = await map(stranger.id);
    const missingRes = await map(randomUUID());
    const mappedRes = await map(participant.id);
    const againRes = await map(participant.id);

    expect(otherLeagueRes.statusCode).toBe(422);
    expect(zErrorEnvelope.parse(otherLeagueRes.json()).error.code).toBe('SYNC_FINDING_PARTICIPANT_OTHER_LEAGUE');
    expect(missingRes.statusCode).toBe(404);
    expect(zErrorEnvelope.parse(missingRes.json()).error.code).toBe('PARTICIPANT_NOT_FOUND');
    expect(ProviderSyncFindingResponseSchema.parse(mappedRes.json()).finding).toMatchObject({ status: ProviderSyncFindingStatus.RESOLVED, actions: [ProviderSyncFindingAction.REOPEN] });
    const finding = await prisma.providerSyncFinding.findUniqueOrThrow({ where: { id: findingId } });
    expect(await prisma.sportLeagueParticipantProviderMapping.findMany({ where: { participantId: participant.id }, select: { providerId: true, externalId: true } }))
      .toEqual([{ providerId: provider.id, externalId: finding.providerValue }]);
    expect(againRes.statusCode).toBe(409);
  });

  it('counts a league\'s open findings by severity in its Sports page Issues, most serious first', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const league = await golfLeague();
    const provider = await balldontlie();
    const repository = integrationOwners().ingestion.providerSyncFindings;
    const [, , resolved] = await repository.raise([
      unmapped(league.id, provider.id, 'w-1'),
      unmapped(league.id, provider.id, 'e-1', ProviderSyncFindingSeverity.ERROR),
      unmapped(league.id, provider.id, 'w-resolved'),
      unmapped(league.id, provider.id, 'w-2'),
    ], NOW);
    await getPrisma().providerSyncFinding.update({ where: { id: resolved.id }, data: { status: ProviderSyncFindingStatus.RESOLVED } });

    const res = await getApp().inject({ method: 'GET', url: '/api/v1/sport-leagues/overview', headers: rootAdmin.headers });

    expect(res.statusCode).toBe(200);
    const overview = SportLeagueOverviewListResponseSchema.parse(res.json()).sportLeagues.find((row) => row.id === league.id);
    expect(overview?.issues[0]).toEqual({
      type: 'FINDINGS',
      count: 3,
      items: [{ severity: ProviderSyncFindingSeverity.ERROR, count: 1 }, { severity: ProviderSyncFindingSeverity.WARNING, count: 2 }],
    });
  });

});

describe('the failed sync finding (#2092)', () => {
  it('opens when a sync run fails, keeps one row naming the latest failed run, leaves another sync of the event alone when that one completes, resolves when the same sync completes, and the Sports page lists it on its Sync chip until then', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const league = await golfLeague();
    const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sportLeagueId: league.id })), name: 'Failing Open', slots: [{ startsAt: NOW }] });
    const provider = await balldontlie();
    const syncRuns = integrationOwners().ingestion.providerSyncRuns;
    const findings = new ProviderSyncFindingService({
      kindDefinitions: syncFindingKindDefinitions,
      actionDefinitions: syncFindingActionDefinitions,
      jobs: testJobQueue(),
      ownRequestJobs: testJobQueue().as(JobStartedAs.OWN_REQUEST),
      domainEvents: testDomainEvents(),
      repository: integrationOwners().ingestion.providerSyncFindings,
      offers: integrationOverrideOffers(getAppPrisma()),
      queuedJobs: integrationAdapters(getAppPrisma()).backgroundJobs,
      providers: providerRowsReading([balldontlieTestProvider({ id: provider.id, leagues: [] })]),
      participants: integrationParticipantService(getAppPrisma(), testDomainEvents()),
      slotDefinitions: integrationAdapters().slotDefinitions,
      slotNamePatterns: integrationAdapters().providerDefinitionMappings,
      slotRevisions: integrationAdapters().slotStatuses,
      now: () => NOW,
    });
    // Each mark of a run commits alone, as a fetching job's marks do (#3697).
    const ledger = asWriteRouteCalls(new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, findings));
    const submitted = (kind: 'FIELD' | 'SCORES') => asWriteRoute(() => syncRuns.create({
      providerCode: ProviderCode.BALLDONTLIE, kind, trigger: JobTrigger.SCHEDULE, sportLeagueId: league.id, sportEventId: event.id,
      backgroundJobId: null, status: ProviderSyncRunStatus.SUBMITTED, startedAt: null, completedAt: null, ...syncRunOutcome(),
    }));
    const completedJob = (): IngestionJobRecord => ({
      jobType: 'EVENT_PARTICIPANTS_SYNC', providerCode: ProviderCode.BALLDONTLIE, sport: Sport.GOLF, eventExternalId: 'failing-open', status: 'COMPLETED',
      startedAt: NOW, completedAt: NOW, recordsProcessed: 0, usedRows: 0, errors: 0, errorLog: [], stats: {}, warnings: [], writeDiagnostics: emptySyncWriteDiagnostics(),
    });
    const failedFindings = () => prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.SYNC_FAILED },
      select: { syncKind: true, status: true, severity: true, sportEventId: true, providerId: true, syncRunId: true, seenCount: true },
    });
    const syncChip = async () => {
      const res = await getApp().inject({ method: 'GET', url: '/api/v1/sport-leagues/overview', headers: rootAdmin.headers });
      expect(res.statusCode).toBe(200);
      return SportLeagueOverviewListResponseSchema.parse(res.json()).sportLeagues.find((row) => row.id === league.id)?.issues.find((issue) => issue.type === 'SYNC') ?? null;
    };

    const firstField = await submitted('FIELD');
    await expect(executeFeedRun(ledger, firstField, async () => { throw new Error('provider down'); })).rejects.toThrow('provider down');
    const secondField = await submitted('FIELD');
    await ledger.failRun(secondField, new Date(), new Error('Interrupted'));

    expect(await failedFindings()).toEqual([{
      syncKind: 'FIELD', status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.ERROR, sportEventId: event.id, providerId: provider.id, syncRunId: secondField.id, seenCount: 2,
    }]);
    expect(await syncChip()).toMatchObject({ count: 1, items: [{ syncKind: 'FIELD', target: { type: 'SYNC_RUN', id: secondField.id }, label: expect.stringContaining('Interrupted') }] });

    await executeFeedRun(ledger, await submitted('SCORES'), async () => completedJob());
    expect((await failedFindings()).map((row) => row.status)).toEqual([ProviderSyncFindingStatus.OPEN]);

    await executeFeedRun(ledger, await submitted('FIELD'), async () => completedJob());
    expect((await failedFindings()).map((row) => row.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
    expect(await syncChip()).toBeNull();
  });

  it('fails as interrupted the run a job left in progress when the runner gives up on the job after its leases kept lapsing, opening its SYNC_FAILED finding, which a later completed run resolves (#1828)', async () => {
    const prisma = getPrisma();
    const league = await golfLeague();
    const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sportLeagueId: league.id })), name: 'Abandoned Open', slots: [{ startsAt: NOW }] });
    const provider = await balldontlie();
    const syncRuns = integrationOwners().ingestion.providerSyncRuns;
    const ledger = new ProviderSyncRunLedger(syncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, new ProviderSyncFindingService({
      kindDefinitions: syncFindingKindDefinitions,
      actionDefinitions: syncFindingActionDefinitions,
      jobs: testJobQueue(),
      ownRequestJobs: testJobQueue().as(JobStartedAs.OWN_REQUEST),
      domainEvents: testDomainEvents(),
      repository: integrationOwners().ingestion.providerSyncFindings,
      offers: integrationOverrideOffers(getAppPrisma()),
      queuedJobs: integrationAdapters(getAppPrisma()).backgroundJobs,
      providers: providerRowsReading([balldontlieTestProvider({ id: provider.id, leagues: [] })]),
      participants: integrationParticipantService(getAppPrisma(), testDomainEvents()),
      slotDefinitions: integrationAdapters().slotDefinitions,
      slotNamePatterns: integrationAdapters().providerDefinitionMappings,
      slotRevisions: integrationAdapters().slotStatuses,
      now: () => NOW,
    }));
    // A field sync job every try of which stopped mid-run, its last try's run still IN_PROGRESS: the next claim gives up on it.
    const job = await prisma.backgroundJob.create({
      data: { type: 'SYNC_EVENT_FIELD', trigger: JobTrigger.SCHEDULE, startedAs: 'FOLLOW_UP', payload: { of: 'OWN_RUN', sportEventId: event.id }, attempts: TEST_TUNING.rerun.queuedWorkMs.length + 1, runAt: new Date(Date.now() - 60_000) },
    });
    const run = (backgroundJobId: string | null, status: typeof ProviderSyncRunStatus.IN_PROGRESS | typeof ProviderSyncRunStatus.SUBMITTED, kind: 'FIELD' | 'SCORES' = 'FIELD') => asWriteRoute(() => syncRuns.create({
      providerCode: ProviderCode.BALLDONTLIE, kind, trigger: JobTrigger.SCHEDULE, sportLeagueId: league.id, sportEventId: event.id,
      backgroundJobId, status, startedAt: status === ProviderSyncRunStatus.IN_PROGRESS ? NOW : null, completedAt: null, ...syncRunOutcome({ stats: { read: 3 } }),
    }));
    const stranded = await run(job.id, ProviderSyncRunStatus.IN_PROGRESS);
    // A Sync now's job of the same event, every lease on which lapsed before a try started its run: the run names no job yet, only the job's payload names it.
    const neverStarted = await run(null, ProviderSyncRunStatus.SUBMITTED, 'SCORES');
    const syncNowJob = await prisma.backgroundJob.create({
      data: { type: 'SYNC_EVENT_SCORES', trigger: JobTrigger.SYSTEM, startedAs: 'FOLLOW_UP', payload: { of: 'SUBMITTED_RUN', sportEventId: event.id, syncRunId: neverStarted.id }, attempts: TEST_TUNING.rerun.queuedWorkMs.length + 1, runAt: new Date(Date.now() - 60_000) },
    });
    const failedFindings = () => prisma.providerSyncFinding.findMany({
      where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.SYNC_FAILED },
      select: { syncKind: true, status: true, syncRunId: true },
      orderBy: { syncKind: 'asc' },
    });

    await integrationBackgroundJobs().runWith({}, ledger).drain();

    await expect(prisma.backgroundJob.findUniqueOrThrow({ where: { id: job.id } })).resolves.toMatchObject({ status: 'FAILED', errorType: 'TIMEOUT' });
    await expect(prisma.providerSyncRun.findUniqueOrThrow({ where: { id: stranded.id } })).resolves.toMatchObject({
      status: ProviderSyncRunStatus.FAILED,
      outcomeCode: 'INTERRUPTED',
      errorMessage: expect.stringContaining('Interrupted'),
      completedAt: expect.any(Date),
      stats: { read: 3 },
      errorCount: 1,
    });
    await expect(prisma.backgroundJob.findUniqueOrThrow({ where: { id: syncNowJob.id } })).resolves.toMatchObject({ status: 'FAILED' });
    await expect(prisma.providerSyncRun.findUniqueOrThrow({ where: { id: neverStarted.id } })).resolves.toMatchObject({ status: ProviderSyncRunStatus.FAILED, outcomeCode: 'INTERRUPTED' });
    expect(await failedFindings()).toEqual([
      { syncKind: 'FIELD', status: ProviderSyncFindingStatus.OPEN, syncRunId: stranded.id },
      { syncKind: 'SCORES', status: ProviderSyncFindingStatus.OPEN, syncRunId: neverStarted.id },
    ]);

    const completedJob = (): IngestionJobRecord => ({
      jobType: 'EVENT_PARTICIPANTS_SYNC', providerCode: ProviderCode.BALLDONTLIE, sport: Sport.GOLF, eventExternalId: 'abandoned-open', status: 'COMPLETED',
      startedAt: NOW, completedAt: NOW, recordsProcessed: 0, usedRows: 0, errors: 0, errorLog: [], stats: {}, warnings: [], writeDiagnostics: emptySyncWriteDiagnostics(),
    });
    await executeFeedRun(asWriteRouteCalls(ledger), await run(null, ProviderSyncRunStatus.SUBMITTED), async () => completedJob());

    expect((await failedFindings()).map((row) => [row.syncKind, row.status])).toEqual([['FIELD', ProviderSyncFindingStatus.RESOLVED], ['SCORES', ProviderSyncFindingStatus.OPEN]]);
  });

  it('refuses a failed sync or overdue load finding with no sync kind, and a finding of another kind with one, as its check constraint says', async () => {
    const league = await golfLeague();
    const provider = await balldontlie();
    const data = { severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: league.id, providerId: provider.id, firstSeenAt: NOW, lastSeenAt: NOW, statusChangedAt: NOW };

    await expect(getPrisma().providerSyncFinding.create({ data: { ...data, kind: ProviderSyncFindingKind.SYNC_FAILED } })).rejects.toThrow(/provider_sync_findings_sync_kind_check/);
    await expect(getPrisma().providerSyncFinding.create({ data: { ...data, kind: ProviderSyncFindingKind.SEASON_MISSING, syncKind: 'FIELD' } })).rejects.toThrow(/provider_sync_findings_sync_kind_check/);
    await expect(getPrisma().providerSyncFinding.create({ data: { ...data, kind: ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE } })).rejects.toThrow(/provider_sync_findings_sync_kind_check/);
  });
});
