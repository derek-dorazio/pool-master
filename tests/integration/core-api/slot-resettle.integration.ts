/**
 * Re-settle (18.B, #4553) against Postgres through the app's own routes and job runner: a
 * correction to a settled slot, or a root admin's Re-settle of it, raises the slot's results
 * revision and queues the slot's one settle job; every contest due on the slot at that revision is
 * settled again through the one settlement path, and the job's close resolves the slot's findings
 * once no contest is due.
 */
import { expect } from '@jest/globals';
import type { FindingsListResponse, SlotResettlePreviewResponse, SlotResettleResponse } from '@poolmaster/shared/dto';
import { BackgroundJobStatus, BackgroundJobType, ContestStatus, EmailTemplateKey, JobStartedAs, ProviderSyncFindingAction, ProviderSyncFindingKind, ProviderSyncFindingStatus, SeasonSlotStatus, matchPlaceOf } from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { createMatchRow, readMatchRow, recordFinal, rowSideTeam } from '../../support/match-rows';
import { FED_FACTS } from '../../support/fed-facts';
import { contestOnEvents } from '../../support/contest-rows';
import { cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getPrisma, integrationAdapters, integrationSlotResettles, setupIntegrationTests, teardownIntegrationTests, viaJobUnit, integrationOwners } from '../helpers';
import { get } from '../list-route-seeds';
import { expectConstantQueries, expectSameStatementCount } from '../query-scaling';
import { correctResult, GAMES_PER_WEEK, matchResults, playGames, seasonPlayed, seedSeasonOfTwoWeeks } from '../season-of-two-weeks';
import { beginClosingYearOf } from '../../support/championship-years';
import { whileTableRefuses } from '../refused-writes';
import { raiseSlotResultsRevision, setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { automaticResettlesDueNow } from '../../support/automatic-resettle';
import { holdSportEventLock } from '../contest-lock';
import { resultsVersionsSince } from '../results-version';
import { syncFindingsIn } from '../../support/findings-rows';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The slot's settle jobs still waiting to run. */
const QUEUED_SETTLES = { type: BackgroundJobType.SETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.QUEUED };

/**
 * Both weeks completed and settled, then week 1's first game corrected so the away team won: the
 * entry's home pick is now wrong. The correction raises week 1's results revision to 1 and queues
 * the slot's settle job half an hour out (#3060); a test of a root admin's own Re-settle sets that
 * job aside, so the press is what runs.
 */
async function weekOneCorrected({ automatic = 'setAside' }: { automatic?: 'setAside' | 'waiting' } = {}) {
  const season = await seasonPlayed();
  await season.completeWeek(season.week1);
  await season.completeWeek(season.week2);
  const week1Slot = expectDefined(season.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === season.week1.input.contestSeasonSlotId));
  const game = expectDefined((await integrationOwners().events.sportEventRoundMatches.findResultsBySportEvent(season.event.id)).find((match) => match.id === season.week1.games[0]?.id));
  await correctResult(season.event.id, matchPlaceOf(game), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 24 }, { sideNumber: HOME_SIDE, score: 20 }] });
  await drainBackgroundJobs();
  if (automatic === 'setAside') {
    await expect(getPrisma().backgroundJob.deleteMany({ where: QUEUED_SETTLES })).resolves.toEqual({ count: 1 });
  }
  const admin = await createTestUser({ displayName: 'Re-settle Admin', isRootAdmin: true });
  const resettle = (user = admin) => getApp().inject({
    method: 'POST',
    url: `/api/v1/events/${season.event.id}/slots/${week1Slot.seasonSlotId}/resettle`,
    headers: user.headers,
    payload: {},
  });
  /** Week 1's results revision, and the revision the contest last took week 1 in at. */
  const revisions = async () => {
    const prisma = getPrisma();
    const slot = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: week1Slot.seasonSlotId }, select: { resultsRevision: true } });
    const covered = await prisma.contestSeasonSlot.findUniqueOrThrow({ where: { id: week1Slot.contestSeasonSlotId }, select: { settledResultsRevision: true } });
    return { slot: slot.resultsRevision, settled: covered.settledResultsRevision };
  };
  /** The statuses of week 1's open-or-resolved result-changed findings. */
  const findingStatuses = async () => (await getPrisma().providerSyncFinding.findMany({
    where: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: week1Slot.seasonSlotId },
    select: { status: true },
  })).map((finding) => finding.status);
  /** The emails telling the root admin how the corrected slot's settle ended. */
  const rootAdminEmails = () => getPrisma().emailMessage.findMany({
    where: { templateKey: EmailTemplateKey.SLOT_RESETTLED_AUTOMATICALLY, recipientUserId: admin.user.id },
    orderBy: { createdAt: 'asc' },
    select: { subject: true },
  });
  const correctedEmails = () => getPrisma().emailMessage.findMany({
    where: { templateKey: EmailTemplateKey.CONTEST_RESULTS_CORRECTED, contestId: season.contest.id },
    select: { recipientUserId: true },
  });
  return { ...season, week1Slot, game, admin, resettle, revisions, findingStatuses, rootAdminEmails, correctedEmails };
}

/** Week 1's standings and the contest's totals once the corrected game counts against the entry's pick. */
function expectCorrectedResults(corrected: Awaited<ReturnType<typeof weekOneCorrected>>, after: Awaited<ReturnType<Awaited<ReturnType<typeof weekOneCorrected>>['settled']>>) {
  expect(after.contestStatus).toBe(ContestStatus.COMPLETED);
  expect(after.slotStandings).toEqual(expect.arrayContaining([
    { contestSeasonSlotId: corrected.week1.input.contestSeasonSlotId, totalScore: GAMES_PER_WEEK - 1, position: 1 },
    { contestSeasonSlotId: corrected.week2.input.contestSeasonSlotId, totalScore: GAMES_PER_WEEK, position: 1 },
  ]));
  expect(after.totals).toEqual([{ totalScore: 2 * GAMES_PER_WEEK - 1, position: 1 }]);
}

describe('a root admin re-settles a completed slot whose result changed (18.B)', () => {
  it('raises the slot\'s results revision and runs the slot\'s one settle job as the root admin\'s own: the contest is settled again on the corrected result and stays COMPLETED with its settled time, it takes the slot in at the new revision, its commissioner is emailed, the finding resolves and no root admin is emailed', async () => {
    const corrected = await weekOneCorrected();
    const before = await corrected.settled();
    expect(before.contestStatus).toBe(ContestStatus.COMPLETED);
    await expect(corrected.revisions()).resolves.toEqual({ slot: 1, settled: 0 });
    const prisma = getPrisma();
    const finishesOf = () => prisma.contestSquadFinish.findMany({ where: { contestId: corrected.contest.id }, select: { squadId: true, place: true } });
    const finishesBefore = await finishesOf();
    expect(finishesBefore).toHaveLength(1);
    const { settledAt } = await prisma.contest.findUniqueOrThrow({ where: { id: corrected.contest.id }, select: { settledAt: true } });
    expect(settledAt).toBeInstanceOf(Date);

    const res = await corrected.resettle();
    expect(res.statusCode).toBe(200);
    expect(res.json<SlotResettleResponse>()).toEqual({
      seasonSlotId: corrected.week1Slot.seasonSlotId,
      consequence: { resettles: { contests: 1, leagues: 1 }, undoable: false },
    });
    await drainBackgroundJobs();

    expectCorrectedResults(corrected, await corrected.settled());
    // The finish is written again from the corrected places; when the contest settled stays.
    await expect(finishesOf()).resolves.toEqual(finishesBefore);
    await expect(prisma.contest.findUniqueOrThrow({ where: { id: corrected.contest.id }, select: { settledAt: true } })).resolves.toEqual({ settledAt });
    await expect(corrected.revisions()).resolves.toEqual({ slot: 2, settled: 2 });
    // The Re-settle's record is its job and the job's items: the root admin who asked, and each contest's outcome.
    const jobs = await prisma.backgroundJob.findMany({
      where: { type: BackgroundJobType.SETTLE_SLOT_CONTESTS, startedAs: JobStartedAs.OWN_REQUEST },
      select: { status: true, startedByUserId: true, itemCount: true, itemErrorCount: true, items: { select: { status: true, subjectId: true } } },
    });
    expect(jobs).toEqual([{ status: BackgroundJobStatus.SUCCEEDED, startedByUserId: corrected.admin.user.id, itemCount: 1, itemErrorCount: 0, items: [{ status: 'SUCCEEDED', subjectId: corrected.contest.id }] }]);
    await expect(corrected.correctedEmails()).resolves.toEqual([{ recipientUserId: corrected.commissioner.user.id }]);
    await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.RESOLVED]);
    await expect(corrected.rootAdminEmails()).resolves.toEqual([]);
  });

  it('[run-twice] a second Re-settle of a slot whose results did not change settles its contest again at the newer revision and emails no second "Results corrected": nothing saved changed', async () => {
    const corrected = await weekOneCorrected();
    expect((await corrected.resettle()).statusCode).toBe(200);
    await drainBackgroundJobs();
    const first = await corrected.settled();

    expect((await corrected.resettle()).statusCode).toBe(200);
    await drainBackgroundJobs();

    expect(await corrected.settled()).toEqual(first);
    await expect(corrected.revisions()).resolves.toEqual({ slot: 3, settled: 3 });
    await expect(corrected.correctedEmails()).resolves.toHaveLength(1);
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.SETTLE_SLOT_CONTESTS, startedAs: JobStartedAs.OWN_REQUEST, status: BackgroundJobStatus.SUCCEEDED } })).resolves.toBe(2);
  });

  it('moves no results version on the event: a Re-settle is its contests\' fact, not the event\'s (#3113)', async () => {
    const corrected = await weekOneCorrected();
    const moved = await resultsVersionsSince([corrected.event.id]);

    expect((await corrected.resettle()).statusCode).toBe(200);
    await drainBackgroundJobs();

    expect((await corrected.settled()).totals).toEqual([{ totalScore: 2 * GAMES_PER_WEEK - 1, position: 1 }]);
    await expect(moved()).resolves.toEqual([0]);
  });

  it('settles the contest again to the end while another writer holds the event\'s lock, so a live score write never waits behind a Re-settle (#3113)', async () => {
    const corrected = await weekOneCorrected();
    expect((await corrected.resettle()).statusCode).toBe(200);
    const holder = holdSportEventLock(getPrisma(), corrected.event.id);
    await holder.ready;

    await drainBackgroundJobs().finally(() => holder.release());

    expect((await corrected.settled()).slotStandings).toEqual(expect.arrayContaining([
      { contestSeasonSlotId: corrected.week1.input.contestSeasonSlotId, totalScore: GAMES_PER_WEEK - 1, position: 1 },
    ]));
  });

  it('keeps the contest\'s standings as they were, and the slot due, when saving the revision it was settled at fails: a contest\'s item is one unit of work', async () => {
    const corrected = await weekOneCorrected();
    const before = await corrected.settled();

    const res = await corrected.resettle();
    expect(res.statusCode).toBe(200);
    await whileTableRefuses(getPrisma(), 'contest_season_slots', 'UPDATE', () => drainBackgroundJobs(), 'NEW.settled_results_revision IS DISTINCT FROM OLD.settled_results_revision');

    const after = await corrected.settled();
    expect(after.slotStandings).toEqual(before.slotStandings);
    expect(after.totals).toEqual(before.totals);
    await expect(corrected.revisions()).resolves.toEqual({ slot: 2, settled: 0 });
    await expect(corrected.correctedEmails()).resolves.toEqual([]);
    await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.OPEN]);
  });

  it('resolves every Re-settle finding of the slot, a stats change beside the result change, and leaves another slot\'s open', async () => {
    const corrected = await weekOneCorrected();
    const prisma = getPrisma();
    const finding = await prisma.providerSyncFinding.findFirstOrThrow({ where: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT } });
    const week2SeasonSlotId = expectDefined(corrected.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === corrected.week2.input.contestSeasonSlotId)).seasonSlotId;
    const rest = { severity: finding.severity, sportLeagueId: finding.sportLeagueId, sportEventId: finding.sportEventId, firstSeenAt: finding.firstSeenAt, lastSeenAt: finding.lastSeenAt, statusChangedAt: finding.statusChangedAt };
    await prisma.providerSyncFinding.createMany({
      data: [
        { ...rest, kind: ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT, seasonSlotId: corrected.week1Slot.seasonSlotId },
        { ...rest, kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: week2SeasonSlotId },
      ],
    });

    expect((await corrected.resettle()).statusCode).toBe(200);
    await drainBackgroundJobs();

    const statuses = await prisma.providerSyncFinding.findMany({ select: { kind: true, seasonSlotId: true, status: true } });
    expect(statuses).toEqual(expect.arrayContaining([
      { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: corrected.week1Slot.seasonSlotId, status: ProviderSyncFindingStatus.RESOLVED },
      { kind: ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT, seasonSlotId: corrected.week1Slot.seasonSlotId, status: ProviderSyncFindingStatus.RESOLVED },
      { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: week2SeasonSlotId, status: ProviderSyncFindingStatus.OPEN },
    ]));
  });

  it('[late-data] leaves the slot\'s findings open at the close when its results were corrected again after its contests settled: the contest is due at the newer revision, for the next settle', async () => {
    const corrected = await weekOneCorrected();
    const prisma = getPrisma();
    expect((await corrected.resettle()).statusCode).toBe(200);
    await drainBackgroundJobs();
    await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.RESOLVED]);
    // A correction lands after the job's items and before its close: the revision is raised and the finding is open again.
    await raiseSlotResultsRevision(prisma, [corrected.week1Slot.seasonSlotId]);
    await prisma.providerSyncFinding.updateMany({ where: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT }, data: { status: ProviderSyncFindingStatus.OPEN } });

    await viaJobUnit(() => integrationSlotResettles().closeSlotSettle(
      { seasonSlotId: corrected.week1Slot.seasonSlotId, sportEventId: corrected.event.id, settleAt: new Date().toISOString() },
      { startedAs: JobStartedAs.OWN_REQUEST },
    ));

    await expect(corrected.revisions()).resolves.toEqual({ slot: 3, settled: 2 });
    await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.OPEN]);
  });

  it('a contest whose item failed for good keeps its saved results and the slot\'s finding stays open, its job ending Failed, and a second Re-settle of the slot then settles it and resolves the finding: the way to settle it until a failed item can be retried (#4495)', async () => {
    const corrected = await weekOneCorrected();
    const prisma = getPrisma();
    const before = await corrected.settled();
    expect((await corrected.resettle()).statusCode).toBe(200);
    // The job's list committed its one item, and the item failed for good, its tries spent.
    const job = await prisma.backgroundJob.findFirstOrThrow({ where: QUEUED_SETTLES, select: { id: true } });
    await prisma.backgroundJob.update({ where: { id: job.id }, data: { status: BackgroundJobStatus.RUNNING, step: 'ITEMS', itemCount: 1, attempts: 0, startedAt: new Date(), leaseUntil: null, dedupeKey: null } });
    await prisma.jobItem.create({ data: { jobId: job.id, subjectKind: 'CONTEST', subjectId: corrected.contest.id, name: 'The contest', status: 'FAILED', attempts: 4, completedAt: new Date(), errorType: 'OTHER', lastError: 'connection lost' } });
    await drainBackgroundJobs();

    await expect(prisma.backgroundJob.findUniqueOrThrow({ where: { id: job.id }, select: { status: true, itemErrorCount: true } })).resolves.toEqual({ status: BackgroundJobStatus.FAILED, itemErrorCount: 1 });
    expect(await corrected.settled()).toEqual(before);
    await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.OPEN]);

    expect((await corrected.resettle()).statusCode).toBe(200);
    await drainBackgroundJobs();

    expectCorrectedResults(corrected, await corrected.settled());
    await expect(corrected.revisions()).resolves.toEqual({ slot: 3, settled: 3 });
    await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });

  it('answers 409 CHAMPIONSHIP_YEAR_CLOSED and changes nothing once the championship year has begun to close, before any league has closed it, its preview saying it cannot be re-settled and its finding offering no Re-settle', async () => {
    const corrected = await weekOneCorrected();
    const prisma = getPrisma();
    await beginClosingYearOf(prisma, corrected.event.id);
    const before = await corrected.settled();

    const preview = await get(`/api/v1/events/${corrected.event.id}/slots/${corrected.week1Slot.seasonSlotId}/resettle`, corrected.admin);
    const res = await corrected.resettle();
    const findings = await get('/api/v1/ingestion/findings/', corrected.admin);

    expect(preview.json<SlotResettlePreviewResponse>().canResettle).toBe(false);
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('CHAMPIONSHIP_YEAR_CLOSED');
    const offered = syncFindingsIn(findings.json<FindingsListResponse>()).filter((finding) => finding.kind === ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT).map((finding) => finding.actions);
    expect(offered).toHaveLength(1);
    expect(offered[0]).not.toContain(ProviderSyncFindingAction.RESETTLE);
    await drainBackgroundJobs();
    expect(await corrected.settled()).toEqual(before);
    await expect(prisma.backgroundJob.count({ where: QUEUED_SETTLES })).resolves.toBe(0);
    // The refused request raised no revision.
    await expect(corrected.revisions()).resolves.toEqual({ slot: 1, settled: 0 });
    await expect(prisma.providerSyncFinding.count({ where: { status: ProviderSyncFindingStatus.OPEN } })).resolves.toBe(1);
  });

  it('ends a Re-settle asked for before the championship year began to close and run after it unchanged: every contest keeps its results and stays due on the slot, and the finding stays open', async () => {
    const corrected = await weekOneCorrected();
    const prisma = getPrisma();
    const before = await corrected.settled();
    expect((await corrected.resettle()).statusCode).toBe(200);
    await beginClosingYearOf(prisma, corrected.event.id);

    await drainBackgroundJobs();

    expect(await corrected.settled()).toEqual(before);
    await expect(corrected.revisions()).resolves.toEqual({ slot: 2, settled: 0 });
    await expect(prisma.backgroundJob.findMany({ where: { type: BackgroundJobType.SETTLE_SLOT_CONTESTS, startedAs: JobStartedAs.OWN_REQUEST }, select: { status: true, itemCount: true, changedCount: true } }))
      .resolves.toEqual([{ status: BackgroundJobStatus.SUCCEEDED, itemCount: 1, changedCount: 0 }]);
    await expect(corrected.correctedEmails()).resolves.toEqual([]);
    await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.OPEN]);
  });

  it('previews what the Re-settle then does: the read answers the same consequence as the request, and the job lists every contest counted as an item, in every league', async () => {
    const corrected = await weekOneCorrected();
    const prisma = getPrisma();
    const { leagueId } = await prisma.contest.findUniqueOrThrow({ where: { id: corrected.contest.id }, select: { leagueId: true } });
    const contestIn = async (league: string, name: string) => (await prisma.contest.create({
      data: { leagueId: league, ...(await contestOnEvents(prisma, [corrected.event.id])), name, status: ContestStatus.OPEN, contestType: corrected.contest.contestType },
      select: { id: true },
    }));
    const sameLeague = await contestIn(leagueId, 'Second pool');
    const otherLeague = await prisma.league.create({ data: { cupName: 'Other Cup', leagueCode: 'OTHERRESETTLE', name: 'Other League' }, select: { id: true } });
    const elsewhere = await contestIn(otherLeague.id, 'Other pool');
    const url = `/api/v1/events/${corrected.event.id}/slots/${corrected.week1Slot.seasonSlotId}/resettle`;

    const preview = await get(url, corrected.admin);
    expect(preview.statusCode).toBe(200);
    const res = await corrected.resettle();
    expect(res.statusCode).toBe(200);

    const consequence = { resettles: { contests: 3, leagues: 2 }, undoable: false };
    expect(preview.json<SlotResettlePreviewResponse>()).toEqual({ seasonSlotId: corrected.week1Slot.seasonSlotId, canResettle: true, consequence });
    expect(res.json<SlotResettleResponse>()).toEqual({ seasonSlotId: corrected.week1Slot.seasonSlotId, consequence });
    await drainBackgroundJobs();
    const reached = await prisma.jobItem.findMany({ where: { job: { type: BackgroundJobType.SETTLE_SLOT_CONTESTS, startedAs: JobStartedAs.OWN_REQUEST } }, select: { subjectId: true } });
    expect(new Set(reached.map((item) => item.subjectId))).toEqual(new Set([corrected.contest.id, sameLeague.id, elsewhere.id]));
    expect(reached).toHaveLength(3);
  });

  it('answers 409 SEASON_SLOT_NOT_COMPLETED for a slot still being played', async () => {
    const season = await seasonPlayed();
    const admin = await createTestUser({ displayName: 'Re-settle Admin', isRootAdmin: true });
    const week1Slot = expectDefined(season.contest.coveredSlots[0]);
    const res = await getApp().inject({ method: 'POST', url: `/api/v1/events/${season.event.id}/slots/${week1Slot.seasonSlotId}/resettle`, headers: admin.headers, payload: {} });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('SEASON_SLOT_NOT_COMPLETED');
  });

  it('refuses a league commissioner with 403: Re-settle is a root admin\'s', async () => {
    const corrected = await weekOneCorrected();
    expect((await corrected.resettle(corrected.commissioner)).statusCode).toBe(403);
    await expect(getPrisma().backgroundJob.count({ where: QUEUED_SETTLES })).resolves.toBe(0);
    await expect(corrected.revisions()).resolves.toEqual({ slot: 1, settled: 0 });
  });
});

/** The slot's waiting settle jobs (#3060): what started each and when each is due. */
function waitingSettles() {
  return getPrisma().backgroundJob.findMany({
    where: QUEUED_SETTLES,
    select: { runAt: true, payload: true, startedAs: true, dedupeKey: true },
  });
}

describe('a correction to a settled slot settles it again by itself (#3060, #4553)', () => {
  it('queues the slot\'s one settle job half an hour out, then settles the contest again, tells its commissioner and the root admins, and resolves the finding', async () => {
    const correctedAt = new Date();
    const corrected = await weekOneCorrected({ automatic: 'waiting' });
    const prisma = getPrisma();

    const [waiting] = await waitingSettles();
    expect(waiting).toMatchObject({ dedupeKey: `SETTLE_SLOT_CONTESTS:${corrected.week1Slot.seasonSlotId}`, payload: expect.objectContaining({ seasonSlotId: corrected.week1Slot.seasonSlotId, sportEventId: corrected.event.id }) });
    expect(expectDefined(waiting).runAt.getTime()).toBeGreaterThanOrEqual(correctedAt.getTime() + 30 * 60 * 1000);

    await expect(automaticResettlesDueNow(prisma, { sportEventId: corrected.event.id })).resolves.toBe(1);
    await drainBackgroundJobs();

    expectCorrectedResults(corrected, await corrected.settled());
    await expect(corrected.revisions()).resolves.toEqual({ slot: 1, settled: 1 });
    await expect(corrected.correctedEmails()).resolves.toEqual([{ recipientUserId: corrected.commissioner.user.id }]);
    const told = await prisma.emailMessage.findMany({
      where: { templateKey: EmailTemplateKey.SLOT_RESETTLED_AUTOMATICALLY, recipientUserId: corrected.admin.user.id },
      select: { subject: true, subjectSlotResettles: { select: { seasonSlotId: true, resultsRevision: true } } },
    });
    expect(told).toEqual([{ subject: expect.stringMatching(/^Re-settled automatically: /), subjectSlotResettles: [{ seasonSlotId: corrected.week1Slot.seasonSlotId, resultsRevision: 1 }] }]);
    await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });

  it('queues no second settle for a further correction while the first waits, and a root admin\'s press joins it too, each raising the slot\'s revision', async () => {
    const corrected = await weekOneCorrected({ automatic: 'waiting' });
    const [first] = await waitingSettles();

    await correctResult(corrected.event.id, matchPlaceOf(corrected.game), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 27 }, { sideNumber: HOME_SIDE, score: 20 }] });
    await drainBackgroundJobs();
    expect((await corrected.resettle()).statusCode).toBe(200);

    await expect(waitingSettles()).resolves.toEqual([first]);
    await expect(corrected.revisions()).resolves.toEqual({ slot: 3, settled: 0 });
  });

  it('[stopped-halfway] settles the corrected contest once whichever step a task stopped at: its results are replaced once, its commissioner and the root admins are each emailed once, and the finding resolves', async () => {
    const lapsed = new Date(Date.now() - 60_000);
    const stops = ['after its list committed', 'during an item, whose lease then ended', 'after its last item, before its close', 'during its close, whose lease then ended'] as const;
    for (const stop of stops) {
      await cleanupTestData();
      const corrected = await weekOneCorrected({ automatic: 'waiting' });
      const prisma = getPrisma();
      await expect(automaticResettlesDueNow(prisma, { sportEventId: corrected.event.id })).resolves.toBe(1);
      const job = await prisma.backgroundJob.findFirstOrThrow({ where: QUEUED_SETTLES, select: { id: true } });
      const listCommitted = async () => {
        await prisma.backgroundJob.update({ where: { id: job.id }, data: { status: BackgroundJobStatus.RUNNING, step: 'ITEMS', itemCount: 1, attempts: 0, startedAt: new Date(), leaseUntil: null, dedupeKey: null } });
        return prisma.jobItem.create({ data: { jobId: job.id, subjectKind: 'CONTEST', subjectId: corrected.contest.id, name: 'The contest' } });
      };
      // The whole job run by the app, then its row put back to where it waited on its items: a close commits the job's end with everything else it writes.
      const itemDone = async () => {
        await drainBackgroundJobs();
        await prisma.backgroundJob.update({ where: { id: job.id }, data: { status: BackgroundJobStatus.RUNNING, step: 'ITEMS', completedAt: null, leaseUntil: null, changedCount: null, itemErrorCount: 0 } });
      };
      if (stop === 'after its list committed') await listCommitted();
      if (stop === 'during an item, whose lease then ended') {
        const item = await listCommitted();
        await prisma.jobItem.update({ where: { id: item.id }, data: { status: 'RUNNING', attempts: 1, startedAt: lapsed, leaseUntil: lapsed } });
      }
      if (stop === 'after its last item, before its close') await itemDone();
      if (stop === 'during its close, whose lease then ended') {
        await itemDone();
        await prisma.backgroundJob.update({ where: { id: job.id }, data: { step: 'CLOSE', attempts: 1, leaseUntil: lapsed } });
      }

      await drainBackgroundJobs();

      expectCorrectedResults(corrected, await corrected.settled());
      await expect(corrected.revisions()).resolves.toEqual({ slot: 1, settled: 1 });
      await expect(prisma.backgroundJob.findUniqueOrThrow({ where: { id: job.id }, select: { status: true, itemCount: true, itemErrorCount: true } })).resolves.toEqual({ status: BackgroundJobStatus.SUCCEEDED, itemCount: 1, itemErrorCount: 0 });
      await expect(corrected.correctedEmails()).resolves.toHaveLength(1);
      await expect(corrected.rootAdminEmails()).resolves.toHaveLength(1);
      await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.RESOLVED]);
    }
  });

  /**
   * A game added to week 1 late by the feed, between the two teams of its corrected game: the
   * slot's games no longer complete it. The week stands as one its games completed, unless
   * `completedBy` says a root admin did, who then answers for its being complete.
   */
  async function lateGameAdded(corrected: Awaited<ReturnType<typeof weekOneCorrected>>, { completedBy = 'games' }: { completedBy?: 'games' | 'rootAdmin' } = {}) {
    const prisma = getPrisma();
    if (completedBy === 'games') {
      await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: corrected.week1Slot.seasonSlotId }, data: { statusSetAt: null, statusSetByUserId: null } });
    }
    const played = await readMatchRow(prisma, corrected.game.id);
    return (await createMatchRow(prisma, {
      sportEventId: corrected.event.id, sportEventRoundId: played.sportEventRoundId, sportEventSlotId: (await prisma.sportEventRound.findUniqueOrThrow({ where: { id: played.sportEventRoundId }, select: { sportEventSlotId: true } })).sportEventSlotId, matchNumber: GAMES_PER_WEEK + 1, isNeutralSite: false,
      teams: [rowSideTeam(played, 1), rowSideTeam(played, 2)],
    })).id;
  }

  it('leaves a corrected slot\'s saved standings as they are while its games no longer complete it: the contest stays due, the finding stays open, the root admins are told the slot needs them, and nothing waits in the queue', async () => {
    const corrected = await weekOneCorrected({ automatic: 'waiting' });
    const prisma = getPrisma();
    const before = await corrected.settled();
    await lateGameAdded(corrected);

    await expect(automaticResettlesDueNow(prisma, { sportEventId: corrected.event.id })).resolves.toBe(1);
    await drainBackgroundJobs();

    expect(await corrected.settled()).toEqual(before);
    await expect(corrected.revisions()).resolves.toEqual({ slot: 1, settled: 0 });
    await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.OPEN]);
    await expect(corrected.rootAdminEmails()).resolves.toEqual([{ subject: expect.stringMatching(/^Re-settle needs you: /) }]);
    await expect(corrected.correctedEmails()).resolves.toEqual([]);
    await expect(prisma.backgroundJob.count({ where: QUEUED_SETTLES })).resolves.toBe(0);
  });

  it('settles a corrected slot a root admin completed by hand again whatever its games say: the root admin answers for its being complete', async () => {
    const corrected = await weekOneCorrected({ automatic: 'waiting' });
    const prisma = getPrisma();
    await lateGameAdded(corrected, { completedBy: 'rootAdmin' });

    await expect(automaticResettlesDueNow(prisma, { sportEventId: corrected.event.id })).resolves.toBe(1);
    await drainBackgroundJobs();

    expectCorrectedResults(corrected, await corrected.settled());
    await expect(corrected.revisions()).resolves.toEqual({ slot: 1, settled: 1 });
    await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });

  it('settles a corrected slot again once the write that completes it again queues its settle: the late game\'s final raises the revision, and that settle writes the slot, tells the root admins it was settled again and resolves the finding', async () => {
    const corrected = await weekOneCorrected({ automatic: 'waiting' });
    const prisma = getPrisma();
    const lateId = await lateGameAdded(corrected);
    await expect(automaticResettlesDueNow(prisma, { sportEventId: corrected.event.id })).resolves.toBe(1);
    await drainBackgroundJobs();
    await expect(prisma.backgroundJob.count({ where: QUEUED_SETTLES })).resolves.toBe(0);

    // The feed's final of the late game, written as any result is: the slot's games complete it again, and a result of a settled slot changed.
    const late = expectDefined((await integrationOwners().events.sportEventRoundMatches.findResultsBySportEvent(corrected.event.id)).find((match) => match.id === lateId));
    await recordFinal(matchResults(), corrected.event.id, matchPlaceOf(late), { winnerSideNumber: HOME_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 17 }, { sideNumber: HOME_SIDE, score: 20 }] }, FED_FACTS);
    await drainBackgroundJobs();
    await expect(automaticResettlesDueNow(prisma, { sportEventId: corrected.event.id })).resolves.toBe(1);
    await drainBackgroundJobs();

    expectCorrectedResults(corrected, await corrected.settled());
    const revisions = await corrected.revisions();
    expect(revisions.slot).toBeGreaterThan(1);
    expect(revisions.settled).toBe(revisions.slot);
    await expect(corrected.rootAdminEmails()).resolves.toEqual([{ subject: expect.stringMatching(/^Re-settle needs you: /) }, { subject: expect.stringMatching(/^Re-settled automatically: /) }]);
    await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });

  it('joins two corrections to a slot its games no longer complete into one waiting settle, which settles the slot once its late game is played', async () => {
    const corrected = await weekOneCorrected({ automatic: 'waiting' });
    const prisma = getPrisma();
    const secondGame = expectDefined(corrected.week1.games[1]);
    const lateId = await lateGameAdded(corrected);
    await expect(automaticResettlesDueNow(prisma, { sportEventId: corrected.event.id })).resolves.toBe(1);
    await drainBackgroundJobs();
    const queuedSettles = () => prisma.backgroundJob.count({ where: QUEUED_SETTLES });

    for (const awayScore of [24, 31]) {
      const game = expectDefined((await integrationOwners().events.sportEventRoundMatches.findResultsBySportEvent(corrected.event.id)).find((match) => match.id === secondGame.id));
      await correctResult(corrected.event.id, matchPlaceOf(game), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: awayScore }, { sideNumber: HOME_SIDE, score: 20 }] });
      await drainBackgroundJobs();
    }
    await expect(queuedSettles()).resolves.toBe(1);

    await playGames(corrected.event.id, [lateId]);
    await drainBackgroundJobs();
    await expect(queuedSettles()).resolves.toBe(1);
    await expect(automaticResettlesDueNow(prisma, { sportEventId: corrected.event.id })).resolves.toBe(1);
    await drainBackgroundJobs();

    await expect(queuedSettles()).resolves.toBe(0);
    const revisions = await corrected.revisions();
    expect(revisions.settled).toBe(revisions.slot);
    await expect(corrected.findingStatuses()).resolves.toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });
});

/** The slot named with its Season, as the service reads it. */
async function slotOfSeason(seasonSlotId: string) {
  const { sportLeagueSeasonId } = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { sportLeagueSeasonId: true } });
  return { seasonSlotId, sportLeagueSeasonId };
}

describe('the Re-settle repository on rows that are not there', () => {
  it('answers no contests for a slot that does not exist', async () => {
    const resettles = integrationOwners().contests.contestResettles;

    await expect(resettles.findCandidates({ seasonSlotId: '00000000-0000-4000-8000-000000000000', sportLeagueSeasonId: '00000000-0000-4000-8000-000000000000' })).resolves.toEqual([]);
  });
});

describe('PrismaContestResettleRepository', () => {
  /** Week 1's slot of a season covered by an open, a completed and a draft contest of the season contest's type besides its own. */
  async function contestsOnWeekOne() {
    const season = await seedSeasonOfTwoWeeks();
    const prisma = getPrisma();
    const { leagueId } = await prisma.contest.findUniqueOrThrow({ where: { id: season.contest.id }, select: { leagueId: true } });
    const contest = async (name: string, status: ContestStatus) => (await prisma.contest.create({
      data: { leagueId, ...(await contestOnEvents(prisma, [season.event.id])), name, status, contestType: season.contest.contestType },
      select: { id: true },
    })).id;
    const open = await contest('Open pool', ContestStatus.OPEN);
    const completed = await contest('Completed pool', ContestStatus.COMPLETED);
    const draft = await contest('Draft pool', ContestStatus.DRAFT);
    return { season, seasonSlotId: expectDefined(season.contest.coveredSlots[0]).seasonSlotId, open, completed, draft };
  }
  const resettles = () => integrationOwners().contests.contestResettles;

  describe('findCandidates', () => {
    it('[every-started] reaches every contest on the slot past DRAFT, leaving the draft out', async () => {
      const { season, seasonSlotId, open, completed, draft } = await contestsOnWeekOne();

      const ids = (await resettles().findCandidates(await slotOfSeason(seasonSlotId))).map((candidate) => candidate.contestId);

      expect([...ids].sort()).toEqual([season.contest.id, open, completed].sort());
      expect(ids).not.toContain(draft);
    });

    it('[every-started] answers each contest with the results revision it last took the slot in at, null for one that never has', async () => {
      const { season, seasonSlotId, open, completed } = await contestsOnWeekOne();
      await getPrisma().contestSeasonSlot.updateMany({ where: { contestId: open, sportLeagueSeasonCompetitionSlotId: seasonSlotId }, data: { settledResultsRevision: 2 } });

      const candidates = await resettles().findCandidates(await slotOfSeason(seasonSlotId));

      const takenInAt = new Map(candidates.map((candidate) => [candidate.contestId, candidate.settledResultsRevision]));
      expect([takenInAt.get(season.contest.id), takenInAt.get(open), takenInAt.get(completed)]).toEqual([null, 2, null]);
    });

    it('[one-type-status] reaches only the contests of the named type in the named status', async () => {
      const { season, seasonSlotId, completed } = await contestsOnWeekOne();

      const candidates = await resettles().findCandidates(await slotOfSeason(seasonSlotId), { contestTypes: [season.contest.contestType], status: ContestStatus.COMPLETED });

      expect(candidates.map((candidate) => candidate.contestId)).toEqual([completed]);
    });
  });

  describe('countCandidates', () => {
    it('[every-started] [leaves-others] counts what findCandidates lists across leagues, leaving the draft out', async () => {
      const { season, seasonSlotId } = await contestsOnWeekOne();
      const prisma = getPrisma();
      const otherLeague = await prisma.league.create({ data: { cupName: 'Other Cup', leagueCode: 'OTHERCOUNT', name: 'Other League' }, select: { id: true } });
      await prisma.contest.create({
        data: { leagueId: otherLeague.id, ...(await contestOnEvents(prisma, [season.event.id])), name: 'Other pool', status: ContestStatus.COMPLETED, contestType: season.contest.contestType },
      });

      const counted = await resettles().countCandidates(await slotOfSeason(seasonSlotId));
      const listed = await resettles().findCandidates(await slotOfSeason(seasonSlotId));

      expect(counted).toEqual({ contests: 4, leagues: 2 });
      expect(listed).toHaveLength(counted.contests);
    });

    it('[one-type-status] counts only the contests of the named type in the named status', async () => {
      const { season, seasonSlotId } = await contestsOnWeekOne();

      await expect(resettles().countCandidates(await slotOfSeason(seasonSlotId), { contestTypes: [season.contest.contestType], status: ContestStatus.COMPLETED }))
        .resolves.toEqual({ contests: 1, leagues: 1 });
    });
  });
});

async function seedContestsOnSlot(contests: number) {
  const season = await seedSeasonOfTwoWeeks();
  const prisma = getPrisma();
  const league = await prisma.contest.findUniqueOrThrow({ where: { id: season.contest.id }, select: { leagueId: true } });
  for (let index = 1; index < contests; index += 1) {
    await prisma.contest.create({
      data: { leagueId: league.leagueId, ...(await contestOnEvents(prisma, [season.event.id])), name: `Another pool ${String(index)}`, status: ContestStatus.OPEN, contestType: season.contest.contestType },
    });
  }
  const seasonSlotId = expectDefined(season.contest.coveredSlots[0]).seasonSlotId;
  // Week 1 played: a slot still being played offers only its Final squares contests (#2019).
  const admin = await createTestUser({ displayName: `Re-settle Preview Admin ${String(contests)}`, isRootAdmin: true });
  await setSlotStatusByHand(prisma, [seasonSlotId], SeasonSlotStatus.COMPLETED, admin.user.id);
  return { eventId: season.event.id, seasonSlotId, admin };
}

describe('the Re-settle preview costs the same statements for 2 contests as for 20', () => {
  it('GET a slot\'s Re-settle preview: the same statements for 2 contests on the slot as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/slots/{seasonSlotId}/resettle',
      seed: seedContestsOnSlot,
      call: ({ eventId, seasonSlotId, admin }) => get(`/api/v1/events/${eventId}/slots/${seasonSlotId}/resettle`, admin),
      rowsShown: (response) => response.json<SlotResettlePreviewResponse>().consequence.resettles.contests,
    });
  });
});

describe('the close of a corrected slot\'s settle costs the same statements for 2 contests on the slot as for 20', () => {
  /**
   * The close with no contest settled again: it counts and reads the slot's contests together and
   * tells the root admins of each one left, so a read or a line per contest would show here.
   */
  it('SETTLE_SLOT_CONTESTS closes on 2 contests still due and on 20 in the same statements, naming each to the root admins', async () => {
    await expectSameStatementCount({
      seed: async (contests: number) => {
        const seeded = await seedContestsOnSlot(contests);
        await raiseSlotResultsRevision(getPrisma(), [seeded.seasonSlotId]);
        return seeded;
      },
      call: async ({ eventId, seasonSlotId }) => {
        await viaJobUnit(() => integrationSlotResettles().closeSlotSettle({ seasonSlotId, sportEventId: eventId, settleAt: new Date().toISOString() }, { startedAs: JobStartedAs.FOLLOW_UP }));
        return integrationAdapters().contests.countDueOnSeasonSlot({ seasonSlotId, resultsRevision: 1, finished: true });
      },
      rowsShown: (left) => left,
    });
  });
});
