/**
 * Recording a random draw (#601) against Postgres: the one transaction that writes the draw
 * row, every dealt pick and every entry's submission, and the guards that keep a contest from
 * being dealt twice or half dealt.
 */
import { TEST_JOB_START, viaCommissioner, viaJobHandler } from '../../support/in-memory-background-jobs';
import { whileTableRefuses } from '../refused-writes';
import { randomUUID } from 'node:crypto';
import { integrationJobUnitOfWork, asJobUnit,
  asWriteRoute,
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationBackgroundJobs,
  integrationSyncFindings,
  withBackgroundJobsFailing,
  integrationEventLifecycle, integrationDrawReceipts, integrationDueSweeps, integrationEmailOutboxDeps, integrationSelectionService, integrationPickWrites, integrationAdapters,
  asRootAdminRequest,
} from '../helpers';
import { moveEventStart } from '../../support/clock-passes';
import { refreshSlotLockRows } from '../../support/lock-rows';
import { holdContestLocks, waitUntilBlockedBy } from '../contest-lock';
import { RosterPickPool } from '@poolmaster/shared/db';
import { BackgroundJobStatus, BackgroundJobType, ContestEntryStatus, ContestStatus, ParticipantType, ContestType, ProviderSyncFindingKind, SeasonSlotStatus, SportEventStatus, contestEntryStatusMoveTo } from '@poolmaster/shared/domain';
import {
  ContestDrawAlreadyRunError,
  ContestDrawEntriesChangedError,
} from '../../../packages/core-api/src/modules/contest-entry-picks';
import { PrismaContestEntryRepository, PrismaContestRepository } from '../../../packages/core-api/src/adapters';
import { createEmailOutbox, EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { SweepstakesAutoDrawScheduler } from '../../../packages/core-api/src/modules/selections/sweepstakes-auto-draw-scheduler';
import { drawSweepstakesJobHandler } from '../../../packages/core-api/src/modules/selections/sweepstakes-draw-job-handler';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { recordStatements, statementCounts, StatementVerb, statementsOn } from '../statement-log';
import { freshEventEdition } from '../../support/event-edition';
import { fakeLogger } from '../../support/fake-logger';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { contestOnEvents, contestTemplateId, coverEvents, entrySlotIdsOfRow } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { contestLiveStandingsJob } from '../../support/live-standings-jobs';
import { testDomainEvents } from '../../support/domain-events';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { sweepstakesDrawReceiptsJobHandler } from '../../../packages/core-api/src/modules/selections/draw-receipts-job-handler';
import { expectSecondRunWritesNothing } from '../run-twice';
import { createSlottedEvent } from '../../support/slotted-events';
import { runnableSweep } from '../../support/runnable-sweep';
import { rowLocksOver } from '../../support/lock-code';
import { drawRecordedOnAnotherConnection } from '../../support/unreachable-states';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

interface DrawFixture {
  contestId: string;
  sportEventId: string;
  /** The event's covered slot, where each entry's one row sits (#2016). */
  contestSeasonSlotId: string;
  userId: string;
  entryIds: [string, string];
  fieldIds: string[];
}

async function seedRandomDrawContest(startDate = new Date('2030-01-01T12:00:00.000Z')): Promise<DrawFixture> {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);

  const user = await prisma.user.create({
    data: {
      email: `draw-${suffix}@integration.test`,
      username: `draw-${suffix}`,
      firstName: 'Draw',
      lastName: 'Commissioner',
      status: 'ACTIVE',
    },
  });
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `DRW${suffix.toUpperCase()}`, name: `Draw League ${suffix}`, iconKey: 'TROPHY' },
  });
  await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() },
  });
  const squads = await Promise.all([1, 2].map((number) => prisma.squad.create({
    data: { leagueId: league.id, name: `Draw Squad ${number} ${suffix}`, createdBy: user.id },
  })));

  const sport = await prisma.sport.upsert({
    where: { sport: 'GOLF' },
    create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
    update: {},
  });
  const sportEvent = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `Draw Event ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: startDate }] });
  const fieldIds: string[] = [];
  for (let index = 0; index < 4; index += 1) {
    const participant = await prisma.sportLeagueParticipant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `Draw Golfer ${index} ${suffix}`, participantType: ParticipantType.INDIVIDUAL  },
    });
    const row = await prisma.sportEventParticipant.create({
      data: { sportEventId: sportEvent.id, participantId: participant.id },
    });
    fieldIds.push(row.id);
  }
  const contest = await prisma.contest.create({
    data: {
      leagueId: league.id,
      ...(await contestOnEvents(prisma, [sportEvent.id])),
      name: `Draw Contest ${suffix}`,
      status: 'OPEN',
      contestType: 'RANDOM_DRAW',
    },
  });
  // A random draw keeps one row per entry (#2016), on the event's covered slot.
  const contestSeasonSlotId = expectDefined((await entrySlotIdsOfRow(prisma, contest.id)).at(0));
  const entries = await Promise.all(squads.map((squad, index) => prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: `Draw Entry ${index} ${suffix}`, slots: { create: { contestSeasonSlotId } } },
  })));
  const [first, second] = entries.map((entry) => entry.id);

  return { contestId: contest.id, sportEventId: sportEvent.id, contestSeasonSlotId, userId: user.id, entryIds: [first, second] as [string, string], fieldIds };
}

function drawOf(fixture: DrawFixture) {
  const [first, second] = fixture.entryIds;
  const [a, b, c, d] = fixture.fieldIds;
  return {
    contestId: fixture.contestId,
    seed: 'integration-seed',
    fieldOrder: [c, a, d, b] as string[],
    entryOrder: [second, first],
    drawnByUserId: fixture.userId,
    pool: RosterPickPool.EVENT_FIELD,
    sportEventId: fixture.sportEventId,
    entries: [
      { entryId: second, dealtIds: [c, d] as string[] },
      { entryId: first, dealtIds: [a, b] as string[] },
    ],
  };
}

describe('ContestEntryPickService.recordDraw', () => {
  it('writes the draw, every dealt pick with its round and deal order, and submits every entry, and the contest then reads as drawn', async () => {
    const prisma = getPrisma();
    const fixture = await seedRandomDrawContest();
    const draw = drawOf(fixture);
    const [first, second] = fixture.entryIds;

    await integrationPickWrites().recordDraw(draw);

    const stored = await prisma.contestDraw.findUniqueOrThrow({ where: { contestId: fixture.contestId } });
    expect(stored).toMatchObject({
      seed: 'integration-seed',
      fieldOrder: draw.fieldOrder,
      entryOrder: [second, first],
      drawnByUserId: fixture.userId,
    });
    const picks = await prisma.contestEntryPick.findMany({
      where: { entry: { contestId: fixture.contestId } },
      orderBy: { pickSequence: 'asc' },
    });
    expect(picks.map((pick) => [pick.entryId, pick.sportEventParticipantId, pick.lineupSlot, pick.pickSequence, pick.isAutoPicked]))
      .toEqual([
        [second, draw.fieldOrder[0], 1, 1, true],
        [first, draw.fieldOrder[1], 1, 2, true],
        [second, draw.fieldOrder[2], 2, 3, true],
        [first, draw.fieldOrder[3], 2, 4, true],
      ]);
    const entries = await prisma.contestEntrySlot.findMany({ where: { contestId: fixture.contestId } });
    expect(entries.map((entry) => entry.status)).toEqual(['SUBMITTED', 'SUBMITTED']);

    const contest = await new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findWithDrawById(fixture.contestId);
    expect(contest?.drawnAt).toEqual(stored.drawnAt);
  });

  it('[leaves-others] ContestEntryPickService.recordDraw answers with the stored draw time, which is also every entry\'s submit time, so the room can show the draw without reading it back (#1196), leaving another contest\'s entries unsubmitted', async () => {
    const prisma = getPrisma();
    const fixture = await seedRandomDrawContest();
    const other = await seedRandomDrawContest();

    const { drawnAt } = await integrationPickWrites().recordDraw(drawOf(fixture));

    const stored = await prisma.contestDraw.findUniqueOrThrow({ where: { contestId: fixture.contestId } });
    expect(drawnAt).toEqual(stored.drawnAt);
    const entries = await prisma.contestEntrySlot.findMany({ where: { contestId: fixture.contestId } });
    expect(entries.map((entry) => entry.submittedAt)).toEqual([drawnAt, drawnAt]);
    const others = await prisma.contestEntrySlot.findMany({ where: { contestId: other.contestId }, select: { status: true, submittedAt: true } });
    expect(others).toHaveLength(2);
    expect(others.every((entry) => entry.submittedAt === null && entry.status !== 'SUBMITTED')).toBe(true);
  });

  it('refuses a second draw of the same contest and writes nothing more', async () => {
    const prisma = getPrisma();
    const fixture = await seedRandomDrawContest();
    const service = integrationPickWrites();
    await service.recordDraw(drawOf(fixture));

    await expect(service.recordDraw({ ...drawOf(fixture), seed: 'second-seed' }))
      .rejects.toBeInstanceOf(ContestDrawAlreadyRunError);

    expect(await prisma.contestEntryPick.count({ where: { entry: { contestId: fixture.contestId } } })).toBe(4);
    expect((await prisma.contestDraw.findUniqueOrThrow({ where: { contestId: fixture.contestId } })).seed).toBe('integration-seed');
  });

  it('refuses a deal that leaves out one of the contest\'s entries, writing no draw, pick or submission', async () => {
    const prisma = getPrisma();
    const fixture = await seedRandomDrawContest();
    const draw = drawOf(fixture);

    await expect(integrationPickWrites().recordDraw({ ...draw, entries: draw.entries.slice(0, 1) }))
      .rejects.toBeInstanceOf(ContestDrawEntriesChangedError);

    expect(await prisma.contestDraw.count({ where: { contestId: fixture.contestId } })).toBe(0);
    expect(await prisma.contestEntryPick.count({ where: { entry: { contestId: fixture.contestId } } })).toBe(0);
    const entries = await prisma.contestEntrySlot.findMany({ where: { contestId: fixture.contestId } });
    expect(entries.map((entry) => entry.status)).toEqual(['DRAFT', 'DRAFT']);
  });

  it('records no draw and deals no pick when the entries\' submit cannot be written, so a contest is never half dealt and can be drawn again', async () => {
    const prisma = getPrisma();
    const fixture = await seedRandomDrawContest();

    await expect(whileTableRefuses(getPrisma(), 'contest_entry_slots', 'UPDATE', () => integrationPickWrites().recordDraw(drawOf(fixture))))
      .rejects.toThrow();

    await expect(prisma.contestDraw.count({ where: { contestId: fixture.contestId } })).resolves.toBe(0);
    await expect(prisma.contestEntryPick.count({ where: { entry: { contestId: fixture.contestId } } })).resolves.toBe(0);
    expect((await prisma.contestEntrySlot.findMany({ where: { contestId: fixture.contestId } })).map((row) => row.status)).toEqual(['DRAFT', 'DRAFT']);
  });

  it('reads a contest that has not been drawn with no draw time', async () => {
    const fixture = await seedRandomDrawContest();

    const contest = await new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findWithDrawById(fixture.contestId);

    expect(contest?.drawnAt).toBeUndefined();
  });
});

describe('ContestEntryPickService.recordDraw writing the draw\'s follow-ups with it (#1969)', () => {
  it('writes the contest\'s leaderboard rebuild with the draw that submits every entry', async () => {
    const fixture = await seedRandomDrawContest();
    const job = contestLiveStandingsJob(fixture.contestId, TEST_JOB_START);

    await integrationPickWrites().recordDraw({ ...drawOf(fixture), jobs: [job] });

    await expect(getPrisma().backgroundJob.findMany({ where: { dedupeKey: job.dedupeKey }, select: { type: true, status: true } }))
      .resolves.toEqual([{ type: 'CONTEST_LIVE_STANDINGS', status: 'QUEUED' }]);
  });

  it('records no draw, pick or submission when the standings job cannot be written, so the contest can be drawn again', async () => {
    const prisma = getPrisma();
    const fixture = await seedRandomDrawContest();

    await expect(withBackgroundJobsFailing('CONTEST_LIVE_STANDINGS', () => integrationPickWrites()
      .recordDraw({ ...drawOf(fixture), jobs: [contestLiveStandingsJob(fixture.contestId, TEST_JOB_START)] }))).rejects.toThrow();

    await expect(prisma.contestDraw.count({ where: { contestId: fixture.contestId } })).resolves.toBe(0);
    await expect(prisma.contestEntryPick.count({ where: { entry: { contestId: fixture.contestId } } })).resolves.toBe(0);
    expect((await prisma.contestEntrySlot.findMany({ where: { contestId: fixture.contestId } })).map((row) => row.status)).toEqual(['DRAFT', 'DRAFT']);
  });
});

describe('a draw racing an entry write', () => {
  it('waits for an entry being created and then refuses the draw as entries changed, leaving no entry submitted without picks', async () => {
    const prisma = getPrisma();
    const fixture = await seedRandomDrawContest();
    const [first] = fixture.entryIds;
    const firstEntry = await prisma.contestEntry.findUniqueOrThrow({ where: { id: first } });

    const holder = holdContestLocks(prisma, [fixture.contestId], (tx) => tx.contestEntry.create({
      data: {
        contestId: fixture.contestId,
        squadId: firstEntry.squadId,
        entryNumber: 2,
        name: 'Late Entry',
        slots: { create: { contestSeasonSlotId: fixture.contestSeasonSlotId } },
      },
    }));
    const holderPid = await holder.ready;
    const draw = integrationPickWrites().recordDraw(drawOf(fixture)).then(() => 'recorded', (error: unknown) => error);
    await waitUntilBlockedBy(prisma, holderPid).finally(() => holder.release());

    expect(await draw).toBeInstanceOf(ContestDrawEntriesChangedError);
    expect(await prisma.contestDraw.count({ where: { contestId: fixture.contestId } })).toBe(0);
    const entries = await prisma.contestEntrySlot.findMany({ where: { contestId: fixture.contestId } });
    expect(entries.map((entry) => entry.status)).toEqual(['DRAFT', 'DRAFT', 'DRAFT']);
  });

  it('makes an entry created while a draw is being recorded wait for it, then refuses the entry because the contest is drawn', async () => {
    const prisma = getPrisma();
    const fixture = await seedRandomDrawContest();
    const [first] = fixture.entryIds;
    const firstEntry = await prisma.contestEntry.findUniqueOrThrow({ where: { id: first } });

    // Another connection recording a draw, holding the contest's lock while it writes the draw's row.
    const holder = holdContestLocks(prisma, [fixture.contestId], (tx) => drawRecordedOnAnotherConnection(tx, { contestId: fixture.contestId, drawnByUserId: fixture.userId }));
    const holderPid = await holder.ready;
    const created = new PrismaContestEntryRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).create({
      contestId: fixture.contestId,
      squadId: firstEntry.squadId,
      nameOf: () => 'Late Entry',
      contestSeasonSlotIds: [fixture.contestSeasonSlotId],
    }, { entriesPerContest: () => null, entriesPerSquad: null });
    await waitUntilBlockedBy(prisma, holderPid).finally(() => holder.release());

    expect(await created).toEqual({ status: 'contestDrawn' });
    expect(await prisma.contestEntry.count({ where: { contestId: fixture.contestId } })).toBe(2);
  });

  it('makes an entry leaving while a draw is being recorded wait for it, then refuses to delete it because the contest is drawn', async () => {
    const prisma = getPrisma();
    const fixture = await seedRandomDrawContest();
    const [first] = fixture.entryIds;

    // Another connection recording a draw, holding the contest's lock while it writes the draw's row.
    const holder = holdContestLocks(prisma, [fixture.contestId], (tx) => drawRecordedOnAnotherConnection(tx, { contestId: fixture.contestId, drawnByUserId: fixture.userId }));
    const holderPid = await holder.ready;
    const deleted = new PrismaContestEntryRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).delete(first);
    await waitUntilBlockedBy(prisma, holderPid).finally(() => holder.release());

    expect(await deleted).toEqual({ status: 'contestDrawn' });
    expect(await prisma.contestEntry.count({ where: { contestId: fixture.contestId } })).toBe(2);
  });
});

describe('sweepstakes receipts, queued by the draw for the lifecycle sweep (#1171)', () => {
  /** The fixture's contest dealing one golfer each, with an owner on each squad, so each entry has someone to send to. */
  async function seedOwnedDraw() {
    const prisma = getPrisma();
    const fixture = await seedRandomDrawContest();
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, fixture.contestId)),
        contestId: fixture.contestId,
        templateId: await contestTemplateId(prisma, fixture.contestId),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 1, countedScores: 1 }),
      },
    });
    const entries = await prisma.contestEntry.findMany({ where: { contestId: fixture.contestId }, select: { squadId: true } });
    const { leagueId } = await prisma.contest.findUniqueOrThrow({ where: { id: fixture.contestId }, select: { leagueId: true } });
    const owners = await Promise.all(entries.map(async ({ squadId }, index) => {
      const suffix = randomUUID().slice(0, 8);
      const owner = await prisma.user.create({
        data: { email: `draw-owner-${suffix}@integration.test`, username: `draw-owner-${suffix}`, firstName: 'Owner', lastName: `${index}`, status: 'ACTIVE' },
      });
      await prisma.leagueMembership.create({ data: { leagueId, userId: owner.id, role: 'MEMBER', status: 'ACTIVE', joinedAt: new Date() } });
      await prisma.squadMembership.create({ data: { leagueId, squadId, userId: owner.id, status: 'ACTIVE', joinedAt: new Date() } });
      return owner.id;
    }));
    return { ...fixture, ownerIds: owners };
  }

  function wiring() {
    const prisma = getAppPrisma();
    const logger = fakeLogger();
    const planEntitlements = integrationPlanEntitlements(prisma);
    const readConfig = () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' });
    const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig, planEntitlements, env: process.env, logger });
    const jobs = integrationBackgroundJobs(prisma);
    const options = { email, appBaseUrl: 'https://app.example.test', planEntitlements, domainEvents: testDomainEvents() };
    const drawReceipts = integrationDrawReceipts(prisma, { logger: logger, ...options });
    // The sweep is built apart, from its due read and the job starter only (#3415).
    const receiptsSweep = integrationDueSweeps(prisma, { jobs: jobs.queue, email, readConfig, logger }).DRAW_RECEIPTS;
    // Made on the first sweep, so a test that only queues the jobs runs none of them.
    let runner: ReturnType<typeof jobs.runWith> | undefined;
    return {
      selections: integrationSelectionService(prisma, { ...options, logger: logger }),
      drawReceipts,
      receiptsSweep,
      /** One receipts sweep as the app runs it (#2853): the sweep queues each draw's job, then the jobs run. */
      sweepReceipts: async () => {
        runner ??= jobs.runWith({ SWEEPSTAKES_DRAW_RECEIPTS: sweepstakesDrawReceiptsJobHandler(drawReceipts) });
        await asJobUnit(() => receiptsSweep.queueDue(new Date()));
        await runner.drain();
      },
    };
  }

  function receiptsOf(contestId: string) {
    return getPrisma().emailMessage.findMany({
      where: { contestId, templateKey: 'CONTEST_ENTRY_COMPLETED' },
      select: { recipientUserId: true },
    });
  }

  it('[leaves-others] PrismaContestRepository.clearDrawReceiptsPending: a recorded draw owes its receipts for the event it dealt, listed as pending until cleared, while another drawn contest still owes its own', async () => {
    const fixture = await seedRandomDrawContest();
    const undrawn = await seedRandomDrawContest();
    const otherDrawn = await seedRandomDrawContest();
    const contests = new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    await integrationPickWrites().recordDraw(drawOf(fixture));
    await integrationPickWrites().recordDraw(drawOf(otherDrawn));

    const pendingIds = await contests.findDrawReceiptsPendingIds();
    expect(pendingIds).toContain(fixture.contestId);
    expect(pendingIds).not.toContain(undrawn.contestId);
    await expect(contests.findDrawReceiptsPendingOf(fixture.contestId)).resolves.toEqual({ contestId: fixture.contestId, sportEventId: fixture.sportEventId, failedAttempts: 0 });
    await expect(contests.findDrawReceiptsPendingOf(undrawn.contestId)).resolves.toBeNull();

    await asWriteRoute(() => contests.clearDrawReceiptsPending([fixture.contestId]));

    expect(await contests.findDrawReceiptsPendingIds()).not.toContain(fixture.contestId);
    await expect(contests.findDrawReceiptsPendingOf(fixture.contestId)).resolves.toBeNull();
    expect((await getPrisma().contestDraw.findUniqueOrThrow({ where: { contestId: fixture.contestId } })).receiptsPendingContestSeasonSlotId).toBeNull();
    await expect(contests.findDrawReceiptsPendingOf(otherDrawn.contestId)).resolves.toEqual({ contestId: otherDrawn.contestId, sportEventId: otherDrawn.sportEventId, failedAttempts: 0 });
  });

  it('lists the draws owing receipts earliest drawn first, and draws made at the same moment by contest id, whatever order they were recorded in', async () => {
    const fixtures = [await seedRandomDrawContest(), await seedRandomDrawContest(), await seedRandomDrawContest()]
      .sort((left, right) => left.contestId.localeCompare(right.contestId));
    const contests = new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    // The lowest contest id drawn last; the other two at one earlier moment, the higher id recorded first.
    const [last, lower, higher] = fixtures;
    for (const fixture of [higher, lower, last]) await integrationPickWrites().recordDraw(drawOf(fixture));
    await getPrisma().contestDraw.updateMany({ where: { contestId: { in: [higher.contestId, lower.contestId] } }, data: { drawnAt: new Date('2026-06-07T20:00:00.000Z') } });
    await getPrisma().contestDraw.update({ where: { contestId: last.contestId }, data: { drawnAt: new Date('2026-06-07T21:00:00.000Z') } });
    const expected = [lower.contestId, higher.contestId, last.contestId];

    const pendingIds = (await contests.findDrawReceiptsPendingIds()).filter((contestId) => expected.includes(contestId));

    expect(pendingIds).toEqual(expected);
  });

  it('[leaves-others] PrismaContestRepository.recordDrawReceiptsFailed counts each failed try on a draw still owing its receipts and lists the count with it, while a cleared draw counts no more and another contest\'s draw counts none', async () => {
    const fixture = await seedRandomDrawContest();
    const other = await seedRandomDrawContest();
    const contests = new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    await integrationPickWrites().recordDraw(drawOf(fixture));
    await integrationPickWrites().recordDraw(drawOf(other));

    await asWriteRoute(() => contests.recordDrawReceiptsFailed([fixture.contestId]));
    await asJobUnit(() => contests.recordDrawReceiptsFailed([fixture.contestId]));

    await expect(contests.findDrawReceiptsPendingOf(fixture.contestId)).resolves.toEqual({ contestId: fixture.contestId, sportEventId: fixture.sportEventId, failedAttempts: 2 });

    await asWriteRoute(() => contests.clearDrawReceiptsPending([fixture.contestId]));
    await asWriteRoute(() => contests.recordDrawReceiptsFailed([fixture.contestId]));

    expect((await getPrisma().contestDraw.findUniqueOrThrow({ where: { contestId: fixture.contestId } })).receiptsFailedAttempts).toBe(2);
    await expect(contests.findDrawReceiptsPendingOf(other.contestId)).resolves.toEqual({ contestId: other.contestId, sportEventId: other.sportEventId, failedAttempts: 0 });
  });

  it('refuses the commissioner\'s draw with 409 CONTEST_DRAW_ENTRIES_CHANGED when an entry joins while it is dealing, dealing nothing and leaving the contest to draw again', async () => {
    const prisma = getPrisma();
    const fixture = await seedOwnedDraw();
    const { selections } = wiring();
    const [first] = fixture.entryIds;
    const firstEntry = await prisma.contestEntry.findUniqueOrThrow({ where: { id: first } });
    // A team entering holds the contest row while its entry is written.
    const entering = holdContestLocks(prisma, [fixture.contestId], (tx) => tx.contestEntry.create({
      data: { contestId: fixture.contestId, squadId: firstEntry.squadId, entryNumber: 2, name: 'Joined Mid-Draw', slots: { create: { contestSeasonSlotId: fixture.contestSeasonSlotId } } },
    }));
    const enteringPid = await entering.ready;

    const draw = asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId }))).then(() => 'drawn', (error: unknown) => error);
    await waitUntilBlockedBy(prisma, enteringPid).finally(() => entering.release());

    expect(await draw).toMatchObject({ code: 'CONTEST_DRAW_ENTRIES_CHANGED', statusCode: 409 });
    expect(await prisma.contestDraw.count({ where: { contestId: fixture.contestId } })).toBe(0);
    expect(await prisma.contestEntryPick.count({ where: { entry: { contestId: fixture.contestId } } })).toBe(0);
  });

  it('writes no job when a draw submits every entry: the contest\'s next board read computes it (#1969, #3114)', async () => {
    const fixture = await seedOwnedDraw();
    const { selections } = wiring();
    const drawnFrom = new Date();

    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));

    expect(fixture.ownerIds.length).toBeGreaterThan(1);
    await expect(getPrisma().backgroundJob.count({ where: { createdAt: { gte: drawnFrom } } })).resolves.toBe(0);
  });

  it('answers the draw without queuing any receipt, then the sweep\'s job queues each entry owner one receipt, and a second sweep queues none', async () => {
    const fixture = await seedOwnedDraw();
    const { selections, sweepReceipts } = wiring();

    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));

    expect(await receiptsOf(fixture.contestId)).toEqual([]);

    await sweepReceipts();

    const sent = (await receiptsOf(fixture.contestId)).map((row) => row.recipientUserId ?? '');
    expect(sent.sort((left, right) => left.localeCompare(right)))
      .toEqual([...fixture.ownerIds].sort((left, right) => left.localeCompare(right)));
    expect(await new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findDrawReceiptsPendingIds()).not.toContain(fixture.contestId);

    await sweepReceipts();

    expect(await receiptsOf(fixture.contestId)).toHaveLength(fixture.ownerIds.length);
  });

  it('counts a failed receipts try that the job\'s rollback undoes, so the sweep\'s retries still stop at the most tries a draw is given', async () => {
    const fixture = await seedOwnedDraw();
    const { selections, sweepReceipts } = wiring();
    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));

    await whileTableRefuses(getPrisma(), 'email_messages', 'INSERT', () => sweepReceipts());

    expect(await receiptsOf(fixture.contestId)).toEqual([]);
    await expect(new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findDrawReceiptsPendingOf(fixture.contestId))
      .resolves.toMatchObject({ contestId: fixture.contestId, failedAttempts: 1 });
  });

  it('counts a failed receipts try when its caller catches the failure and lets its unit of work end without throwing, so the count never depends on a rollback', async () => {
    const fixture = await seedOwnedDraw();
    const { selections, drawReceipts } = wiring();
    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));

    const caught = await whileTableRefuses(getPrisma(), 'email_messages', 'INSERT', () => asWriteRoute(
      () => drawReceipts.sendForContest(fixture.contestId).catch((error: unknown) => error),
    ));

    expect(caught).toBeInstanceOf(Error);
    expect(await receiptsOf(fixture.contestId)).toEqual([]);
    await expect(new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findDrawReceiptsPendingOf(fixture.contestId))
      .resolves.toMatchObject({ contestId: fixture.contestId, failedAttempts: 1 });
  });

  it('queues one receipts job per draw owing them in the same statements however many are owed, and none more while they wait', async () => {
    const [first, second] = await Promise.all([seedOwnedDraw(), seedOwnedDraw()]);
    const { selections, receiptsSweep } = wiring();
    const ours = [first.contestId, second.contestId];
    const queuedForOurs = async () => (await getPrisma().backgroundJob.findMany({ where: { type: 'SWEEPSTAKES_DRAW_RECEIPTS' }, select: { payload: true } }))
      .map(({ payload }) => (payload as { contestId: string }).contestId)
      .filter((contestId) => ours.includes(contestId))
      .sort();

    await asWriteRoute(() => viaCommissioner(first.userId)(() => selections.runDraw({ contestId: first.contestId, actorUserId: first.userId })));
    const { statements: oneOwed } = await recordStatements(() => asJobUnit(() => receiptsSweep.queueDue(new Date())));
    await asWriteRoute(() => viaCommissioner(second.userId)(() => selections.runDraw({ contestId: second.contestId, actorUserId: second.userId })));
    const { statements: twoOwed } = await recordStatements(() => asJobUnit(() => receiptsSweep.queueDue(new Date())));

    // One read of the draws owing receipts and one insert of their jobs, whether one is owed or two.
    expect(statementCounts(twoOwed)).toEqual(statementCounts(oneOwed));
    expect(statementsOn(twoOwed, StatementVerb.INSERT, 'background_jobs')).toHaveLength(1);
    await expect(queuedForOurs()).resolves.toEqual([...ours].sort());
  });

  it('SWEEPSTAKES_DRAW_RECEIPTS [run-twice]: a draw\'s receipts job run again sends no receipt twice and leaves no row the second time', async () => {
    const fixture = await seedOwnedDraw();
    const { selections, drawReceipts } = wiring();
    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));

    const first = await asWriteRoute(() => drawReceipts.sendForContest(fixture.contestId));
    const second = await drawReceipts.sendForContest(fixture.contestId);

    expect(first).toEqual({ changedCount: 1, result: { outcome: 'sent' } });
    expect(second).toBe(DISCARD_BACKGROUND_JOB);
    expect(await receiptsOf(fixture.contestId)).toHaveLength(fixture.ownerIds.length);
  });

  it('queues the receipts of the event the draw dealt, listing its picks, when the sweep runs after that event started and the contest\'s next event is still to come', async () => {
    const prisma = getPrisma();
    const fixture = await seedOwnedDraw();
    const later = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Draw Later Event', status: 'SCHEDULED', slots: [{ startsAt: new Date('2031-01-01T12:00:00.000Z') }] });
    await coverEvents(prisma, fixture.contestId, [later.id]);
    const { selections, sweepReceipts } = wiring();
    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));
    // The drawn event starts before the sweep runs.
    await moveEventStart(prisma, fixture.sportEventId, new Date(Date.now() - 60_000));
    await asWriteRoute(() => asRootAdminRequest(() => integrationEventLifecycle().applySportEventStatusTransition({ sportEventId: fixture.sportEventId, toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'ROOT_ADMIN' } })));

    await sweepReceipts();

    const receipts = await prisma.emailMessage.findMany({
      where: { contestId: fixture.contestId, templateKey: 'CONTEST_ENTRY_COMPLETED' },
      select: { subjectEntrySubmissions: { select: { sportEventId: true } }, textBody: true },
    });
    expect(receipts).toHaveLength(fixture.ownerIds.length);
    // Each receipt is about the drawn submission for the event, recorded in its subject table.
    expect(receipts.every((receipt) => receipt.subjectEntrySubmissions.length === 1 && receipt.subjectEntrySubmissions[0].sportEventId === fixture.sportEventId)).toBe(true);
    expect(receipts.every((receipt) => (receipt.textBody ?? '').includes('Pick 1: Draw Golfer'))).toBe(true);
  });

  it('queues each receipt once even when a sweep queued them but did not clear the mark, so the next sweep sends none again', async () => {
    const fixture = await seedOwnedDraw();
    const { selections, sweepReceipts } = wiring();
    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));

    await selections.sendDrawReceipts({ contestId: fixture.contestId, sportEventId: fixture.sportEventId });
    await sweepReceipts();

    expect(await receiptsOf(fixture.contestId)).toHaveLength(fixture.ownerIds.length);
  });

  it('queues no second receipt when a sweep that kept its mark retries after an entry was renamed, since a draw\'s receipt is keyed on the draw\'s time', async () => {
    const prisma = getPrisma();
    const fixture = await seedOwnedDraw();
    const { selections, sweepReceipts } = wiring();
    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));
    await selections.sendDrawReceipts({ contestId: fixture.contestId, sportEventId: fixture.sportEventId });
    // A rename moves the entry's updatedAt before the next sweep retries the uncleared draw.
    await prisma.contestEntry.updateMany({ where: { contestId: fixture.contestId }, data: { name: 'Renamed After The Draw' } });

    await sweepReceipts();

    expect(await receiptsOf(fixture.contestId)).toHaveLength(fixture.ownerIds.length);
  });
});

describe('the automatic Sweepstakes draw at cutoff (#2700)', () => {
  /** The fixture's contest dealing two golfers each, its event teeing off in `minutes`. */
  async function seedDueDraw(minutes: number, picksPerEntry = 2) {
    const prisma = getPrisma();
    const fixture = await seedRandomDrawContest(new Date(Date.now() + minutes * 60_000));
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, fixture.contestId)),
        contestId: fixture.contestId,
        templateId: await contestTemplateId(prisma, fixture.contestId),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.RANDOM_DRAW, picksPerEntry, countedScores: 1 }),
      },
    });
    return fixture;
  }
  const sweep = () => runnableSweep((sweeps) => new SweepstakesAutoDrawScheduler({ sweeps, now: () => new Date(),
    unitOfWork: integrationJobUnitOfWork(getAppPrisma()),
    contests: new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    jobs: integrationBackgroundJobs().queue,
    jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
  }));
  const drawJobsOf = async (contestIds: readonly string[]) => (await getPrisma().backgroundJob.findMany({
    where: { type: BackgroundJobType.DRAW_SWEEPSTAKES },
    select: { status: true, payload: true },
  })).filter((job) => contestIds.includes((job.payload as { contestId: string }).contestId));
  const handler = () => {
    const prisma = getAppPrisma();
    const logger = fakeLogger();
    const planEntitlements = integrationPlanEntitlements(prisma);
    const run = drawSweepstakesJobHandler(integrationSelectionService(prisma, { logger: logger, planEntitlements, domainEvents: testDomainEvents() }), integrationSyncFindings(prisma), logger);
    // As the job runner calls it, in a job's start scope.
    return (...args: Parameters<typeof run>) => viaJobHandler(() => run(...args));
  };

  beforeEach(() => getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.DRAW_SWEEPSTAKES } }));

  it('queues no draw for a due contest that is not a Sweepstakes, one that has ended, or one nobody has entered, only for the open Sweepstakes beside them', async () => {
    const prisma = getPrisma();
    const due = await seedDueDraw(3);
    const notSweepstakes = await seedDueDraw(3);
    const ended = await seedDueDraw(3);
    const unentered = await seedDueDraw(3);
    await prisma.contest.update({ where: { id: notSweepstakes.contestId }, data: { contestType: ContestType.PICK_EM } });
    await prisma.contest.update({ where: { id: ended.contestId }, data: { status: ContestStatus.COMPLETED } });
    await prisma.contestEntry.deleteMany({ where: { contestId: unentered.contestId } });

    await sweep().runSweep();

    const jobs = await drawJobsOf([due.contestId, notSweepstakes.contestId, ended.contestId, unentered.contestId]);
    expect(jobs).toEqual([{ status: BackgroundJobStatus.QUEUED, payload: { contestId: due.contestId } }]);
  });

  it('queues one DRAW_SWEEPSTAKES job for an undrawn Sweepstakes whose cutoff is within five minutes, none for one further off, and none more on the next tick', async () => {
    const due = await seedDueDraw(3);
    const later = await seedDueDraw(30);

    await sweep().runSweep();
    await sweep().runSweep();

    const jobs = await drawJobsOf([due.contestId, later.contestId]);
    expect(jobs).toEqual([{ status: BackgroundJobStatus.QUEUED, payload: { contestId: due.contestId } }]);
  });

  it('keeps queuing a draw for a live, undrawn Sweepstakes whose lock passed an hour ago, so a draw the worker missed or the field held up still deals it (#3107)', async () => {
    const prisma = getPrisma();
    const stillUndrawn = await seedDueDraw(-60);
    await prisma.contest.update({ where: { id: stillUndrawn.contestId }, data: { status: ContestStatus.ACTIVE } });

    await sweep().runSweep();

    const jobs = await drawJobsOf([stillUndrawn.contestId]);
    expect(jobs).toEqual([{ status: BackgroundJobStatus.QUEUED, payload: { contestId: stillUndrawn.contestId } }]);

    const answer = await asWriteRoute(() => handler()({ contestId: stillUndrawn.contestId }));

    expect(answer).toMatchObject({ changedCount: 1 });
    const picks = await prisma.contestEntryPick.groupBy({ by: ['entryId'], where: { entry: { contestId: stillUndrawn.contestId } }, _count: { _all: true } });
    expect(picks.map((row) => row._count._all)).toEqual([2, 2]);
    const slots = await prisma.contestEntrySlot.findMany({ where: { contestId: stillUndrawn.contestId } });
    expect(slots.map((slot) => slot.status)).toEqual(['SUBMITTED', 'SUBMITTED']);
  });

  it('queues a draw for a Sweepstakes on a synced slot by its lock alone: one the feed calls under way early and one locked more than five minutes ago with the feed silent both draw, one on a cancelled slot does not (#3010, #3078, #3107)', async () => {
    const prisma = getPrisma();
    const syncedSlot = async (contestId: string, data: { startsAt: Date; status: SeasonSlotStatus }) => {
      const rows = await prisma.contestSeasonSlot.findMany({ where: { contestId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
      await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { id: { in: rows.map((row) => row.sportLeagueSeasonCompetitionSlotId) } }, data: { ...data, isTestData: false } });
      // The slot locks five minutes before its posted start, as the lock-time job a moved start queues locks it.
      for (const row of rows) await refreshSlotLockRows(prisma, row.sportLeagueSeasonCompetitionSlotId);
    };
    const earlyFeed = await seedDueDraw(60);
    await syncedSlot(earlyFeed.contestId, { startsAt: new Date(Date.now() + 3 * 60_000), status: SeasonSlotStatus.IN_PROGRESS });
    const started = await seedDueDraw(60);
    await syncedSlot(started.contestId, { startsAt: new Date(Date.now() - 60_000), status: SeasonSlotStatus.SCHEDULED });
    const cancelled = await seedDueDraw(60);
    await syncedSlot(cancelled.contestId, { startsAt: new Date(Date.now() + 3 * 60_000), status: SeasonSlotStatus.CANCELLED });

    await sweep().runSweep();

    const jobs = await drawJobsOf([earlyFeed.contestId, started.contestId, cancelled.contestId]);
    expect(jobs.map((job) => job.payload)).toEqual(expect.arrayContaining([{ contestId: earlyFeed.contestId }, { contestId: started.contestId }]));
    expect(jobs).toHaveLength(2);
  });

  it('deals an undrawn Sweepstakes at its cutoff: every entry dealt its picks and submitted, with no one as its drawer', async () => {
    const prisma = getPrisma();
    const fixture = await seedDueDraw(3);

    const answer = await asWriteRoute(() => handler()({ contestId: fixture.contestId }));

    expect(answer).toMatchObject({ changedCount: 1 });
    expect((await prisma.contestDraw.findUniqueOrThrow({ where: { contestId: fixture.contestId } })).drawnByUserId).toBeNull();
    const picks = await prisma.contestEntryPick.groupBy({ by: ['entryId'], where: { entry: { contestId: fixture.contestId } }, _count: { _all: true } });
    expect(picks.map((row) => row._count._all)).toEqual([2, 2]);
    const slots = await prisma.contestEntrySlot.findMany({ where: { contestId: fixture.contestId } });
    expect(slots.map((slot) => slot.status)).toEqual(['SUBMITTED', 'SUBMITTED']);
  });

  it('[late-data] a last-second entry being written as the draw runs at the lock refuses that draw in its one transaction, dealing nothing, and the sweep\'s next job deals every entry, the late one too, leaving none undealt (#3078)', async () => {
    const prisma = getPrisma();
    const fixture = await seedDueDraw(3, 1);
    const firstEntry = await prisma.contestEntry.findUniqueOrThrow({ where: { id: fixture.entryIds[0] } });
    // The entry, written a moment before the lock on another connection, holds the contest's lock as the draw job starts.
    const holder = holdContestLocks(prisma, [fixture.contestId], (tx) => tx.contestEntry.create({
      data: { contestId: fixture.contestId, squadId: firstEntry.squadId, entryNumber: 2, name: 'Last-second Entry', slots: { create: { contestSeasonSlotId: fixture.contestSeasonSlotId } } },
    }));
    const holderPid = await holder.ready;
    const first = asWriteRoute(() => handler()({ contestId: fixture.contestId })).then(() => 'drawn', (error: unknown) => error);
    await waitUntilBlockedBy(prisma, holderPid).finally(() => holder.release());

    expect(await first).toBeInstanceOf(PermanentBackgroundJobError);
    expect(await prisma.contestDraw.count({ where: { contestId: fixture.contestId } })).toBe(0);
    expect(await prisma.contestEntryPick.count({ where: { entry: { contestId: fixture.contestId } } })).toBe(0);

    // The sweep's next job, a minute later: the contest is still undrawn, so still due.
    await expect(asWriteRoute(() => handler()({ contestId: fixture.contestId }))).resolves.toMatchObject({ changedCount: 1 });
    const picks = await prisma.contestEntryPick.groupBy({ by: ['entryId'], where: { entry: { contestId: fixture.contestId } }, _count: { _all: true } });
    expect(picks.map((row) => row._count._all)).toEqual([1, 1, 1]);
    const slots = await prisma.contestEntrySlot.findMany({ where: { contestId: fixture.contestId } });
    expect(slots.map((slot) => slot.status)).toEqual(['SUBMITTED', 'SUBMITTED', 'SUBMITTED']);
  });

  describe('DRAW_SWEEPSTAKES job', () => {
    it('[run-twice] a second run after it dealt the Sweepstakes deals nothing, submits nothing again and queues nothing', async () => {
      const fixture = await seedDueDraw(3);
      await expect(asWriteRoute(() => handler()({ contestId: fixture.contestId }))).resolves.toMatchObject({ changedCount: 1 });

      await expect(expectSecondRunWritesNothing(() => handler()({ contestId: fixture.contestId }))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    });
  });

  it('leaves a Sweepstakes its commissioner already drew as drawn, queueing and dealing nothing more', async () => {
    const prisma = getPrisma();
    const fixture = await seedDueDraw(3);
    await integrationPickWrites().recordDraw(drawOf(fixture));

    await sweep().runSweep();
    const answer = await asWriteRoute(() => handler()({ contestId: fixture.contestId }));

    expect(await drawJobsOf([fixture.contestId])).toEqual([]);
    expect(answer).toBe(DISCARD_BACKGROUND_JOB);
    expect((await prisma.contestDraw.findUniqueOrThrow({ where: { contestId: fixture.contestId } })).seed).toBe('integration-seed');
  });

  it('raises a SWEEPSTAKES_CANNOT_DRAW error for its event when the field cannot deal every entry, dealing nothing', async () => {
    const prisma = getPrisma();
    const fixture = await seedDueDraw(3, 3);

    await asWriteRoute(() => handler()({ contestId: fixture.contestId }));

    expect(await prisma.contestDraw.count({ where: { contestId: fixture.contestId } })).toBe(0);
    const findings = await prisma.providerSyncFinding.findMany({ where: { kind: ProviderSyncFindingKind.SWEEPSTAKES_CANNOT_DRAW, sportEventId: fixture.sportEventId } });
    expect(findings.map((finding) => [finding.severity, finding.status])).toEqual([['ERROR', 'OPEN']]);
  });

  it('costs the same statements to sweep 2 due Sweepstakes as 20: its one read and one insert of the jobs', async () => {
    const statementsFor = async (contests: number) => {
      // One contest at a time: each seeds its locks in a unit of work of its own (#3080), and twenty
      // at once would wait on each other for the test pool's connections.
      const seeded: Awaited<ReturnType<typeof seedDueDraw>>[] = [];
      for (let contest = 0; contest < contests; contest += 1) seeded.push(await seedDueDraw(3));
      const { statements } = await recordStatements(() => sweep().runSweep());
      // The contests are left behind, no longer due, so the next count sweeps only its own.
      await getPrisma().contest.updateMany({ where: { id: { in: seeded.map((fixture) => fixture.contestId) } }, data: { status: 'COMPLETED' } });
      await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.DRAW_SWEEPSTAKES } });
      return statements.length;
    };

    const few = await statementsFor(2);
    const many = await statementsFor(20);

    expect(many).toBe(few);
  });
});

describe('ContestEntryPickWriter', () => {
  const writer = () => integrationAdapters().contestEntryPickWriter;
  /** The draw `drawOf` deals, as the writer takes it. */
  const drawWrite = (fixture: DrawFixture) => {
    const draw = drawOf(fixture);
    return {
      contestId: draw.contestId,
      seed: draw.seed,
      fieldOrder: draw.fieldOrder,
      entryOrder: draw.entryOrder,
      drawnByUserId: draw.drawnByUserId,
      receiptsPendingContestSeasonSlotId: fixture.contestSeasonSlotId,
      pool: draw.pool,
      picks: draw.entries.flatMap((entry, entryIndex) => entry.dealtIds.map((dealtId, round) => ({
        entryId: entry.entryId, dealtId, lineupSlot: round + 1, pickSequence: round * draw.entries.length + entryIndex + 1,
      }))),
    };
  };

  describe('lockContest', () => {
    it('waits while another transaction holds the contest\'s row lock, and goes on once it commits', async () => {
      const fixture = await seedRandomDrawContest();
      const holder = holdContestLocks(getPrisma(), [fixture.contestId]);
      const holderPid = await holder.ready;

      const locking = asWriteRoute(() => writer().lockContest(fixture.contestId));
      await waitUntilBlockedBy(getPrisma(), holderPid);
      await holder.release();

      await expect(locking).resolves.toBeUndefined();
    });
  });

  describe('findDrawEntryIds', () => {
    it('reads the ids of the contest\'s entries alone, leaving out another contest\'s, and null for a contest that does not exist', async () => {
      const fixture = await seedRandomDrawContest();
      await seedRandomDrawContest();

      const ids = await writer().findDrawEntryIds(fixture.contestId);

      expect([...(ids ?? [])].sort()).toEqual([...fixture.entryIds].sort());
      await expect(writer().findDrawEntryIds(randomUUID())).resolves.toBeNull();
    });
  });

  describe('findDealtSlot', () => {
    it('reads the contest\'s covered slot on the event, and null for an event the contest does not cover', async () => {
      const fixture = await seedRandomDrawContest();
      const other = await seedRandomDrawContest();

      await expect(writer().findDealtSlot(fixture.contestId, fixture.sportEventId)).resolves.toBe(fixture.contestSeasonSlotId);
      await expect(writer().findDealtSlot(fixture.contestId, other.sportEventId)).resolves.toBeNull();
    });
  });

  describe('recordDraw', () => {
    it('writes the draw row owing receipts with every dealt pick auto-picked, and answers alreadyDrawn writing nothing for a second draw of the contest', async () => {
      const prisma = getPrisma();
      const fixture = await seedRandomDrawContest();

      const written = await asWriteRoute(() => writer().recordDraw(drawWrite(fixture)));
      const again = await asWriteRoute(() => writer().recordDraw(drawWrite(fixture)));

      expect(written).toEqual({ drawnAt: expect.any(Date) as unknown });
      expect(again).toBe('alreadyDrawn');
      await expect(prisma.contestDraw.findUniqueOrThrow({ where: { contestId: fixture.contestId }, select: { receiptsPendingContestSeasonSlotId: true } }))
        .resolves.toEqual({ receiptsPendingContestSeasonSlotId: fixture.contestSeasonSlotId });
      const picks = await prisma.contestEntryPick.findMany({ where: { entry: { contestId: fixture.contestId } }, orderBy: { pickSequence: 'asc' } });
      expect(picks.map((pick) => ({ pickSequence: pick.pickSequence, isAutoPicked: pick.isAutoPicked }))).toEqual([1, 2, 3, 4].map((pickSequence) => ({ pickSequence, isAutoPicked: true })));
    });
  });

  describe('moveDealtEntries', () => {
    it('[leaves-others] submits every row of the dealt entries at the draw time with the jobs, leaving another contest\'s entry a draft', async () => {
      const prisma = getPrisma();
      const fixture = await seedRandomDrawContest();
      const other = await seedRandomDrawContest();
      const at = new Date('2026-06-04T15:00:00.000Z');

      await asWriteRoute(() => writer().moveDealtEntries(fixture.entryIds, contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), at, [contestLiveStandingsJob(fixture.contestId, TEST_JOB_START)]));

      const rows = await prisma.contestEntrySlot.findMany({ where: { contestEntryId: { in: [...fixture.entryIds, ...other.entryIds] } }, select: { contestEntryId: true, status: true, submittedAt: true } });
      expect(rows.filter((row) => fixture.entryIds.includes(row.contestEntryId))).toEqual(fixture.entryIds.map((): unknown => expect.objectContaining({ status: ContestEntryStatus.SUBMITTED, submittedAt: at })));
      expect(rows.filter((row) => other.entryIds.includes(row.contestEntryId))).toEqual(other.entryIds.map((): unknown => expect.objectContaining({ status: ContestEntryStatus.DRAFT, submittedAt: null })));
      await expect(prisma.backgroundJob.count({ where: { dedupeKey: contestLiveStandingsJob(fixture.contestId, TEST_JOB_START).dedupeKey } })).resolves.toBe(1);
    });
  });
});
