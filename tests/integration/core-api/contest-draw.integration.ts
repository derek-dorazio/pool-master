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
  integrationEventLifecycle, integrationEmailOutboxDeps, integrationSelectionService, integrationPickWrites, integrationAdapters,
  asRootAdminRequest,
} from '../helpers';
import { moveEventStart } from '../../support/clock-passes';
import { refreshSlotLockRows } from '../../support/lock-rows';
import { holdContestLocks, waitUntilBlockedBy } from '../contest-lock';
import { RosterPickPool } from '@poolmaster/shared/db';
import { JobSchedule, BackgroundJobStatus, BackgroundJobType, ContestEntryStatus, ContestStatus, ParticipantType, ContestType, LeaguePlan, ProviderSyncFindingKind, SeasonSlotStatus, SportEventStatus, contestEntryStatusMoveTo } from '@poolmaster/shared/domain';
import { createEmailOutbox, EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { ContestAutoDrawScheduler } from '../../../packages/core-api/src/modules/selections/contest-auto-draw-scheduler';
import { drawContestJobHandler } from '../../../packages/core-api/src/modules/selections/draw-contest-job-handler';
import { squaresAutomaticDraw } from '../../../packages/core-api/src/modules/selections/squares-automatic-draw';
import { sweepstakesAutomaticDraw } from '../../../packages/core-api/src/modules/selections/sweepstakes-automatic-draw';
import { buildSquaresService } from '../../../packages/core-api/src/composition/services';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { recordStatements } from '../statement-log';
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
import { drawRecordedOnAnotherConnection } from '../../support/unreachable-states';
import { TEST_TUNING } from '../../support/system-config';
import { scheduleDoorOf } from '../../support/job-schedule-doors';
import { makeSquaresDrawable, seedSquaresContest, SQUARES_KICKOFF } from '../squares-fixture';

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

    const contest = await integrationAdapters().contests.findWithDrawById(fixture.contestId);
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
      .rejects.toMatchObject({ code: 'CONTEST_DRAW_ALREADY_RUN' });

    expect(await prisma.contestEntryPick.count({ where: { entry: { contestId: fixture.contestId } } })).toBe(4);
    expect((await prisma.contestDraw.findUniqueOrThrow({ where: { contestId: fixture.contestId } })).seed).toBe('integration-seed');
  });

  it('refuses a deal that leaves out one of the contest\'s entries, writing no draw, pick or submission', async () => {
    const prisma = getPrisma();
    const fixture = await seedRandomDrawContest();
    const draw = drawOf(fixture);

    await expect(integrationPickWrites().recordDraw({ ...draw, entries: draw.entries.slice(0, 1) }))
      .rejects.toMatchObject({ code: 'CONTEST_DRAW_ENTRIES_CHANGED' });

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

    const contest = await integrationAdapters().contests.findWithDrawById(fixture.contestId);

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

    expect(await draw).toMatchObject({ code: 'CONTEST_DRAW_ENTRIES_CHANGED' });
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
    const created = integrationAdapters().contestEntries.create({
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
    const deleted = integrationAdapters().contestEntries.delete(first);
    await waitUntilBlockedBy(prisma, holderPid).finally(() => holder.release());

    expect(await deleted).toEqual({ status: 'contestDrawn' });
    expect(await prisma.contestEntry.count({ where: { contestId: fixture.contestId } })).toBe(2);
  });
});

describe('sweepstakes receipts, sent by the job the draw queues (#1171)', () => {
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
    const readConfig = () => EMAIL_SETTINGS.defaults('prod');
    const { email } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig, planEntitlements, logger, wakesSender: false });
    const jobs = integrationBackgroundJobs(prisma);
    const options = { email, appBaseUrl: 'https://app.example.test', planEntitlements, domainEvents: testDomainEvents() };
    const selections = integrationSelectionService(prisma, { ...options, logger });
    const runner = jobs.runWith({ SWEEPSTAKES_DRAW_RECEIPTS: sweepstakesDrawReceiptsJobHandler(selections) });
    return { selections, runJobs: () => runner.drain() };
  }

  function receiptsOf(contestId: string) {
    return getPrisma().emailMessage.findMany({
      where: { contestId, templateKey: 'CONTEST_ENTRY_COMPLETED' },
      select: { recipientUserId: true },
    });
  }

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

    expect(await draw).toMatchObject({ code: 'CONTEST_DRAW_ENTRIES_CHANGED' });
    expect(await prisma.contestDraw.count({ where: { contestId: fixture.contestId } })).toBe(0);
    expect(await prisma.contestEntryPick.count({ where: { entry: { contestId: fixture.contestId } } })).toBe(0);
  });

  /** The receipts jobs of one contest's draw. */
  async function receiptsJobsOf(contestId: string) {
    return getPrisma().backgroundJob.findMany({
      where: { type: BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS, payload: { path: ['contestId'], equals: contestId } },
      select: { status: true, attempts: true, payload: true },
    });
  }

  it('queues one receipts job with the draw and no other job, naming the event it dealt, and emails nobody inside the request', async () => {
    const fixture = await seedOwnedDraw();
    const { selections } = wiring();
    const drawnFrom = new Date();

    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));

    expect(fixture.ownerIds.length).toBeGreaterThan(1);
    expect(await receiptsJobsOf(fixture.contestId)).toEqual([{ status: BackgroundJobStatus.QUEUED, attempts: 0, payload: { contestId: fixture.contestId, sportEventId: fixture.sportEventId } }]);
    await expect(getPrisma().backgroundJob.count({ where: { createdAt: { gte: drawnFrom } } })).resolves.toBe(1);
    expect(await receiptsOf(fixture.contestId)).toEqual([]);
  });

  it.each([
    ['queued on Pro', LeaguePlan.PRO, null],
    ['kept as not in the plan on Free', LeaguePlan.FREE, 'NOT_IN_PLAN'],
  ])('has each entry\'s receipt %s, where receipts start at Pro (#4545)', async (_case, plan, skipReason) => {
    const fixture = await seedOwnedDraw();
    const { selections, runJobs } = wiring();
    await getPrisma().league.updateMany({ where: { contests: { some: { id: fixture.contestId } } }, data: { plan } });

    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));
    await runJobs();

    await expect(getPrisma().emailMessage.findMany({ where: { contestId: fixture.contestId, templateKey: 'CONTEST_ENTRY_COMPLETED' }, select: { skipReason: true } }))
      .resolves.toEqual(fixture.ownerIds.map(() => ({ skipReason })));
  });

  it('queues no receipts job for a draw that is refused, as the job is written in the draw\'s own transaction', async () => {
    const fixture = await seedOwnedDraw();
    const { selections } = wiring();

    await whileTableRefuses(getPrisma(), 'contest_draws', 'INSERT', () => expect(asWriteRoute(
      () => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })),
    )).rejects.toThrow());

    expect(await receiptsJobsOf(fixture.contestId)).toEqual([]);
  });

  it('emails each entry owner one receipt when the draw\'s job runs', async () => {
    const fixture = await seedOwnedDraw();
    const { selections, runJobs } = wiring();
    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));

    await runJobs();

    const sent = (await receiptsOf(fixture.contestId)).map((row) => row.recipientUserId ?? '');
    expect(sent.sort((left, right) => left.localeCompare(right)))
      .toEqual([...fixture.ownerIds].sort((left, right) => left.localeCompare(right)));
  });

  it('keeps the job of a send that failed queued for another try, with no receipt half sent', async () => {
    const fixture = await seedOwnedDraw();
    const { selections, runJobs } = wiring();
    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));

    await whileTableRefuses(getPrisma(), 'email_messages', 'INSERT', () => runJobs());

    expect(await receiptsOf(fixture.contestId)).toEqual([]);
    expect(await receiptsJobsOf(fixture.contestId)).toMatchObject([{ status: BackgroundJobStatus.QUEUED, attempts: 1 }]);
  });

  it('SWEEPSTAKES_DRAW_RECEIPTS [run-twice]: a draw\'s receipts job run again writes nothing, even after an entry was renamed', async () => {
    const prisma = getPrisma();
    const fixture = await seedOwnedDraw();
    const { selections } = wiring();
    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));
    const run = () => asJobUnit(() => sweepstakesDrawReceiptsJobHandler(selections)({ contestId: fixture.contestId, sportEventId: fixture.sportEventId }));

    await run();
    // A rename moves the entry's updatedAt; a draw's receipt is keyed on the draw's time.
    await prisma.contestEntry.updateMany({ where: { contestId: fixture.contestId }, data: { name: 'Renamed After The Draw' } });
    await expectSecondRunWritesNothing(run);

    expect(await receiptsOf(fixture.contestId)).toHaveLength(fixture.ownerIds.length);
  });

  it('sends only the receipts still missing when its job runs again after part of them went out', async () => {
    const fixture = await seedOwnedDraw();
    const { selections } = wiring();
    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));
    const run = () => asJobUnit(() => sweepstakesDrawReceiptsJobHandler(selections)({ contestId: fixture.contestId, sportEventId: fixture.sportEventId }));
    await run();
    const [missing, ...sent] = fixture.ownerIds;
    await getPrisma().emailMessage.deleteMany({ where: { contestId: fixture.contestId, templateKey: 'CONTEST_ENTRY_COMPLETED', recipientUserId: missing } });

    await run();

    expect(sent.length).toBeGreaterThan(0);
    const received = (await receiptsOf(fixture.contestId)).map((row) => row.recipientUserId);
    expect(received).toHaveLength(fixture.ownerIds.length);
    expect(new Set(received)).toEqual(new Set(fixture.ownerIds));
  });

  it('discards the receipts job of a contest deleted since its draw', async () => {
    const fixture = await seedOwnedDraw();
    const { selections } = wiring();

    await expect(asJobUnit(() => sweepstakesDrawReceiptsJobHandler(selections)({ contestId: randomUUID(), sportEventId: fixture.sportEventId })))
      .resolves.toBe(DISCARD_BACKGROUND_JOB);
  });

  it('lists the picks of the event the draw dealt when the job runs after that event started and the contest\'s next event is still to come', async () => {
    const prisma = getPrisma();
    const fixture = await seedOwnedDraw();
    const later = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Draw Later Event', status: 'SCHEDULED', slots: [{ startsAt: new Date('2031-01-01T12:00:00.000Z') }] });
    await coverEvents(prisma, fixture.contestId, [later.id]);
    const { selections, runJobs } = wiring();
    await asWriteRoute(() => viaCommissioner(fixture.userId)(() => selections.runDraw({ contestId: fixture.contestId, actorUserId: fixture.userId })));
    // The drawn event starts before the job runs.
    await moveEventStart(prisma, fixture.sportEventId, new Date(Date.now() - 60_000));
    await asWriteRoute(() => asRootAdminRequest(() => integrationEventLifecycle().applySportEventStatusTransition({ sportEventId: fixture.sportEventId, toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'ROOT_ADMIN' } })));

    await runJobs();

    const receipts = await prisma.emailMessage.findMany({
      where: { contestId: fixture.contestId, templateKey: 'CONTEST_ENTRY_COMPLETED' },
      select: { subjectEntrySubmissions: { select: { sportEventId: true } }, textBody: true },
    });
    expect(receipts).toHaveLength(fixture.ownerIds.length);
    // Each receipt is about the drawn submission for the event, recorded in its subject table.
    expect(receipts.every((receipt) => receipt.subjectEntrySubmissions.length === 1 && receipt.subjectEntrySubmissions[0].sportEventId === fixture.sportEventId)).toBe(true);
    expect(receipts.every((receipt) => (receipt.textBody ?? '').includes('Pick 1: Draw Golfer'))).toBe(true);
  });
});

describe('the automatic draw at a contest\'s lock (#2700, #4560)', () => {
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
  const sweep = (now: () => Date = () => new Date()) => runnableSweep((sweeps) => new ContestAutoDrawScheduler({ intervalMs: TEST_TUNING.checkEvery.fastMs, sweeps, now,
    unitOfWork: integrationJobUnitOfWork(getAppPrisma()),
    contests: integrationAdapters().contests,
    jobs: scheduleDoorOf(integrationBackgroundJobs().queue, JobSchedule.CONTEST_AUTO_DRAW),
    jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
  }));
  const drawJobsOf = async (contestIds: readonly string[]) => (await getPrisma().backgroundJob.findMany({
    where: { type: BackgroundJobType.DRAW_CONTEST },
    select: { status: true, payload: true },
  })).filter((job) => contestIds.includes((job.payload as { contestId: string }).contestId));
  const handler = (now: () => Date = () => new Date()) => {
    const prisma = getAppPrisma();
    const logger = fakeLogger();
    const planEntitlements = integrationPlanEntitlements(prisma);
    const run = drawContestJobHandler(integrationAdapters(prisma).contests, {
      [ContestType.SQUARES]: squaresAutomaticDraw(buildSquaresService(integrationAdapters(prisma), { now, logger }), logger),
      [ContestType.RANDOM_DRAW]: sweepstakesAutomaticDraw(integrationSelectionService(prisma, { logger: logger, planEntitlements, domainEvents: testDomainEvents() }), integrationSyncFindings(prisma), logger),
    }, now);
    // As the job runner calls it, in a job's start scope.
    return (...args: Parameters<typeof run>) => viaJobHandler(() => run(...args));
  };

  beforeEach(() => getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.DRAW_CONTEST } }));

  /** A squares board with the rules its create writes, and its lock. */
  async function seedDueBoard() {
    const fixture = await seedSquaresContest();
    await makeSquaresDrawable(fixture);
    await asWriteRoute(() => integrationAdapters().squares.claim({ contestId: fixture.contestId, contestEntryId: fixture.entryIds[0], rowIndex: 0, columnIndex: 0, claimedByUserId: fixture.userId, maxSquaresPerEntry: 10 }));
    return fixture;
  }

  it('draws a squares board and a Sweepstakes that reached their locks undrawn by the one sweep and job, leaving alone one of each drawn by hand before', async () => {
    const prisma = getPrisma();
    const [board, drawnBoard] = [await seedDueBoard(), await seedDueBoard()];
    const [sweepstakes, drawnSweepstakes] = [await seedDueDraw(3), await seedDueDraw(3)];
    const digits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    await asWriteRoute(() => integrationAdapters().squares.recordDraw({ contestId: drawnBoard.contestId, seed: 'by-hand', rowDigits: digits, columnDigits: digits, drawnByUserId: drawnBoard.userId, drawnAt: new Date() }));
    await integrationPickWrites().recordDraw(drawOf(drawnSweepstakes));
    const atBoardLock = () => board.locksAt;
    const contestIds = [board, drawnBoard, sweepstakes, drawnSweepstakes].map((fixture) => fixture.contestId);

    await sweep(atBoardLock).runSweep();

    const queued = (await drawJobsOf(contestIds)).map((job) => (job.payload as { contestId: string }).contestId);
    expect([...queued].sort()).toEqual([board.contestId, sweepstakes.contestId].sort());
    for (const contestId of contestIds) await asWriteRoute(() => handler(atBoardLock)({ contestId }));

    const squaresDraws = await prisma.contestSquaresDraw.findMany({ where: { contestId: { in: contestIds } }, select: { contestId: true, drawnByUserId: true } });
    expect(new Map(squaresDraws.map((draw) => [draw.contestId, draw.drawnByUserId]))).toEqual(new Map([[board.contestId, null], [drawnBoard.contestId, drawnBoard.userId]]));
    const deals = await prisma.contestDraw.findMany({ where: { contestId: { in: contestIds } }, select: { contestId: true, drawnByUserId: true } });
    expect(new Map(deals.map((draw) => [draw.contestId, draw.drawnByUserId]))).toEqual(new Map([[sweepstakes.contestId, null], [drawnSweepstakes.contestId, drawnSweepstakes.userId]]));

    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.DRAW_CONTEST } });
    await sweep(atBoardLock).runSweep();
    expect(await drawJobsOf(contestIds)).toEqual([]);
  });

  it('[leaves-others] PrismaContestRepository.findDueForDraw answers the locked Sweepstakes alone, not one whose lock is moved later, and that one once its new lock passes', async () => {
    const prisma = getPrisma();
    const due = await seedDueDraw(3);
    const moved = await seedDueDraw(3);
    await moveEventStart(prisma, moved.sportEventId, new Date(Date.now() + 2 * 60 * 60_000));
    const { contests } = integrationAdapters();

    const now = await contests.findDueForDraw(new Date());
    expect(now).toContain(due.contestId);
    expect(now).not.toContain(moved.contestId);
    expect(await contests.findDueForDrawById(due.contestId, new Date())).toMatchObject({ id: due.contestId, contestType: ContestType.RANDOM_DRAW });
    expect(await contests.findDueForDrawById(moved.contestId, new Date())).toBeNull();
    expect(await contests.findDueForDraw(new Date(Date.now() + 2 * 60 * 60_000))).toEqual(expect.arrayContaining([due.contestId, moved.contestId]));
  });

  it('queues no draw for a due contest of a type with no draw, one that has ended, or one nobody has entered, only for the open Sweepstakes beside them', async () => {
    const prisma = getPrisma();
    const due = await seedDueDraw(3);
    const undrawnType = await seedDueDraw(3);
    const ended = await seedDueDraw(3);
    const unentered = await seedDueDraw(3);
    await prisma.contest.update({ where: { id: undrawnType.contestId }, data: { contestType: ContestType.PICK_EM } });
    await prisma.contest.update({ where: { id: ended.contestId }, data: { status: ContestStatus.COMPLETED } });
    await prisma.contestEntry.deleteMany({ where: { contestId: unentered.contestId } });

    await sweep().runSweep();

    const jobs = await drawJobsOf([due.contestId, undrawnType.contestId, ended.contestId, unentered.contestId]);
    expect(jobs).toEqual([{ status: BackgroundJobStatus.QUEUED, payload: { contestId: due.contestId } }]);
  });

  it('queues one DRAW_CONTEST job for an undrawn Sweepstakes whose cutoff is within five minutes, none for one further off, and none more on the next tick', async () => {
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
      // The slot locks five minutes before its posted start, as the lock-time step of its write locks it.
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

  describe('DRAW_CONTEST job, for a Sweepstakes', () => {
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

  it('keeps queuing a draw for a Sweepstakes its field cannot deal, and deals it once an entry is gone and the field is enough, resolving its finding (#3107)', async () => {
    const prisma = getPrisma();
    const fixture = await seedDueDraw(-60, 3);
    await sweep().runSweep();
    await asWriteRoute(() => handler()({ contestId: fixture.contestId }));
    await prisma.backgroundJob.deleteMany({ where: { type: BackgroundJobType.DRAW_CONTEST } });

    await sweep().runSweep();
    expect(await drawJobsOf([fixture.contestId])).toHaveLength(1);

    // Four golfers deal one entry its three picks.
    await prisma.contestEntry.delete({ where: { id: fixture.entryIds[1] } });
    await expect(asWriteRoute(() => handler()({ contestId: fixture.contestId }))).resolves.toMatchObject({ changedCount: 1 });
    const findings = await prisma.providerSyncFinding.findMany({ where: { kind: ProviderSyncFindingKind.SWEEPSTAKES_CANNOT_DRAW, sportEventId: fixture.sportEventId } });
    expect(findings.map((finding) => finding.status)).toEqual(['RESOLVED']);
  });

  it('costs the same statements to sweep a due squares board and Sweepstakes as ten of each: its two reads and one insert of the jobs', async () => {
    const statementsFor = async (ofEach: number) => {
      // One contest at a time: each seeds its locks in a unit of work of its own (#3080), and twenty
      // at once would wait on each other for the test pool's connections.
      const seeded: string[] = [];
      for (let contest = 0; contest < ofEach; contest += 1) {
        seeded.push((await seedDueDraw(3)).contestId, (await seedSquaresContest()).contestId);
      }
      const { statements } = await recordStatements(() => sweep(() => SQUARES_KICKOFF).runSweep());
      expect(await drawJobsOf(seeded)).toHaveLength(2 * ofEach);
      // The contests are left behind, no longer due, so the next count sweeps only its own.
      await getPrisma().contest.updateMany({ where: { id: { in: seeded } }, data: { status: 'COMPLETED' } });
      await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.DRAW_CONTEST } });
      return statements.length;
    };

    const few = await statementsFor(1);
    const many = await statementsFor(10);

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

  describe('recordDraw', () => {
    it('writes one draw row with every dealt pick auto-picked, and answers alreadyDrawn writing nothing for a second draw of the contest', async () => {
      const prisma = getPrisma();
      const fixture = await seedRandomDrawContest();

      const written = await asWriteRoute(() => writer().recordDraw(drawWrite(fixture)));
      const again = await asWriteRoute(() => writer().recordDraw(drawWrite(fixture)));

      expect(written).toEqual({ drawnAt: expect.any(Date) as unknown });
      expect(again).toBe('alreadyDrawn');
      await expect(prisma.contestDraw.count({ where: { contestId: fixture.contestId } })).resolves.toBe(1);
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
