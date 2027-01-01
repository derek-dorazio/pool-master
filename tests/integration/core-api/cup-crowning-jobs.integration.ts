/**
 * Cup crowning jobs against Postgres, on the app's own job runner (#2036, #2915, #4542): the
 * CROWN_DUE_CUPS job of a finished Season slot, or of a contest gone final or corrected, touches no
 * cup itself. It reads the cups it reaches and queues one CROWN_DUE_CUPS job per cup in one insert,
 * so one cup failing or waiting never holds another. Each cup's own job crowns that cup alone, or
 * flags it when a contest it was crowned with was corrected since. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { AdminOverrideFact, AdminOverrideStatus, BackgroundJobStatus, BackgroundJobType, ContestStatus, ContestType, CUP_CROWNING_GRACE_MS, CupCoverage, CupName, CupStatus, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, ScoringDefinition, SeasonScheduleState, SeasonSlotStatus, Sport } from '@poolmaster/shared/domain';
import { CupCrowningService } from '../../../packages/core-api/src/modules/cups/cup-crowning-service';
import { crownCupJob, CrownDueCupsOf } from '../../../packages/core-api/src/modules/cups/cup-crowning-job-requests';
import { contestOnEvents, writeFixtureConfiguration } from '../../support/contest-rows';
import { dateSyncedSlot, testSlotIdIn } from '../../support/test-slots';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { createEventOnSlots } from '../../support/slotted-events';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { whileTableRefuses } from '../refused-writes';
import { expectJobQueuedAgainWritesNothing, FINDING_SEEN_AGAIN } from '../run-twice';
import { enqueueOne } from '../../support/enqueue-one';
import { recordStatements } from '../statement-log';
import { asJobUnit, asWriteRouteCalls, cleanupTestData, createTestUser, drainBackgroundJobs, ensureSeasonCupDefinition, getPrisma, integrationOwners, integrationBackgroundJobs, setupIntegrationTests, teardownIntegrationTests, endJobAnswer, getApp, integrationAdapters } from '../helpers';
import { zErrorEnvelope, zSetSlotStatusResponse, zSlotStatusMovesResponse } from '@poolmaster/contract/sdk/schemas';
import { asTestLaidJob } from '../../support/in-memory-background-jobs';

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
  const cups = asWriteRouteCalls(integrationOwners().cups.cups);
  const cupIds: string[] = [];
  for (let index = 0; index < leagues; index += 1) {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const league = await prisma.league.create({ data: { cupName: 'Crown Cup', leagueCode: `CR${suffix}`, name: `Crown League ${suffix}` } });
    cupIds.push((await cups.ensure({ leagueId: league.id, sportLeagueId: sportLeague.id, sportLeagueSeasonId: currentSeasonId, cupDefinitionId })).id);
  }
  return { sportLeagueId: sportLeague.id, sportLeagueSeasonId: currentSeasonId, seasonSlotId, cupIds };
}

/**
 * A contest on the slot in the cup's league, of a setup that counts in cups, and its id: while
 * ACTIVE, the cup waits on it once the slot has finished.
 */
async function contestCounting(cupId: string, seasonSlotId: string, status: ContestStatus): Promise<string> {
  const prisma = getPrisma();
  const cup = await prisma.cup.findUniqueOrThrow({ where: { id: cupId }, select: { leagueId: true } });
  const slot = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { sportLeagueId: true, sportLeagueSeasonId: true, startsAt: true } });
  // The slot's one event, dated from it as an event's creation dates it.
  const played = await prisma.sportEventSlot.findFirst({ where: { sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: { sportEventId: true } });
  const eventId = played?.sportEventId ?? (await createEventOnSlots(prisma, { name: `Held Open ${randomUUID().slice(0, 8)}`, sportLeagueId: slot.sportLeagueId, sportLeagueSeasonId: slot.sportLeagueSeasonId, seasonSlotIds: [seasonSlotId] })).id;
  const contest = await prisma.contest.create({
    data: { leagueId: cup.leagueId, ...(await contestOnEvents(prisma, [eventId])), name: 'Held Open', status, contestType: ContestType.TIERED },
  });
  const counting = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { contestType: ContestType.TIERED, countsInCups: true }, orderBy: { id: 'asc' }, select: { id: true } });
  await writeFixtureConfiguration(prisma, {
    contestId: contest.id,
    templateId: counting.id,
    rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 },
    maxEntriesPerSquad: null,
    scoring: { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 1 }], didNotFinishPoints: 0 } },
  });
  return contest.id;
}

/** A second cup of the cup's own league and Season, which counts the same contests. */
async function secondCupBeside(cupId: string): Promise<string> {
  const prisma = getPrisma();
  const { leagueId, sportLeagueId, sportLeagueSeasonId } = await prisma.cup.findUniqueOrThrow({ where: { id: cupId } });
  const definition = await prisma.sportLeagueCupDefinition.create({
    data: { sportLeagueId, key: 'CLUTCH', coverage: CupCoverage.ALL_SLOTS, nameKind: CupName.CLUTCH, description: 'A second cup of every slot.', contestTypes: { create: [{ contestType: ContestType.TIERED }] } },
  });
  return (await asWriteRouteCalls(integrationOwners().cups.cups).ensure({ leagueId, sportLeagueId, sportLeagueSeasonId, cupDefinitionId: definition.id })).id;
}

/** The places the contest's two squads settled on, by squad; a second call writes them again, as a correction's settle does. */
async function settleOn(contestId: string, places: ReadonlyArray<readonly [squadId: string, place: number]>): Promise<void> {
  const prisma = getPrisma();
  const { leagueId, championshipYear } = await prisma.contest.findUniqueOrThrow({ where: { id: contestId }, select: { leagueId: true, championshipYear: true } });
  await prisma.$transaction([
    prisma.contestSquadFinish.deleteMany({ where: { contestId } }),
    prisma.contestSquadFinish.createMany({ data: places.map(([squadId, place]) => ({ contestId, leagueId, championshipYear, squadId, place, tiedCount: places.filter(([, other]) => other === place).length, rankedEntryCount: places.length })) }),
  ]);
}

/** Two squads of the cup's league. */
async function twoSquads(cupId: string): Promise<[string, string]> {
  const prisma = getPrisma();
  const { leagueId } = await prisma.cup.findUniqueOrThrow({ where: { id: cupId }, select: { leagueId: true } });
  const { user } = await createTestUser();
  const squad = async (name: string) => (await prisma.squad.create({ data: { leagueId, name, createdBy: user.id }, select: { id: true } })).id;
  return [await squad('Eagles'), await squad('Hawks')];
}

/** Queues the contest's CROWN_DUE_CUPS job, as its completion or a correction to it does, and runs the app's jobs. */
async function contestCupsRun(contestId: string): Promise<void> {
  const { queue } = integrationBackgroundJobs();
  await asJobUnit(() => queue.enqueueAll([asTestLaidJob(() => queue.request(BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.CONTEST, contestId }, { dedupeKey: null }))]));
  await drainBackgroundJobs();
}

const cupStatusOf = async (cupId: string) => (await getPrisma().cup.findUniqueOrThrow({ where: { id: cupId }, select: { status: true } })).status;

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
  await asJobUnit(() => queue.enqueueAll([asTestLaidJob(() => queue.request(BackgroundJobType.CROWN_DUE_CUPS, { of: CrownDueCupsOf.SEASON_SLOT, sportLeagueId, seasonSlotId }, { dedupeKey: null }))]));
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
    const cups = integrationOwners().cups.cups;
    const notOnTheSlotRun = () => Promise.reject(new Error('the slot\'s run neither crowns a cup nor raises a finding'));
    const service = new CupCrowningService({
      now: () => new Date(),
      cups,
      standings: { openCupsCoveringSlot: (seasonSlotId) => cups.findOpenCupsCoveringSlot(seasonSlotId), openAllSlotsCupsOfSeason: notOnTheSlotRun, ensureCups: notOnTheSlotRun, crowningOf: notOnTheSlotRun, crowningHoldOf: notOnTheSlotRun, contestsCrowningDifferently: notOnTheSlotRun, cupsCountingContest: notOnTheSlotRun },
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
    await contestCounting(heldCupId, seasonSlotId, ContestStatus.ACTIVE);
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

describe('CROWN_DUE_CUPS for a contest gone final or corrected (#4542)', () => {
  it('crowns one of the two cups a final contest counts in while the other\'s crowning fails, and leaves the failed one to its own retry', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, seasonSlotId, cupIds: [cupId] } = await finishedSlotWithCups(1);
    const failingCupId = await secondCupBeside(cupId);
    const contestId = await contestCounting(cupId, seasonSlotId, ContestStatus.COMPLETED);

    await whileTableRefuses(prisma, 'cups', 'UPDATE', () => contestCupsRun(contestId), `NEW.id = '${failingCupId}'`);

    expect([await cupStatusOf(cupId), await cupStatusOf(failingCupId)]).toEqual([CupStatus.CROWNED, CupStatus.OPEN]);
    const failed = (await cupJobsOf(sportLeagueId)).get(failingCupId);
    expect(failed).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 1 });
    // Its next try, once whatever failed it is over, crowns it.
    await prisma.backgroundJob.update({ where: { id: failed?.id }, data: { runAt: new Date() } });
    await drainBackgroundJobs();
    expect(await cupStatusOf(failingCupId)).toBe(CupStatus.CROWNED);
  });

  it('queues no second job for a cup whose own job still waits for its first try, and that job then crowns it', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, seasonSlotId, cupIds: [cupId] } = await finishedSlotWithCups(1);
    const cupIds = [cupId, await secondCupBeside(cupId)];
    const contestId = await contestCounting(cupId, seasonSlotId, ContestStatus.COMPLETED);
    const { queue } = integrationBackgroundJobs();
    const waiting = cupIds.map((id) => ({ ...asTestLaidJob(() => crownCupJob(queue, { id, sportLeagueId })), runAt: new Date(Date.now() + 60 * 60 * 1000) }));
    await asJobUnit(() => queue.enqueueAll(waiting));
    const jobsOfLeague = { type: BackgroundJobType.CROWN_DUE_CUPS, sportLeagueId };

    await contestCupsRun(contestId);

    await expect(prisma.backgroundJob.count({ where: jobsOfLeague })).resolves.toBe(2);
    await prisma.backgroundJob.updateMany({ where: jobsOfLeague, data: { runAt: new Date() } });
    await drainBackgroundJobs();
    expect(await Promise.all(cupIds.map(cupStatusOf))).toEqual([CupStatus.CROWNED, CupStatus.CROWNED]);
  });

  it('leaves one waiting job for a held cup however many of its contests go final, and crowns it at once when the last one does', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, seasonSlotId, cupIds: [cupId] } = await finishedSlotWithCups(1);
    const lastContestId = await contestCounting(cupId, seasonSlotId, ContestStatus.ACTIVE);
    const finalContestIds = [await contestCounting(cupId, seasonSlotId, ContestStatus.COMPLETED), await contestCounting(cupId, seasonSlotId, ContestStatus.COMPLETED)];
    const endsAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await dateSyncedSlot(prisma, seasonSlotId, { startsAt: SLOT_STARTS_AT, endsAt });
    await finishSlotJob(sportLeagueId, seasonSlotId);

    for (const contestId of finalContestIds) await contestCupsRun(contestId);

    await expect(prisma.backgroundJob.findMany({ where: { type: BackgroundJobType.CROWN_DUE_CUPS, sportLeagueId, status: BackgroundJobStatus.QUEUED }, select: { payload: true, runAt: true } }))
      .resolves.toEqual([{ payload: { of: CrownDueCupsOf.CUP, sportLeagueId, cupId }, runAt: new Date(endsAt.getTime() + CUP_CROWNING_GRACE_MS) }]);
    expect(await cupStatusOf(cupId)).toBe(CupStatus.OPEN);

    await prisma.contest.update({ where: { id: lastContestId }, data: { status: ContestStatus.COMPLETED } });
    await contestCupsRun(lastContestId);
    expect(await cupStatusOf(cupId)).toBe(CupStatus.CROWNED);
  });

  it('crowns a cup at once when the contest it waited on goes final, not at the end of its wait', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, seasonSlotId, cupIds: [cupId] } = await finishedSlotWithCups(1);
    const contestId = await contestCounting(cupId, seasonSlotId, ContestStatus.ACTIVE);
    await dateSyncedSlot(prisma, seasonSlotId, { startsAt: SLOT_STARTS_AT, endsAt: new Date(Date.now() + 24 * 60 * 60 * 1000) });
    await finishSlotJob(sportLeagueId, seasonSlotId);
    expect((await cupJobsOf(sportLeagueId)).get(cupId)?.status).toBe(BackgroundJobStatus.QUEUED);

    await prisma.contest.update({ where: { id: contestId }, data: { status: ContestStatus.COMPLETED } });
    await contestCupsRun(contestId);

    expect(await cupStatusOf(cupId)).toBe(CupStatus.CROWNED);
  });

  it('[run-twice] raises one CUP_CHANGED_AFTER_CROWNING for a crowned cup once a correction moved a result it was crowned on, leaving its standings and raising none before; a second correction or run only counts it seen again, and one that puts the results back resolves it', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, seasonSlotId, cupIds: [cupId] } = await finishedSlotWithCups(1);
    const contestId = await contestCounting(cupId, seasonSlotId, ContestStatus.COMPLETED);
    const [eagles, hawks] = await twoSquads(cupId);
    await settleOn(contestId, [[eagles, 1], [hawks, 2]]);
    await contestCupsRun(contestId);
    expect(await cupStatusOf(cupId)).toBe(CupStatus.CROWNED);
    const standings = () => prisma.cupStanding.findMany({ where: { cupId }, select: { squadId: true, position: true, points: true }, orderBy: { position: 'asc' } });
    const crownedStandings = await standings();
    expect(crownedStandings.map((row) => row.squadId)).toEqual([eagles, hawks]);
    const findings = () => prisma.providerSyncFinding.findMany({ where: { kind: ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING, sportLeagueId }, select: { cupId: true, seasonSlotId: true, status: true } });

    // The contest settled again on the same places: nothing the cup was crowned on changed.
    await settleOn(contestId, [[eagles, 1], [hawks, 2]]);
    const jobsBefore = await prisma.backgroundJob.count({ where: { type: BackgroundJobType.CROWN_DUE_CUPS, sportLeagueId } });
    await contestCupsRun(contestId);
    await expect(findings()).resolves.toEqual([]);
    await expect(prisma.backgroundJob.count({ where: { type: BackgroundJobType.CROWN_DUE_CUPS, sportLeagueId } })).resolves.toBe(jobsBefore);

    // A correction swaps the two.
    await settleOn(contestId, [[hawks, 1], [eagles, 2]]);
    await contestCupsRun(contestId);

    const flagged = [{ cupId, seasonSlotId: null, status: ProviderSyncFindingStatus.OPEN }];
    await expect(findings()).resolves.toEqual(flagged);
    await expect(standings()).resolves.toEqual(crownedStandings);
    await expectJobQueuedAgainWritesNothing(BackgroundJobType.CROWN_DUE_CUPS, { sportLeagueId }, { ignoreColumns: FINDING_SEEN_AGAIN });
    await expect(findings()).resolves.toEqual(flagged);

    // A second correction while it is open: the two now share 1st. The one finding stands.
    await settleOn(contestId, [[hawks, 1], [eagles, 1]]);
    await contestCupsRun(contestId);
    await expect(findings()).resolves.toEqual(flagged);

    // A third puts the results back as the cup was crowned on them.
    await settleOn(contestId, [[eagles, 1], [hawks, 2]]);
    await contestCupsRun(contestId);
    await expect(findings()).resolves.toEqual([{ ...flagged[0], status: ProviderSyncFindingStatus.RESOLVED }]);
    await expect(standings()).resolves.toEqual(crownedStandings);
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
    expect(res.json()).toMatchObject({ scheduleState: SeasonScheduleState.COMPLETE, entry: { reach: 'SEASON_SCHEDULE', openCupCount: 1, unfinishedSlotCount: 0 } });
    await drainBackgroundJobs();

    await expect(prisma.cup.findUniqueOrThrow({ where: { id: cupId }, select: { status: true } })).resolves.toEqual({ status: CupStatus.CROWNED });
    await expect(prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { scheduleState: true } })).resolves.toEqual({ scheduleState: SeasonScheduleState.COMPLETE });
    await expect(prisma.adminOverride.findMany({ where: { sportLeagueSeasonId }, select: { fact: true, status: true, enteredByUserId: true } }))
      .resolves.toEqual([{ fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, status: AdminOverrideStatus.OPEN, enteredByUserId: admin.user.id }]);
  });
  it('does not crown an all-slots cup whose Season is stated complete while a real slot no event plays is still scheduled, and crowns it once a root admin cancels that slot from its Season, resolving its finding', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, sportLeagueSeasonId, seasonSlotId, cupIds: [cupId] } = await finishedSlotWithCups(1);
    // A real slot of the Season the import made no event for, as when its provider event had started when the league was synced.
    const unplayed = await testSlotIdIn(prisma, sportLeagueId, sportLeagueSeasonId, new Date(Date.UTC(YEAR, 5, 1)), new Date(Date.UTC(YEAR, 5, 4)), false);
    await integrationAdapters().providerSyncFindings.raise([{
      kind: ProviderSyncFindingKind.SLOT_NOT_PLAYED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId, sportEventId: null, seasonSlotId: unplayed, providerId: null, providerValue: null, providerValueName: null,
    }], new Date());

    // Nothing moves a slot no event plays, so the cup waits on it however complete the schedule.
    await finishSlotJob(sportLeagueId, seasonSlotId);
    await expect(prisma.cup.findUniqueOrThrow({ where: { id: cupId }, select: { status: true } })).resolves.toEqual({ status: CupStatus.OPEN });

    const admin = await createTestUser({ isRootAdmin: true });
    const url = `/api/v1/sport-leagues/${sportLeagueId}/seasons/${sportLeagueSeasonId}/slots/${unplayed}`;
    const offered = await getApp().inject({ method: 'GET', url: `${url}/status-moves`, headers: admin.headers });
    expect(offered.statusCode).toBe(200);
    expect(zSlotStatusMovesResponse.parse(offered.json()).moves.map((move) => move.toStatus)).toEqual([SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED]);
    const res = await getApp().inject({ method: 'POST', url: `${url}/status`, headers: admin.headers, payload: { toStatus: SeasonSlotStatus.CANCELLED } });
    expect(res.statusCode).toBe(200);
    expect(zSetSlotStatusResponse.parse(res.json())).toMatchObject({ seasonSlotId: unplayed, consequence: { toStatus: SeasonSlotStatus.CANCELLED, eventBecomes: null } });
    await drainBackgroundJobs();

    await expect(prisma.cup.findUniqueOrThrow({ where: { id: cupId }, select: { status: true } })).resolves.toEqual({ status: CupStatus.CROWNED });
    await expect(prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: unplayed }, select: { status: true, statusSetByUserId: true } }))
      .resolves.toEqual({ status: SeasonSlotStatus.CANCELLED, statusSetByUserId: admin.user.id });
    await expect(prisma.providerSyncFinding.findFirstOrThrow({ where: { seasonSlotId: unplayed, kind: ProviderSyncFindingKind.SLOT_NOT_PLAYED }, select: { status: true } }))
      .resolves.toEqual({ status: ProviderSyncFindingStatus.RESOLVED });
  });

  /** A TIERED contest in `status` in the cup's league over `seasonSlotIds`, with its configuration, as one made over slots the import made no event for is. */
  async function contestOnSlots(cupId: string, sportLeagueSeasonId: string, seasonSlotIds: readonly string[], status: ContestStatus): Promise<string> {
    const prisma = getPrisma();
    const { leagueId } = await prisma.cup.findUniqueOrThrow({ where: { id: cupId }, select: { leagueId: true } });
    const { championshipYear } = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { championshipYear: true } });
    const { id } = await prisma.contest.create({
      data: {
        leagueId, sportLeagueSeasonId, championshipYear, name: `Unplayed ${randomUUID().slice(0, 8)}`, status, contestType: ContestType.TIERED,
        seasonSlots: { create: seasonSlotIds.map((sportLeagueSeasonCompetitionSlotId) => ({ sportLeagueSeasonCompetitionSlotId })) },
      },
      select: { id: true },
    });
    const template = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { contestType: ContestType.TIERED }, orderBy: { id: 'asc' }, select: { id: true } });
    await writeFixtureConfiguration(prisma, {
      contestId: id,
      templateId: template.id,
      rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 },
      maxEntriesPerSquad: null,
      scoring: { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 1 }], didNotFinishPoints: 0 } },
    });
    return id;
  }

  it('completes an OPEN contest whose only covered slot no event plays once a root admin completes that slot, with no scores, as a contest whose slots are all cancelled ends, rather than leaving it open for good; the move counts it beforehand, entries close, and a second run changes nothing (#3625)', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, sportLeagueSeasonId, cupIds: [cupId] } = await finishedSlotWithCups(1);
    const unplayed = await testSlotIdIn(prisma, sportLeagueId, sportLeagueSeasonId, new Date(Date.UTC(YEAR, 6, 1)), new Date(Date.UTC(YEAR, 6, 4)), false);
    // A contest made over a slot the import made no event for: no event can ever take it live.
    const contestId = await contestOnSlots(cupId, sportLeagueSeasonId, [unplayed], ContestStatus.OPEN);
    const admin = await createTestUser({ isRootAdmin: true });
    const url = `/api/v1/sport-leagues/${sportLeagueId}/seasons/${sportLeagueSeasonId}/slots/${unplayed}`;
    const entriesOpen = async () => { const read = await getApp().inject({ method: 'GET', url: `/api/v1/contests/${contestId}`, headers: admin.headers }); expect(read.statusCode).toBe(200); return read.json<{ contest: { entriesOpen?: boolean } }>().contest.entriesOpen; };
    expect(await entriesOpen()).toBe(true);

    // The move says beforehand that the contest ends with it.
    const offered = zSlotStatusMovesResponse.parse((await getApp().inject({ method: 'GET', url: `${url}/status-moves`, headers: admin.headers })).json());
    expect(offered.moves.find((move) => move.toStatus === SeasonSlotStatus.COMPLETED)).toMatchObject({ settles: { contests: 1, leagues: 1 }, finishes: { contests: 1, leagues: 1 } });
    const res = await getApp().inject({ method: 'POST', url: `${url}/status`, headers: admin.headers, payload: { toStatus: SeasonSlotStatus.COMPLETED } });
    expect(res.statusCode).toBe(200);
    await drainBackgroundJobs();

    await expect(prisma.contest.findUniqueOrThrow({ where: { id: contestId }, select: { status: true } })).resolves.toEqual({ status: ContestStatus.COMPLETED });
    await expect(prisma.contestEntryStanding.count({ where: { contestId } })).resolves.toBe(0);
    expect(await entriesOpen()).toBe(false);
    await expectJobQueuedAgainWritesNothing(BackgroundJobType.SETTLE_SLOT_CONTESTS, { payload: { path: ['seasonSlotId'], equals: unplayed } }, {
      mayQueue: { [BackgroundJobType.SETTLE_CONTEST]: 'a settle of the slot queues each covering contest\'s settle, which finds it COMPLETED and writes nothing' },
    });
  });

  it('settles nothing on a contest covering a slot no event plays and a later slot an event plays when a root admin completes the first: it stays OPEN and goes live through the later slot\'s event (#3625)', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, sportLeagueSeasonId, cupIds: [cupId] } = await finishedSlotWithCups(1);
    const unplayed = await testSlotIdIn(prisma, sportLeagueId, sportLeagueSeasonId, new Date(Date.UTC(YEAR, 6, 1)), new Date(Date.UTC(YEAR, 6, 4)), false);
    const later = await testSlotIdIn(prisma, sportLeagueId, sportLeagueSeasonId, new Date(Date.UTC(YEAR, 7, 1)), new Date(Date.UTC(YEAR, 7, 4)), false);
    const event = await createEventOnSlots(prisma, { name: `Later ${randomUUID().slice(0, 8)}`, sportLeagueId, sportLeagueSeasonId, seasonSlotIds: [later] });
    const contestId = await contestOnSlots(cupId, sportLeagueSeasonId, [unplayed, later], ContestStatus.OPEN);
    const admin = await createTestUser({ isRootAdmin: true });

    const res = await getApp().inject({
      method: 'POST', url: `/api/v1/sport-leagues/${sportLeagueId}/seasons/${sportLeagueSeasonId}/slots/${unplayed}/status`, headers: admin.headers, payload: { toStatus: SeasonSlotStatus.COMPLETED },
    });
    expect(res.statusCode).toBe(200);
    await drainBackgroundJobs();
    await expect(prisma.contest.findUniqueOrThrow({ where: { id: contestId }, select: { status: true } })).resolves.toEqual({ status: ContestStatus.OPEN });

    // The later slot's event started: its go-live job takes the contest live.
    await asJobUnit(() => enqueueOne(integrationBackgroundJobs().queue, BackgroundJobType.ACTIVATE_EVENT_CONTESTS, { sportEventId: event.id }));
    await drainBackgroundJobs();
    await expect(prisma.contest.findUniqueOrThrow({ where: { id: contestId }, select: { status: true } })).resolves.toEqual({ status: ContestStatus.ACTIVE });
  });

  it('lets one of two root admins finishing the same slot no event plays at once win, refusing the other with 409, and moves the slot once (#2644)', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, sportLeagueSeasonId } = await finishedSlotWithCups(1);
    const unplayed = await testSlotIdIn(prisma, sportLeagueId, sportLeagueSeasonId, new Date(Date.UTC(YEAR, 6, 1)), new Date(Date.UTC(YEAR, 6, 4)), false);
    const [first, second] = [await createTestUser({ isRootAdmin: true }), await createTestUser({ isRootAdmin: true })];
    const set = (headers: Record<string, string>, toStatus: SeasonSlotStatus) => getApp().inject({
      method: 'POST', url: `/api/v1/sport-leagues/${sportLeagueId}/seasons/${sportLeagueSeasonId}/slots/${unplayed}/status`, headers, payload: { toStatus },
    });

    const answers = await Promise.all([set(first.headers, SeasonSlotStatus.COMPLETED), set(second.headers, SeasonSlotStatus.CANCELLED)]);

    const [firstAnswer, secondAnswer] = answers;
    const firstWon = firstAnswer.statusCode === 200;
    const lost = firstWon ? secondAnswer : firstAnswer;
    expect([firstAnswer.statusCode, secondAnswer.statusCode]).toEqual(firstWon ? [200, 409] : [409, 200]);
    expect(zErrorEnvelope.parse(lost.json()).error.code).toBe('SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED');
    const [winner, toStatus] = firstWon ? [first, SeasonSlotStatus.COMPLETED] : [second, SeasonSlotStatus.CANCELLED];
    await expect(prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: unplayed }, select: { status: true, statusSetByUserId: true } }))
      .resolves.toEqual({ status: toStatus, statusSetByUserId: winner.user.id });
  });

  it('refuses the Season\'s slot move for a slot an event plays with 409 SEASON_SLOT_HAS_EVENT, a slot of another Season with 404, a start with 409, and a member with 403', async () => {
    const prisma = getPrisma();
    const { sportLeagueId, sportLeagueSeasonId, seasonSlotId } = await finishedSlotWithCups(1);
    const other = await finishedSlotWithCups(1);
    const played = await testSlotIdIn(prisma, sportLeagueId, sportLeagueSeasonId, new Date(Date.UTC(YEAR, 5, 1)), new Date(Date.UTC(YEAR, 5, 4)), false);
    await createEventOnSlots(prisma, { name: `Played Open ${randomUUID().slice(0, 8)}`, sportLeagueId, sportLeagueSeasonId, seasonSlotIds: [played] });
    const unplayed = await testSlotIdIn(prisma, sportLeagueId, sportLeagueSeasonId, new Date(Date.UTC(YEAR, 6, 1)), new Date(Date.UTC(YEAR, 6, 4)), false);
    const [admin, member] = [await createTestUser({ isRootAdmin: true }), await createTestUser()];
    const set = (seasonSlotId: string, toStatus: SeasonSlotStatus, headers = admin.headers) => getApp().inject({
      method: 'POST', url: `/api/v1/sport-leagues/${sportLeagueId}/seasons/${sportLeagueSeasonId}/slots/${seasonSlotId}/status`, headers, payload: { toStatus },
    });
    const codeOf = (res: { json: () => unknown }) => zErrorEnvelope.parse(res.json()).error.code;

    const hasEvent = await set(played, SeasonSlotStatus.COMPLETED);
    expect([hasEvent.statusCode, codeOf(hasEvent)]).toEqual([409, 'SEASON_SLOT_HAS_EVENT']);
    const elsewhere = await set(other.seasonSlotId, SeasonSlotStatus.COMPLETED);
    expect([elsewhere.statusCode, codeOf(elsewhere)]).toEqual([404, 'SEASON_SLOT_NOT_FOUND']);
    const start = await set(unplayed, SeasonSlotStatus.IN_PROGRESS);
    expect([start.statusCode, codeOf(start)]).toEqual([409, 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED']);
    const finished = await set(seasonSlotId, SeasonSlotStatus.CANCELLED);
    expect([finished.statusCode, codeOf(finished)]).toEqual([409, 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED']);
    expect((await set(unplayed, SeasonSlotStatus.COMPLETED, member.headers)).statusCode).toBe(403);
    await expect(prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: unplayed }, select: { status: true } })).resolves.toEqual({ status: SeasonSlotStatus.SCHEDULED });
  });
});
