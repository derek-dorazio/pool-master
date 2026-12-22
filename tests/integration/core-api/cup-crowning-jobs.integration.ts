/**
 * Cup crowning jobs against Postgres, on the app's own job runner (#2036, #2915): a finished Season
 * slot's CROWN_DUE_CUPS job crowns nothing itself. It reads the open cups covering the slot, of
 * every office league, and queues one CROWN_DUE_CUPS job per cup in one insert, so one league's cup
 * failing or waiting never holds another's. Each cup's own job crowns that cup alone. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { AdminEntryReach, AdminOverrideFact, AdminOverrideStatus, BackgroundJobStatus, BackgroundJobType, ContestType, CupStatus, ProviderSyncFindingKind, ScoringDefinition, SeasonScheduleState, SeasonSlotStatus, Sport } from '@poolmaster/shared/domain';
import { PrismaCupRepository } from '../../../packages/core-api/src/adapters';
import { CupCrowningService } from '../../../packages/core-api/src/modules/cups/cup-crowning-service';
import { CUP_CROWNING_GRACE_MS, CrownDueCupsOf } from '../../../packages/core-api/src/modules/cups/cup-crowning-job-requests';
import { contestOnEvents, writeFixtureConfiguration } from '../../support/contest-rows';
import { dateSyncedSlot, testSlotIdIn } from '../../support/test-slots';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { createEventOnSlots } from '../../support/slotted-events';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { expectJobQueuedAgainWritesNothing } from '../run-twice';
import { recordStatements } from '../statement-log';
import {
  cleanupTestData,
  createTestUser,
  drainBackgroundJobs,
  ensureSeasonCupDefinition,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
  endJobAnswer,
  getApp,
} from '../helpers';
import { asTestLaidJob } from '../../support/in-memory-background-jobs';
import { rowLocksOver } from '../../support/lock-code';

const YEAR = 2026;
/** When the cups' one real slot starts. */
const SLOT_STARTS_AT = new Date(Date.UTC(YEAR, 3, 9));

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * A sport league of its own whose Season has one real slot, finished, and `leagues` office leagues
 * each with an open Season cup on it and no contest. The Season cup covers every slot, so it is
 * due to crown only once its Season's schedule is complete (#2644): set up as stated unless
 * `scheduleStated` is false.
 */
async function finishedSlotWithCups(leagues: number, { scheduleStated = true }: { scheduleStated?: boolean } = {}) {
  const prisma = getPrisma();
  const sportLeague = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Crowning ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
  const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: sportLeague.id }, select: { currentSeasonId: true } });
  if (currentSeasonId === null) throw new Error('fixture: the sport league has no current Season');
  if (scheduleStated) await prisma.sportLeagueSeason.update({ where: { id: currentSeasonId }, data: { scheduleState: SeasonScheduleState.COMPLETE } });
  // A real slot: a cup never waits on a test one.
  const seasonSlotId = await testSlotIdIn(prisma, sportLeague.id, currentSeasonId, SLOT_STARTS_AT, new Date(Date.UTC(YEAR, 3, 12)), false);
  // The slot finished, as a root admin's move completes it.
  await setSlotStatusByHand(prisma, [seasonSlotId], SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
  const cupDefinitionId = await ensureSeasonCupDefinition(sportLeague.id, prisma);
  const cups = new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
  const cupIds: string[] = [];
  for (let index = 0; index < leagues; index += 1) {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const league = await prisma.league.create({ data: { cupName: 'Crown Cup', leagueCode: `CR${suffix}`, name: `Crown League ${suffix}` } });
    cupIds.push((await cups.ensure({ leagueId: league.id, championshipYear: YEAR, sportLeagueId: sportLeague.id, cupDefinitionId })).id);
  }
  return { sportLeagueId: sportLeague.id, sportLeagueSeasonId: currentSeasonId, seasonSlotId, cupIds };
}

/**
 * An ACTIVE contest on the slot in the cup's league, of a setup that counts in cups: the cup waits
 * on it once the slot has finished.
 */
async function contestHolding(cupId: string, seasonSlotId: string): Promise<void> {
  const prisma = getPrisma();
  const cup = await prisma.cup.findUniqueOrThrow({ where: { id: cupId }, select: { leagueId: true } });
  const slot = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { sportLeagueId: true, sportLeagueSeasonId: true, startsAt: true } });
  // An event on the finished slot, dated from it as an event's creation dates it.
  const event = await createEventOnSlots(prisma, { name: `Held Open ${randomUUID().slice(0, 8)}`, sportLeagueId: slot.sportLeagueId, sportLeagueSeasonId: slot.sportLeagueSeasonId, seasonSlotIds: [seasonSlotId] });
  const contest = await prisma.contest.create({
    data: { leagueId: cup.leagueId, ...(await contestOnEvents(prisma, [event.id])), name: 'Held Open', status: 'ACTIVE', contestType: ContestType.TIERED },
  });
  const counting = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { contestType: ContestType.TIERED, countsInCups: true }, orderBy: { id: 'asc' }, select: { id: true } });
  await writeFixtureConfiguration(prisma, {
    contestId: contest.id,
    templateId: counting.id,
    rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 },
    maxEntriesPerSquad: null,
    scoring: { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 1 }], didNotFinishPoints: 0 } },
  });
}

/** The CUP runs of CROWN_DUE_CUPS on the sport league's cups, by cup. */
async function cupJobsOf(sportLeagueId: string) {
  const jobs = await getPrisma().backgroundJob.findMany({
    where: { type: BackgroundJobType.CROWN_DUE_CUPS, sportLeagueId },
    select: { id: true, payload: true, status: true, runAt: true, attempts: true, completedAt: true },
  });
  return new Map(jobs.flatMap((job) => {
    const { of, cupId } = job.payload as { of: string; cupId?: string };
    return of === CrownDueCupsOf.CUP && cupId !== undefined ? [[cupId, job] as const] : [];
  }));
}

/** Queues the slot's CROWN_DUE_CUPS job, as its finish does, and runs the app's jobs. */
async function finishSlotJob(sportLeagueId: string, seasonSlotId: string): Promise<void> {
  const { queue } = integrationBackgroundJobs();
  await queue.enqueueAll([asTestLaidJob(() => queue.request(BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.SEASON_SLOT, sportLeagueId, seasonSlotId }, { dedupeKey: null }))]);
  await drainBackgroundJobs();
}

describe('CROWN_DUE_CUPS for a finished slot (#2915)', () => {
  it('[run-twice] queues one CROWN_DUE_CUPS job per open cup covering the slot, each of which crowns its own cup, and a second run crowns or queues nothing more', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, seasonSlotId, cupIds } = await finishedSlotWithCups(3);

    await finishSlotJob(sportLeagueId, seasonSlotId);

    const cupJobs = await cupJobsOf(sportLeagueId);
    expect(new Map([...cupJobs].map(([cupId, job]) => [cupId, job.status])))
      .toEqual(new Map(cupIds.map((cupId) => [cupId, BackgroundJobStatus.SUCCEEDED])));
    const crowned = await prisma.cup.findMany({ where: { id: { in: cupIds } }, select: { status: true } });
    expect(crowned.map((cup) => cup.status)).toEqual(cupIds.map(() => CupStatus.CROWNED));

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.CROWN_DUE_CUPS, { sportLeagueId });
  });

  it('reads the covering cups and queues their jobs in the same statements for one league\'s cup as for three', async () => {
    // The slot's run only reads the covering cups and queues their jobs: nothing it does crowns or raises.
    const cups = new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const notOnTheSlotRun = () => Promise.reject(new Error('the slot\'s run neither crowns a cup nor raises a finding'));
    const service = new CupCrowningService({
      now: () => new Date(),
      cups,
      standings: { openCupsCoveringSlot: (seasonSlotId) => cups.findOpenCupsCoveringSlot(seasonSlotId), openAllSlotsCupsOfSeason: notOnTheSlotRun, ensureCups: notOnTheSlotRun, crowningOf: notOnTheSlotRun, crowningHoldOf: notOnTheSlotRun, cupsCountingContest: notOnTheSlotRun },
      findings: { raise: notOnTheSlotRun, resolveOfCup: notOnTheSlotRun },
      jobs: integrationBackgroundJobs().queue,
    });
    const statementsFor = async (leagues: number) => {
      const { sportLeagueId, seasonSlotId } = await finishedSlotWithCups(leagues);
      const { result, statements } = await recordStatements(() => endJobAnswer(() => service.crownDueCups({ of: CrownDueCupsOf.SEASON_SLOT, sportLeagueId, seasonSlotId })));
      expect(result).toEqual({ changedCount: leagues });
      return statements.length;
    };

    expect(await statementsFor(3)).toBe(await statementsFor(1));
  });

  it('runs a held cup\'s job again at its hold time, raising CUP_WAITING_ON_CONTEST for that cup alone, and leaves the other cups\' crownings and jobs as they were', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, seasonSlotId, cupIds: [heldCupId, ...otherCupIds] } = await finishedSlotWithCups(3);
    await contestHolding(heldCupId, seasonSlotId);
    const endsAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    // The sync dates the slot's end a day out: the held cup's wait is timed from it.
    await dateSyncedSlot(prisma, seasonSlotId, { startsAt: SLOT_STARTS_AT, endsAt });

    await finishSlotJob(sportLeagueId, seasonSlotId);

    const held = (await cupJobsOf(sportLeagueId)).get(heldCupId);
    expect(held).toMatchObject({ status: BackgroundJobStatus.QUEUED, runAt: new Date(endsAt.getTime() + CUP_CROWNING_GRACE_MS) });
    const othersBefore = await prisma.cup.findMany({ where: { id: { in: otherCupIds } }, select: { id: true, status: true, crownedAt: true }, orderBy: { id: 'asc' } });
    expect(othersBefore.map((cup) => cup.status)).toEqual(otherCupIds.map(() => CupStatus.CROWNED));
    const jobsBefore = await cupJobsOf(sportLeagueId);
    const otherJobsBefore = otherCupIds.map((cupId) => jobsBefore.get(cupId));

    // The hold time comes: the slot ended past the grace period, and the held job is due.
    // The slot's end moves back past the grace period (as the clock passing the hold time would), as the sync dates it.
    await dateSyncedSlot(prisma, seasonSlotId, { startsAt: SLOT_STARTS_AT, endsAt: new Date(Date.now() - CUP_CROWNING_GRACE_MS - 60_000) });
    await prisma.backgroundJob.update({ where: { id: held?.id }, data: { runAt: new Date() } });
    await drainBackgroundJobs();

    expect((await cupJobsOf(sportLeagueId)).get(heldCupId)?.status).toBe(BackgroundJobStatus.SUCCEEDED);
    await expect(prisma.cup.findUniqueOrThrow({ where: { id: heldCupId }, select: { status: true } })).resolves.toEqual({ status: CupStatus.OPEN });
    const waiting = await prisma.providerSyncFinding.findMany({ where: { kind: ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST, sportLeagueId }, select: { cupId: true } });
    expect(waiting).toEqual([{ cupId: heldCupId }]);
    await expect(prisma.cup.findMany({ where: { id: { in: otherCupIds } }, select: { id: true, status: true, crownedAt: true }, orderBy: { id: 'asc' } })).resolves.toEqual(othersBefore);
    const otherJobsAfter = await cupJobsOf(sportLeagueId);
    expect(otherCupIds.map((cupId) => otherJobsAfter.get(cupId))).toEqual(otherJobsBefore);
  });
});

describe('an all-slots cup whose Season\'s schedule is not yet stated complete (#2644)', () => {
  it('does not crown an all-slots cup whose Season has one finished slot and no stated schedule, and crowns it once a root admin states the schedule complete', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, sportLeagueSeasonId, seasonSlotId, cupIds: [cupId] } = await finishedSlotWithCups(1, { scheduleStated: false });

    // Its one slot so far finished: more of the Season may still be announced, so the cup waits.
    await finishSlotJob(sportLeagueId, seasonSlotId);
    await expect(prisma.cup.findUniqueOrThrow({ where: { id: cupId }, select: { status: true } })).resolves.toEqual({ status: CupStatus.OPEN });

    // A root admin states the schedule complete through the API, and the jobs it queued run.
    const admin = await createTestUser({ isRootAdmin: true });
    const res = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/sport-leagues/${sportLeagueId}/seasons/${sportLeagueSeasonId}/schedule-state`,
      headers: admin.headers,
      payload: { scheduleState: SeasonScheduleState.COMPLETE, note: 'The tour published its last event.' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ scheduleState: SeasonScheduleState.COMPLETE, entry: { reach: AdminEntryReach.SEASON_SCHEDULE, openCupCount: 1, unfinishedSlotCount: 0 } });
    await drainBackgroundJobs();

    await expect(prisma.cup.findUniqueOrThrow({ where: { id: cupId }, select: { status: true } })).resolves.toEqual({ status: CupStatus.CROWNED });
    await expect(prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { scheduleState: true } })).resolves.toEqual({ scheduleState: SeasonScheduleState.COMPLETE });
    await expect(prisma.adminOverride.findMany({ where: { sportLeagueSeasonId }, select: { fact: true, status: true, enteredByUserId: true } }))
      .resolves.toEqual([{ fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, status: AdminOverrideStatus.OPEN, enteredByUserId: admin.user.id }]);
  });
});
