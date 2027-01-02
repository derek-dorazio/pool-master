import { ADMIN_SOURCE } from '../../support/fed-facts';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { randomUUID } from 'node:crypto';
import { SeasonSlotStatus, Sport, type Contest, type ContestScoring } from '@poolmaster/shared/domain';
import { createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import type { ContestSettlementService, ContestSettlementSummary } from '../../../packages/core-api/src/modules/contests/contest-settlement-service';
import { integrationSettlementWiring,
  cleanupTestData,
  createTestUser,
  getPrisma,
  integrationAdapters, asJobUnit,
  integrationBackgroundJobs,
  integrationSyncFindings,
  setupIntegrationTests,
  teardownIntegrationTests,
  viaRootAdminWriteRoute,
  viaScoreSyncUnit,
} from '../helpers';
import { enterGolfRound } from '../golf-rounds';
import { recordingDerivations } from '../../support/event-derivations';
import { finishSlotsAndSettle, finishSlotsAndSettleEach, type ContestSettleOutcomes } from '../finish-slots';
import { holdSportEventLock } from '../contest-lock';
import { resultsVersionsSince } from '../results-version';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { expectDefined } from '../../support/expect-defined';
import { recordStatements, statementCounts } from '../statement-log';
import { createEventLifecycleService, createStrokePlayResultService } from '../../../packages/core-api/src/modules/events/wiring';
import { createContestEmailJobs } from '../../../packages/core-api/src/modules/notifications';
import { freshEventEdition } from '../../support/event-edition';
import { fakeLogger } from '../../support/fake-logger';
import type { ContestFinalStandings } from '../../../packages/core-api/src/modules/contests/final-standings';
import { participantLeagueId } from '../../support/participant-league';
import { testDomainEvents } from '../../support/domain-events';
import { sportRowKeys } from '../../support/sport-rows';
import { contestOnEvents, contestTemplateId, entrySlotsCreate, standingSlotOfEventRow } from '../../support/contest-rows';
import { CORRECT_PICK_SCORING, TEST_SCORING, newScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { createEventRounds, createSlottedEvent } from '../../support/slotted-events';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { TEST_TUNING } from '../../support/system-config';

/** When the fixtures' events end, and their contests settle. */
const EVENT_END = new Date('2026-05-31T22:00:00.000Z');

/** The event's slots completed and its contests settled, at its end (18.A). */
const settleEvent = (service: ContestSettlementService, sportEventId: string) => finishSlotsAndSettle(service, sportEventId, { settleAt: EVENT_END });
/** As `settleEvent`, each contest as its own job: one that cannot be settled fails alone (#2631). */
const settleEventEach = (service: ContestSettlementService, sportEventId: string) => finishSlotsAndSettleEach(service, sportEventId, { settleAt: EVENT_END });
/** The contests whose settle job failed for good, sorted, each with whether it failed permanently. */
const failedForGood = (outcome: ContestSettleOutcomes) =>
  outcome.failed.map((failure) => [failure.contestId, failure.error instanceof PermanentBackgroundJobError] as const).sort(([a], [b]) => a.localeCompare(b));

/** Each settled contest's outcome, by contest: [completed, standings written]. */
const outcomes = (summaries: readonly ContestSettlementSummary[]) =>
  Object.fromEntries(summaries.map((summary) => [summary.contestId, [summary.completed, summary.standingsUpserted]]));

beforeAll(() => setupIntegrationTests());
afterEach(() => cleanupTestData());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('pool-master-eux.6: schedule-driven Golf contest settlement', () => {
  it('pool-master-eux.6: freezes final standings, completes the sport event\'s contests, tells the league its final places once per completion, and is idempotent', async () => {
    const prisma = getPrisma();
    // The final places the final results email job reads once the contest completes (#1387).
    const told: Array<{ contestId: string; final: ContestFinalStandings }> = [];
    const jobs = integrationBackgroundJobs();
    const service = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents({ queue: jobs.queue }), ...integrationSettlementWiring() }), viaJobHandler);
    const emailJobs = createContestEmailJobs(integrationAdapters(), { readEmailConfig: () => ({ rescheduleNoticeGapHours: 24 }),
      notices: {
        contestStarted: () => Promise.reject(new Error('No contest started email expected')),
        contestEventChanged: () => Promise.reject(new Error('No event changed email expected')),
        contestResultsCorrected: () => Promise.reject(new Error('No results corrected email expected')),
        contestSettled: async (contest: Contest, final: ContestFinalStandings) => { told.push({ contestId: contest.id, final }); return 1; },
      },
      logger: fakeLogger(),
    });
    const runner = jobs.runWith({ CONTEST_SETTLED_EMAILS: (payload) => emailJobs.contestSettled(payload) });
    const suffix = randomUUID().slice(0, 8);
    const owner = await createTestUser({ displayName: `Golf Settlement ${suffix}` });
    const sport = await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      create: {
        sport: Sport.GOLF,
        ...sportRowKeys(Sport.GOLF),
      },
      update: {},
    });
    const league = await prisma.league.create({
      data: {
        cupName: 'Test Cup', leagueCode: `GST${suffix.toUpperCase()}`,
        name: `Golf Settlement League ${suffix}`,
      },
    });
    await prisma.leagueMembership.create({
      data: {
        leagueId: league.id,
        userId: owner.user.id,
        role: 'COMMISSIONER',
        status: 'ACTIVE',
        joinedAt: new Date(),
      },
    });
    const [squadOne, squadTwo] = await Promise.all([
      prisma.squad.create({
        data: {
          leagueId: league.id,
          createdBy: owner.user.id,
          name: `Settlement One ${suffix}`,
        },
      }),
      prisma.squad.create({
        data: {
          leagueId: league.id,
          createdBy: owner.user.id,
          name: `Settlement Two ${suffix}`,
        },
      }),
    ]);
    const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `Golf Settlement Invitational ${suffix}`, status: 'COMPLETED', slots: [{ startsAt: new Date('2026-05-28T12:00:00.000Z'), endsAt: new Date('2026-05-31T22:00:00.000Z') }] });
    // One at a time: each enters its golfer's round as an upload of its own.
    const participants = [];
    for (const golfer of [
      {
        sportId: sport.id,
        sportEventId: event.id,
        name: `Winner A ${suffix}`,
        scoreToPar: -7,
        strokes: 281,
      },
      {
        sportId: sport.id,
        sportEventId: event.id,
        name: `Counter B ${suffix}`,
        scoreToPar: -2,
        strokes: 286,
      },
      {
        sportId: sport.id,
        sportEventId: event.id,
        name: `Dropped C ${suffix}`,
        scoreToPar: 3,
        strokes: 291,
      },
    ]) participants.push(await createSettlementParticipant(golfer));
    const [directContest, invalidContest, noRuleContest] = await Promise.all([
      createSettlementContest({
        leagueId: league.id,
        sportEventId: event.id,
        name: `Direct Settlement ${suffix}`,
      }),
      prisma.contest.create({
        data: {
          leagueId: league.id,
          ...(await contestOnEvents(prisma, [event.id])),
          name: `Invalid Settlement ${suffix}`,
          status: 'ACTIVE',
          contestType: 'TIERED',
        },
      }),
      // #246: a roster contest whose scoring scores no participant is skipped rather than
      // settled under an assumed direction.
      createSettlementContest({
        leagueId: league.id,
        sportEventId: event.id,
        name: `No Rule Settlement ${suffix}`,
        scoring: CORRECT_PICK_SCORING,
      }),
    ]);
    const directEntries = await createSettlementEntries({
      contestId: directContest.id,
      sportEventId: event.id,
      squadOneId: squadOne.id,
      squadTwoId: squadTwo.id,
      participants: participants.map((participant) => participant.id),
    });

    const firstRun = await settleEventEach(service, event.id);
    const first = firstRun.settled;

    // The two it cannot score fail their own jobs for good, so Activity shows them (#2631).
    expect(outcomes(first)).toEqual({ [directContest.id]: [true, 2] });
    const cannotScore = [[invalidContest.id, true] as const, [noRuleContest.id, true] as const].sort(([a], [b]) => a.localeCompare(b));
    expect(failedForGood(firstRun)).toEqual(cannotScore);
    const statuses = await prisma.contest.findMany({
      where: { id: { in: [directContest.id, invalidContest.id, noRuleContest.id] } },
      select: { id: true, status: true, endsAt: true },
    });
    expect(Object.fromEntries(statuses.map((contest) => [contest.id, contest.status]))).toEqual({
      [directContest.id]: 'COMPLETED',
      [invalidContest.id]: 'ACTIVE',
      [noRuleContest.id]: 'ACTIVE',
    });
    expect(statuses.find((contest) => contest.id === directContest.id)?.endsAt)
      .toEqual(new Date('2026-05-31T22:00:00.000Z'));
    await expect(prisma.contestEntryStanding.count({ where: { contestId: noRuleContest.id } })).resolves.toBe(0);
    // Each squad's finish in the contest, written by the championship's one writer under the
    // contest's league and year; when it settled is the contest's own settled time (#2022).
    await expect(prisma.contestSquadFinish.findMany({
      where: { contestId: { in: [directContest.id, invalidContest.id, noRuleContest.id] } },
      orderBy: { place: 'asc' },
      select: { contestId: true, squadId: true, leagueId: true, championshipYear: true, place: true, tiedCount: true, rankedEntryCount: true },
    })).resolves.toEqual([
      { contestId: directContest.id, squadId: squadOne.id, leagueId: league.id, championshipYear: directContest.championshipYear, place: 1, tiedCount: 1, rankedEntryCount: 2 },
      { contestId: directContest.id, squadId: squadTwo.id, leagueId: league.id, championshipYear: directContest.championshipYear, place: 2, tiedCount: 1, rankedEntryCount: 2 },
    ]);
    await expect(prisma.contest.findUniqueOrThrow({ where: { id: directContest.id }, select: { settledAt: true } })).resolves.toEqual({ settledAt: EVENT_END });
    await runner.drain();
    expect(told).toEqual([{
      contestId: directContest.id,
      final: {
        scoringDefinitionId: 'STROKES_TO_PAR_TOTAL',
        entries: [
          { entryId: directEntries.winner.id, entryName: 'Winner', squadId: squadOne.id, squadName: squadOne.name, position: 1, displayPosition: '1', score: -9 },
          { entryId: directEntries.runnerUp.id, entryName: 'Runner Up', squadId: squadTwo.id, squadName: squadTwo.name, position: 2, displayPosition: '2', score: 1 },
        ],
      },
    }]);

    const readStandings = async () => (await prisma.contestEntryStanding.findMany({
      where: { contestId: directContest.id },
      orderBy: { position: 'asc' },
    })).map((standing) => ({
      contestEntryId: standing.contestEntryId,
      totalScore: standing.totalScore,
      position: standing.position,
      displayPosition: standing.displayPosition,
      scoredPickCount: standing.scoredPickCount,
    }));
    const frozen = [
      {
        contestEntryId: directEntries.winner.id,
        totalScore: -9,
        position: 1,
        displayPosition: '1',
        scoredPickCount: 3,
      },
      {
        contestEntryId: directEntries.runnerUp.id,
        totalScore: 1,
        position: 2,
        displayPosition: '2',
        scoredPickCount: 2,
      },
    ];
    await expect(readStandings()).resolves.toEqual(frozen);

    // #246 — the freeze. A late provider correction (Winner A's -7 becomes +10, which would
    // drop the winner's best-2 total to +1 and tie it with the runner-up) followed by the event
    // being settled again must not rewrite a COMPLETED contest's result.
    await calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), recordingDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit })
      .updateRoundScore(event.id, 1, expectDefined(participants[0], 'winner').id, { strokes: 298, scoreToPar: 10 }, ADMIN_SOURCE);
    const second = await settleEventEach(service, event.id);

    // The COMPLETED contest is not settled again; the two it could not score are tried again, and fail again.
    expect(outcomes(second.settled)).toEqual({});
    expect(failedForGood(second)).toEqual(cannotScore);
    await expect(readStandings()).resolves.toEqual(frozen);
    // #261 — this asserted one `contest.completed` event across both runs. The outcome it
    // stood for, asserted directly: the contest was not completed a second time.
    await expect(prisma.contest.findUniqueOrThrow({
      where: { id: directContest.id },
      select: { status: true, endsAt: true },
    })).resolves.toEqual({ status: 'COMPLETED', endsAt: new Date('2026-05-31T22:00:00.000Z') });
    await runner.drain();
    expect(told).toHaveLength(1);

    // The event's own standings froze at the first settlement too (#713).
    await expect(prisma.contestEntrySlotStanding.count({ where: { contestId: directContest.id, contestSeasonSlotId: await standingSlotOfEventRow(prisma, directContest.id, event.id) } }))
      .resolves.toBe(2);

    // A contest moved back out of COMPLETED is completed again, its total re-summed from its
    // events' frozen standings (#713): the late correction does not reach an event that already
    // settled. No route does that today (the unused reopen endpoint was deleted), so the test
    // moves it directly.
    await prisma.contest.update({ where: { id: directContest.id }, data: { status: 'ACTIVE' } });
    const third = (await settleEventEach(service, event.id)).settled;

    expect(outcomes(third)[directContest.id]).toEqual([true, 2]);
    // Its slot's standings were frozen at the first settlement, so only the totals are written.
    expect(third.find((summary) => summary.contestId === directContest.id)?.slotsSettled).toBe(0);
    const resettled = await readStandings();
    expect(resettled.map((standing) => [standing.totalScore, standing.displayPosition])).toEqual([
      [-9, '1'],
      [1, '2'],
    ]);
    await runner.drain();
    expect(told.map((notice) => notice.contestId)).toEqual([directContest.id, directContest.id]);
    // Still one row per entry: the resettle updated the standings in place.
    await expect(prisma.contestEntryStanding.count({ where: { contestId: directContest.id } })).resolves.toBe(2);
  });
});

describe('golf contest settlement — which contests settle', () => {
  async function seedCompletedEvent() {
    const prisma = getPrisma();
    const suffix = randomUUID().slice(0, 8);
    const sport = await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
      update: {},
    });
    const league = await prisma.league.create({
      data: { cupName: 'Test Cup', leagueCode: `GSD${suffix.toUpperCase()}`, name: `Golf Settlement Draft League ${suffix}` },
    });
    const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `Golf Settlement Draft Open ${suffix}`, status: 'COMPLETED', slots: [{ startsAt: new Date('2026-05-28T12:00:00.000Z'), endsAt: new Date('2026-05-31T22:00:00.000Z') }] });
    await createSettlementParticipant({ sportId: sport.id, sportEventId: event.id, name: `Golfer ${suffix}`, scoreToPar: -3, strokes: 285 });
    return { league, event, suffix };
  }

  it('leaves a never-opened DRAFT contest a draft with no standings when its event completes', async () => {
    const prisma = getPrisma();
    const service = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
    const { league, event, suffix } = await seedCompletedEvent();
    const draft = await createSettlementContest({
      leagueId: league.id,
      sportEventId: event.id,
      name: `Never Opened ${suffix}`,
      status: 'DRAFT',
    });
    const active = await createSettlementContest({ leagueId: league.id, sportEventId: event.id, name: `Running ${suffix}` });

    const summaries = await settleEvent(service, event.id);

    expect(outcomes(summaries)).toEqual({ [active.id]: [true, 0] });
    await expect(prisma.contest.findUniqueOrThrow({ where: { id: draft.id }, select: { status: true } }))
      .resolves.toEqual({ status: 'DRAFT' });
    await expect(prisma.contest.findUniqueOrThrow({ where: { id: active.id }, select: { status: true } }))
      .resolves.toEqual({ status: 'COMPLETED' });
    await expect(prisma.contestEntryStanding.count({ where: { contestId: draft.id } })).resolves.toBe(0);
  });

  it('completes a contest without building its final results email, leaving that to a job that is retried when the email cannot be queued', async () => {
    const prisma = getPrisma();
    const jobs = integrationBackgroundJobs();
    const service = calledVia(createContestSettlementService(integrationAdapters(), fakeLogger(), { domainEvents: testDomainEvents({ queue: jobs.queue }), ...integrationSettlementWiring() }), viaJobHandler);
    // The settled event's live standings job is written with the standings and runs beside the email.
    const runner = jobs.runWith({
      CONTEST_SETTLED_EMAILS: () => Promise.reject(new Error('outbox unavailable')),
      SPORT_EVENT_LIVE_STANDINGS: async () => ({ changedCount: 0 }),
    });
    const { league, event, suffix } = await seedCompletedEvent();
    const active = await createSettlementContest({ leagueId: league.id, sportEventId: event.id, name: `Mail Down ${suffix}` });

    const summaries = await settleEvent(service, event.id);
    await runner.drain();

    expect(summaries.map((summary) => summary.completed)).toEqual([true]);
    await expect(prisma.contest.findUniqueOrThrow({ where: { id: active.id }, select: { status: true } }))
      .resolves.toEqual({ status: 'COMPLETED' });
    await expect(prisma.backgroundJob.findMany({
      where: { type: 'CONTEST_SETTLED_EMAILS' },
      select: { type: true, payload: true, status: true, attempts: true, lastError: true },
    })).resolves.toEqual([
      { type: 'CONTEST_SETTLED_EMAILS', payload: { contestId: active.id }, status: 'QUEUED', attempts: 1, lastError: 'outbox unavailable' },
    ]);
  });

  it('settles nothing while the contest\'s covered slot is still being played, though its event reads COMPLETED', async () => {
    const prisma = getPrisma();
    const service = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
    const { league, event, suffix } = await seedCompletedEvent();
    const active = await createSettlementContest({ leagueId: league.id, sportEventId: event.id, name: `Still Playing ${suffix}` });

    await expect(asJobUnit(() => service.settleContest(active.id, { settleAt: EVENT_END }))).resolves.toEqual({
      contestId: active.id,
      slotsSettled: 0,
      standingsUpserted: 0,
      completed: false,
      waiting: null,
      notLive: false,
    });
    await expect(prisma.contest.findUniqueOrThrow({ where: { id: active.id }, select: { status: true } }))
      .resolves.toEqual({ status: 'ACTIVE' });
  });

  it('settles nothing for a contest that does not exist', async () => {
    const service = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
    const missingId = randomUUID();

    await expect(asJobUnit(() => service.settleContest(missingId, { settleAt: EVENT_END }))).resolves.toEqual({
      contestId: missingId,
      slotsSettled: 0,
      standingsUpserted: 0,
      completed: false,
      waiting: null,
      notLive: false,
    });
  });
});

describe('settling a finished slot — query scaling (18.A)', () => {
  /** A completed golf event in its own league, with `contests` tiered contests on it, each with `entries` entries picking its three golfers. */
  async function seedEvent(contests: number, entries: number) {
    const prisma = getPrisma();
    const suffix = randomUUID().slice(0, 8);
    const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `GQS${suffix.toUpperCase()}`, name: `Golf Scaling League ${suffix}` } });
    const owner = await createTestUser({ displayName: `Golf Scaling ${suffix}` });
    const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `Golf Scaling Open ${suffix}`, status: 'COMPLETED', slots: [{ startsAt: new Date('2026-05-28T12:00:00.000Z'), endsAt: EVENT_END }] });
    const golfers = [];
    for (const [index, scoreToPar] of [-4, -1, 2].entries()) {
      golfers.push(await createSettlementParticipant({ sportId: sport.id, sportEventId: event.id, name: `Scaling Golfer ${index} ${suffix}`, scoreToPar, strokes: 288 + scoreToPar }));
    }
    const contestIds: string[] = [];
    for (let number = 1; number <= contests; number++) {
      const contest = await createSettlementContest({ leagueId: league.id, sportEventId: event.id, name: `Scaling ${suffix} ${number}` });
      for (let entryNumber = 1; entryNumber <= entries; entryNumber++) {
        const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Scaling ${suffix} ${number}.${entryNumber}` } });
        const entry = await prisma.contestEntry.create({
          data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: `Entry ${entryNumber}`, slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date() }) },
        });
        await prisma.contestEntryPick.createMany({ data: golfers.map((golfer) => ({ entryId: entry.id, sportEventParticipantId: golfer.id })) });
      }
      contestIds.push(contest.id);
    }
    const [seasonSlot] = await prisma.sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    const seasonSlotId = expectDefined(seasonSlot).sportLeagueSeasonCompetitionSlotId;
    await setSlotStatusByHand(prisma, [seasonSlotId], SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
    return { event, seasonSlotId, contestIds };
  }

  it('reads the same statements to list a finished slot\'s 20 covering contests as its items as to list 2', async () => {
    const settlement = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
    const jobs = integrationBackgroundJobs();
    const lifecycle = createEventLifecycleService(integrationAdapters(), { goLiveRecheckMs: TEST_TUNING.checkEvery.fastMs, now: () => new Date(), domainEvents: testDomainEvents({ queue: jobs.queue }), contestSettlement: settlement, jobs: jobs.queue, findings: integrationSyncFindings(), goLiveJobs: jobs.queue });
    const list = async ({ event, seasonSlotId, contestIds }: Awaited<ReturnType<typeof seedEvent>>) => {
      const { result, statements } = await recordStatements(() =>
        viaJobHandler(() => asJobUnit(() => lifecycle.listSlotContestsToSettle({ seasonSlotId, sportEventId: event.id, settleAt: EVENT_END.toISOString() }))));
      expect(result.map((item) => item.subject.id).sort((a, b) => String(a).localeCompare(String(b)))).toEqual([...contestIds].sort((a, b) => a.localeCompare(b)));
      return statementCounts(statements);
    };
    const [two, twenty] = [await seedEvent(2, 1), await seedEvent(20, 1)];

    expect(await list(twenty)).toEqual(await list(two));
  });

  it('reads and writes the same statements to settle a contest of 20 entries as one of 2', async () => {
    const settlement = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
    const settle = async ({ contestIds }: Awaited<ReturnType<typeof seedEvent>>) => {
      const { result, statements } = await recordStatements(() => asJobUnit(() => settlement.settleContest(expectDefined(contestIds[0]), { settleAt: EVENT_END })));
      expect(result.completed).toBe(true);
      return statementCounts(statements);
    };
    const [two, twenty] = [await seedEvent(1, 2), await seedEvent(1, 20)];

    expect(await settle(twenty)).toEqual(await settle(two));
  });

  it('settles two contests on one event at once while another writer holds the event\'s lock, and moves no results version: a settle is the contest\'s fact, not the event\'s (#3113)', async () => {
    const settlement = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
    const { event, contestIds } = await seedEvent(2, 1);
    const moved = await resultsVersionsSince([event.id]);
    const holder = holdSportEventLock(getPrisma(), event.id);
    await holder.ready;

    // Each contest's own settle job, both at once, as two runners would take them.
    const settled = await Promise.all(contestIds.map((contestId) => asJobUnit(() => settlement.settleContest(contestId, { settleAt: EVENT_END })))).finally(() => holder.release());

    expect(settled.map((summary) => summary.completed)).toEqual([true, true]);
    await expect(moved()).resolves.toEqual([0]);
  });
});

describe('golf contest settlement — unplayed rounds score 80 strokes', () => {
  it('freezes +8 for each of rounds 3 and 4 on par-72 rounds for a cut golfer and for one the feed never flagged, and scores no draft entry', async () => {
    const prisma = getPrisma();
    const service = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
    const suffix = randomUUID().slice(0, 8);
    const owner = await createTestUser({ displayName: `Golf Unplayed ${suffix}` });
    const sport = await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
      update: {},
    });
    const league = await prisma.league.create({
      data: { cupName: 'Test Cup', leagueCode: `GSU${suffix.toUpperCase()}`, name: `Golf Unplayed League ${suffix}` },
    });
    const squad = await prisma.squad.create({
      data: { leagueId: league.id, createdBy: owner.user.id, name: `Unplayed ${suffix}` },
    });
    const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `Golf Unplayed Classic ${suffix}`, status: 'COMPLETED', slots: [{ startsAt: new Date('2026-05-28T12:00:00.000Z'), endsAt: new Date('2026-05-31T22:00:00.000Z') }] });
    await createEventRounds(prisma, event.id, 4);
    // The leader played all four rounds at 70 on par 72, so every round's par is derivable.
    const leader = await createSettlementParticipant({ sportId: sport.id, sportEventId: event.id, name: `Leader ${suffix}` });
    const cut = await createSettlementParticipant({ sportId: sport.id, sportEventId: event.id, name: `Cut ${suffix}` });
    // Never flagged as cut by the feed: still COMPLETE, two rounds at par, nothing after.
    const unflagged = await createSettlementParticipant({ sportId: sport.id, sportEventId: event.id, name: `Unflagged ${suffix}` });
    // Each round entered as a root admin's upload is, which works out every golfer's standing from
    // their rounds: the leader -8 over four rounds of 70, the cut golfer +2, cut after round 2
    // (ELIMINATED), the unflagged golfer level after two.
    const round = (golfer: { participantId: string }, strokes: number, missedCut?: boolean) => ({ participantId: golfer.participantId, strokes, scoreToPar: strokes - 72, ...(missedCut && { missedCut }) });
    await enterGolfRound(event.id, 1, [round(leader, 70), round(cut, 72), round(unflagged, 72)]);
    await enterGolfRound(event.id, 2, [round(leader, 70), round(cut, 74, true), round(unflagged, 72)]);
    for (const roundNumber of [3, 4]) await enterGolfRound(event.id, roundNumber, [round(leader, 70)]);
    const contest = await prisma.contest.create({
      data: {
        leagueId: league.id,
        ...(await contestOnEvents(prisma, [event.id])),
        name: `Unplayed Settlement ${suffix}`,
        status: 'ACTIVE',
        contestType: 'TIERED',
      },
    });
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
        contestId: contest.id,
        templateId: await contestTemplateId(prisma, contest.id),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: 'TIERED', picksPerTier: 1, countedScores: 2 }),
      },
    });
    const entry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: 'Leader and Cut', slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date() }) },
    });
    const unflaggedEntry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 2, name: 'Leader and Unflagged', slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date() }) },
    });
    // Never submitted: a draft is scored nowhere, 80s or not (#481).
    const draftEntry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 3, name: 'Draft Leader and Cut', slots: await entrySlotsCreate(prisma, contest.id, { status: 'DRAFT' }) },
    });
    await prisma.contestEntryPick.createMany({
      data: [
        { entryId: entry.id, sportEventParticipantId: leader.id },
        { entryId: entry.id, sportEventParticipantId: cut.id },
        { entryId: unflaggedEntry.id, sportEventParticipantId: leader.id },
        { entryId: unflaggedEntry.id, sportEventParticipantId: unflagged.id },
        { entryId: draftEntry.id, sportEventParticipantId: leader.id },
        { entryId: draftEntry.id, sportEventParticipantId: cut.id },
      ],
    });

    await expect(settleEvent(service, event.id)).resolves.toEqual([expect.objectContaining({ completed: true, standingsUpserted: 2 })]);

    // -8 for the leader; +2 played plus +8 for each of rounds 3 and 4 for the cut golfer.
    const standing = await prisma.contestEntryStanding.findFirstOrThrow({
      where: { contestEntryId: entry.id },
    });
    expect(standing.totalScore).toBe(10);
    expect(standing.scoredPickCount).toBe(2);
    // A golfer still marked in the event when it completes, missing rounds 3 and 4, gets their
    // 80s too: -8 for the leader, E plus +16 for them.
    const unflaggedStanding = await prisma.contestEntryStanding.findFirstOrThrow({
      where: { contestEntryId: unflaggedEntry.id },
    });
    expect(unflaggedStanding.totalScore).toBe(8);
    await expect(prisma.contestEntryStanding.findFirst({ where: { contestEntryId: draftEntry.id } })).resolves.toBeNull();
  });
});

/**
 * A golfer on the event's field. With a score, they play the event's one round at it, entered as a
 * root admin's upload is, which works out their standing (its total and score to par).
 */
async function createSettlementParticipant(input: {
  sportId: string;
  sportEventId: string;
  name: string;
  scoreToPar?: number;
  strokes?: number;
}) {
  const prisma = getPrisma();
  const participant = await prisma.sportLeagueParticipant.create({
    data: {
      sportLeagueId: await participantLeagueId(prisma, input.sportId),
      name: input.name,
      participantType: 'INDIVIDUAL',
      status: 'ACTIVE',
    },
  });
  const sportEventParticipant = await prisma.sportEventParticipant.create({
    data: {
      sportEventId: input.sportEventId,
      participantId: participant.id,
    },
  });
  if (input.strokes !== undefined && input.scoreToPar !== undefined) {
    if ((await prisma.sportEventRound.count({ where: { sportEventId: input.sportEventId } })) === 0) await createEventRounds(prisma, input.sportEventId, 1);
    await enterGolfRound(input.sportEventId, 1, [{ participantId: participant.id, strokes: input.strokes, scoreToPar: input.scoreToPar }]);
  }
  return sportEventParticipant;
}

async function createSettlementContest(input: {
  leagueId: string;
  sportEventId: string;
  name: string;
  /** Every real configuration carries a scoring rule (#246); false builds one that does not. */
  /** The rule's stored `config` column; the column's default (`{}`) when omitted. */
  /** How the contest scores; golf's total against par unless a test says otherwise. */
  scoring?: ContestScoring;
  status?: 'DRAFT' | 'OPEN' | 'ACTIVE';
}) {
  const prisma = getPrisma();
  const contest = await prisma.contest.create({
    data: {
      leagueId: input.leagueId,
      ...(await contestOnEvents(prisma, [input.sportEventId])),
      name: input.name,
      status: input.status ?? 'ACTIVE',
      contestType: 'TIERED',
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await newScoringConfigurationId(prisma, input.scoring ?? TEST_SCORING),
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: 'TIERED', picksPerTier: 1, countedScores: 2 }),
    },
  });
  return contest;
}

async function createSettlementEntries(input: {
  contestId: string;
  sportEventId: string;
  squadOneId: string;
  squadTwoId: string;
  participants: string[];
}) {
  const prisma = getPrisma();
  const [winner, runnerUp] = await Promise.all([
    prisma.contestEntry.create({
      data: {
        contestId: input.contestId,
        squadId: input.squadOneId,
        entryNumber: 1,
        name: 'Winner',
        slots: await entrySlotsCreate(prisma, input.contestId, { status: 'SUBMITTED', submittedAt: new Date() }),
      },
    }),
    prisma.contestEntry.create({
      data: {
        contestId: input.contestId,
        squadId: input.squadTwoId,
        entryNumber: 2,
        name: 'Runner Up',
        slots: await entrySlotsCreate(prisma, input.contestId, { status: 'SUBMITTED', submittedAt: new Date() }),
      },
    }),
  ]);
  await prisma.contestEntryPick.createMany({
    data: [
      {
        entryId: winner.id,
        sportEventParticipantId: input.participants[0],
      },
      {
        entryId: winner.id,
        sportEventParticipantId: input.participants[1],
      },
      {
        entryId: winner.id,
        sportEventParticipantId: input.participants[2],
      },
      {
        entryId: runnerUp.id,
        sportEventParticipantId: input.participants[1],
      },
      {
        entryId: runnerUp.id,
        sportEventParticipantId: input.participants[2],
      },
    ],
  });
  return { winner, runnerUp };
}
