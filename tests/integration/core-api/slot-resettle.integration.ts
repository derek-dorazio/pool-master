/**
 * Re-settle (18.B) against Postgres through the app's own routes and job runner: a root admin
 * re-settles a COMPLETED Season slot whose result changed after it settled, every contest
 * covering it is settled again through the one settlement path, and the close job resolves the
 * slot's findings on its first look, ten minutes on.
 */
import { expect } from '@jest/globals';
import type { SlotResettlePreviewResponse, SlotResettleResponse } from '@poolmaster/shared/dto';
import { BackgroundJobStatus, BackgroundJobType, ContestStatus, EmailTemplateKey, ProviderSyncFindingKind, ProviderSyncFindingStatus, SeasonSlotStatus, matchPlaceOf } from '@poolmaster/shared/domain';
import { PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters';
import { PrismaContestResettleRepository } from '../../../packages/core-api/src/adapters/prisma-contest-resettle-repository';
import { expectDefined } from '../../support/expect-defined';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { createMatchRow, readMatchRow, rowSideTeam } from '../../support/match-rows';
import { contestOnEvents } from '../../support/contest-rows';
import { cleanupTestData, createTestUser, drainBackgroundJobs, endJobAnswer, getApp, getAppPrisma, getPrisma, integrationSlotResettles, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { get } from '../list-route-seeds';
import { expectConstantQueries, expectSameStatementCount } from '../query-scaling';
import { ResettleOf } from '../../../packages/core-api/src/modules/events/slot-resettle-job-requests';
import { expectAtMostStatements, recordStatements } from '../statement-log';
import { correctResult, GAMES_PER_WEEK, seasonPlayed, seedSeasonOfTwoWeeks } from '../season-of-two-weeks';
import { CLOSED_ON_DEFAULTS } from '../../support/points-profiles';
import { whileTableRefuses } from '../refused-writes';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { automaticResettlesDueNow } from '../../support/automatic-resettle';
import { holdSportEventLock } from '../contest-lock';
import { resultsVersionsSince } from '../results-version';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * Both weeks completed and settled, then week 1's first game corrected so the away team won: the
 * entry's home pick is now wrong. The correction queues the slot's automatic Re-settle half an
 * hour out (#3060); a test of a root admin's own Re-settle sets it aside, so the press is what runs.
 */
async function weekOneCorrected({ automatic = 'setAside' }: { automatic?: 'setAside' | 'waiting' } = {}) {
  const season = await seasonPlayed();
  await season.completeWeek(season.week1);
  await season.completeWeek(season.week2);
  const week1Slot = expectDefined(season.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === season.week1.input.contestSeasonSlotId));
  const game = expectDefined((await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(season.event.id)).find((match) => match.id === season.week1.games[0]?.id));
  await correctResult(season.event.id, matchPlaceOf(game), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 24 }, { sideNumber: HOME_SIDE, score: 20 }] });
  await drainBackgroundJobs();
  if (automatic === 'setAside') {
    await expect(getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.QUEUED } })).resolves.toEqual({ count: 1 });
  }
  const admin = await createTestUser({ displayName: 'Re-settle Admin', isRootAdmin: true });
  const resettle = (user = admin) => getApp().inject({
    method: 'POST',
    url: `/api/v1/events/${season.event.id}/slots/${week1Slot.seasonSlotId}/resettle`,
    headers: user.headers,
    payload: {},
  });
  return { ...season, week1Slot, game, admin, resettle };
}

/** The app's jobs run, then the close job's first look, ten minutes on, made due now and run too. */
async function drainWithCloseJob() {
  await drainBackgroundJobs();
  await getPrisma().backgroundJob.updateMany({
    where: { type: BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS, status: BackgroundJobStatus.QUEUED },
    data: { runAt: new Date() },
  });
  await drainBackgroundJobs();
}

describe('a root admin re-settles a completed slot whose result changed (18.B)', () => {
  it('settles the contest again on the corrected result, keeps it COMPLETED, records when on the contest and the root admin on its job, emails the commissioner and resolves the finding', async () => {
    const corrected = await weekOneCorrected();
    const before = await corrected.settled();
    expect(before.contestStatus).toBe(ContestStatus.COMPLETED);
    const prisma = getPrisma();
    const finishesOf = () => prisma.contestSquadFinish.findMany({ where: { contestId: corrected.contest.id }, select: { squadId: true, place: true } });
    const finishesBefore = await finishesOf();
    expect(finishesBefore).toHaveLength(1);
    const { settledAt } = await prisma.contest.findUniqueOrThrow({ where: { id: corrected.contest.id }, select: { settledAt: true } });
    expect(settledAt).toBeInstanceOf(Date);
    const askedAt = new Date();

    const res = await corrected.resettle();
    expect(res.statusCode).toBe(200);
    expect(res.json<SlotResettleResponse>()).toEqual({
      seasonSlotId: corrected.week1Slot.seasonSlotId,
      consequence: { resettles: { contests: 1, leagues: 1 }, standsYearClosed: { contests: 0, leagues: 0 }, undoable: false },
    });
    await drainWithCloseJob();

    const after = await corrected.settled();
    expect(after.contestStatus).toBe(ContestStatus.COMPLETED);
    expect(after.slotStandings).toEqual(expect.arrayContaining([
      { contestSeasonSlotId: corrected.week1.input.contestSeasonSlotId, totalScore: GAMES_PER_WEEK - 1, position: 1 },
      { contestSeasonSlotId: corrected.week2.input.contestSeasonSlotId, totalScore: GAMES_PER_WEEK, position: 1 },
    ]));
    expect(after.totals).toEqual([{ totalScore: 2 * GAMES_PER_WEEK - 1, position: 1 }]);
    // The finish is written again from the corrected places; its settled time is the contest's, kept below.
    await expect(finishesOf()).resolves.toEqual(finishesBefore);
    // When it settled stays; when it was re-settled is the latest Re-settle's.
    const contest = await prisma.contest.findUniqueOrThrow({ where: { id: corrected.contest.id }, select: { settledAt: true, resettledAt: true } });
    expect(contest.settledAt).toEqual(settledAt);
    expect(expectDefined(contest.resettledAt ?? undefined).getTime()).toBeGreaterThanOrEqual(askedAt.getTime());
    // The Re-settle's record is its jobs: the root admin who asked, and each job's outcome. The
    // slot job queues its two follow-up jobs together, so they can share a creation time and their
    // order is not asserted.
    const jobs = await prisma.backgroundJob.findMany({
      where: { type: { in: [BackgroundJobType.RESETTLE_SLOT_CONTESTS, BackgroundJobType.RESETTLE_CONTEST, BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS] } },
      select: { type: true, status: true, startedByUserId: true },
    });
    expect(jobs).toHaveLength(3);
    expect(jobs).toEqual(expect.arrayContaining([
      { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.SUCCEEDED, startedByUserId: corrected.admin.user.id },
      { type: BackgroundJobType.RESETTLE_CONTEST, status: BackgroundJobStatus.SUCCEEDED, startedByUserId: null },
      { type: BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS, status: BackgroundJobStatus.SUCCEEDED, startedByUserId: null },
    ]));
    await expect(prisma.emailMessage.findMany({
      where: { templateKey: EmailTemplateKey.CONTEST_RESULTS_CORRECTED, contestId: corrected.contest.id },
      select: { recipientUserId: true },
    })).resolves.toEqual([{ recipientUserId: corrected.commissioner.user.id }]);
    await expect(prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: corrected.week1Slot.seasonSlotId },
      select: { status: true },
    })).resolves.toEqual([{ status: ProviderSyncFindingStatus.RESOLVED }]);
  });

  it('moves no results version on the event: a Re-settle is its contests\' fact, not the event\'s (#3113)', async () => {
    const corrected = await weekOneCorrected();
    const moved = await resultsVersionsSince([corrected.event.id]);

    expect((await corrected.resettle()).statusCode).toBe(200);
    await drainWithCloseJob();

    expect((await corrected.settled()).totals).toEqual([{ totalScore: 2 * GAMES_PER_WEEK - 1, position: 1 }]);
    await expect(moved()).resolves.toEqual([0]);
  });

  it('settles the contest again to the end while another writer holds the event\'s lock, so a live score write never waits behind a Re-settle (#3113)', async () => {
    const corrected = await weekOneCorrected();
    expect((await corrected.resettle()).statusCode).toBe(200);
    const holder = holdSportEventLock(getPrisma(), corrected.event.id);
    await holder.ready;

    await drainWithCloseJob().finally(() => holder.release());

    expect((await corrected.settled()).slotStandings).toEqual(expect.arrayContaining([
      { contestSeasonSlotId: corrected.week1.input.contestSeasonSlotId, totalScore: GAMES_PER_WEEK - 1, position: 1 },
    ]));
  });

  it('keeps the contest\'s standings as they were when recording it re-settled fails, since the re-settle job is one unit of work', async () => {
    const corrected = await weekOneCorrected();
    const before = await corrected.settled();

    const res = await corrected.resettle();
    expect(res.statusCode).toBe(200);
    await whileTableRefuses(getPrisma(), 'contests', 'UPDATE', () => drainBackgroundJobs(), 'NEW.resettled_at IS DISTINCT FROM OLD.resettled_at');

    const after = await corrected.settled();
    expect(after.slotStandings).toEqual(before.slotStandings);
    expect(after.totals).toEqual(before.totals);
    const contest = await getPrisma().contest.findUniqueOrThrow({ where: { id: corrected.contest.id }, select: { resettledAt: true } });
    expect(contest.resettledAt).toBeNull();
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
    await drainWithCloseJob();

    const statuses = await prisma.providerSyncFinding.findMany({ select: { kind: true, seasonSlotId: true, status: true } });
    expect(statuses).toEqual(expect.arrayContaining([
      { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: corrected.week1Slot.seasonSlotId, status: ProviderSyncFindingStatus.RESOLVED },
      { kind: ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT, seasonSlotId: corrected.week1Slot.seasonSlotId, status: ProviderSyncFindingStatus.RESOLVED },
      { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: week2SeasonSlotId, status: ProviderSyncFindingStatus.OPEN },
    ]));
  });

  it('leaves open a finding raised again after the Re-settle was asked for, for the next Re-settle', async () => {
    const corrected = await weekOneCorrected();
    const prisma = getPrisma();

    expect((await corrected.resettle()).statusCode).toBe(200);
    await drainBackgroundJobs();
    // The feed corrects week 1 again while the close job waits: its finding is seen again.
    await prisma.providerSyncFinding.updateMany({ where: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT }, data: { lastSeenAt: new Date(Date.now() + 1000) } });
    await drainWithCloseJob();

    await expect(prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: corrected.week1Slot.seasonSlotId },
      select: { status: true },
    })).resolves.toEqual([{ status: ProviderSyncFindingStatus.OPEN }]);
  });

  it('a root admin\'s Run again of a contest job that failed for good settles the contest for the same Re-settle, and the close job then resolves the finding', async () => {
    const corrected = await weekOneCorrected();
    const prisma = getPrisma();
    expect((await corrected.resettle()).statusCode).toBe(200);
    await drainBackgroundJobs();
    // The contest job failed for good: no re-settle recorded, its retries spent.
    const contestJob = await prisma.backgroundJob.findFirstOrThrow({ where: { type: BackgroundJobType.RESETTLE_CONTEST } });
    await prisma.backgroundJob.update({ where: { id: contestJob.id }, data: { status: BackgroundJobStatus.FAILED, attempts: 4, lastError: 'connection lost' } });
    await prisma.contest.update({ where: { id: corrected.contest.id }, data: { resettledAt: null } });
    await drainWithCloseJob();
    const findingStatus = () => prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: corrected.week1Slot.seasonSlotId },
      select: { status: true },
    });
    await expect(findingStatus()).resolves.toEqual([{ status: ProviderSyncFindingStatus.OPEN }]);

    const retried = await getApp().inject({ method: 'POST', url: `/api/v1/activity/jobs/${contestJob.id}/retry`, headers: corrected.admin.headers, payload: {} });
    expect(retried.statusCode).toBe(200);
    await drainWithCloseJob();

    const after = await prisma.backgroundJob.findUniqueOrThrow({ where: { id: contestJob.id }, select: { status: true, payload: true, lastError: true } });
    expect(after).toEqual({ status: BackgroundJobStatus.SUCCEEDED, payload: contestJob.payload, lastError: null });
    const { resettledAt } = await prisma.contest.findUniqueOrThrow({ where: { id: corrected.contest.id }, select: { resettledAt: true } });
    expect(resettledAt).toBeInstanceOf(Date);
    await expect(findingStatus()).resolves.toEqual([{ status: ProviderSyncFindingStatus.RESOLVED }]);
  });

  it('answers 409 CHAMPIONSHIP_YEAR_CLOSED and changes nothing when the league has closed the contest\'s year', async () => {
    const corrected = await weekOneCorrected();
    const prisma = getPrisma();
    const contest = await prisma.contest.findUniqueOrThrow({ where: { id: corrected.contest.id }, select: { leagueId: true, championshipYear: true } });
    await prisma.leagueChampionshipYear.create({ data: { leagueId: contest.leagueId, championshipYear: contest.championshipYear, closedAt: new Date(), ...CLOSED_ON_DEFAULTS } });
    const before = await corrected.settled();

    const res = await corrected.resettle();
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('CHAMPIONSHIP_YEAR_CLOSED');
    await drainBackgroundJobs();
    expect(await corrected.settled()).toEqual(before);
    await expect(prisma.backgroundJob.count({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS } })).resolves.toBe(0);
    await expect(prisma.providerSyncFinding.count({ where: { status: ProviderSyncFindingStatus.OPEN } })).resolves.toBe(1);
  });

  it('previews what the Re-settle then does: the read answers the same consequence as the request, and the job settles again the contests counted, leaving the closed year\'s standing', async () => {
    const corrected = await weekOneCorrected();
    const prisma = getPrisma();
    const { leagueId } = await prisma.contest.findUniqueOrThrow({ where: { id: corrected.contest.id }, select: { leagueId: true } });
    const contestIn = async (league: string, name: string) => (await prisma.contest.create({
      data: { leagueId: league, ...(await contestOnEvents(prisma, [corrected.event.id])), name, status: ContestStatus.OPEN, contestType: corrected.contest.contestType },
      select: { id: true, championshipYear: true },
    }));
    // A second contest in the corrected contest's league, and one in a league that closed the year.
    const sameLeague = await contestIn(leagueId, 'Second pool');
    const closedLeague = await prisma.league.create({ data: { cupName: 'Closed Cup', leagueCode: 'CLOSEDRESETTLE', name: 'Closed League' }, select: { id: true } });
    const standing = await contestIn(closedLeague.id, 'Closed-year pool');
    await prisma.leagueChampionshipYear.create({ data: { leagueId: closedLeague.id, championshipYear: standing.championshipYear, closedAt: new Date(), ...CLOSED_ON_DEFAULTS } });
    const url = `/api/v1/events/${corrected.event.id}/slots/${corrected.week1Slot.seasonSlotId}/resettle`;

    const preview = await get(url, corrected.admin);
    expect(preview.statusCode).toBe(200);
    const res = await corrected.resettle();
    expect(res.statusCode).toBe(200);

    const consequence = { resettles: { contests: 2, leagues: 1 }, standsYearClosed: { contests: 1, leagues: 1 }, undoable: false };
    expect(preview.json<SlotResettlePreviewResponse>()).toEqual({ seasonSlotId: corrected.week1Slot.seasonSlotId, canResettle: true, consequence });
    expect(res.json<SlotResettleResponse>()).toEqual({ seasonSlotId: corrected.week1Slot.seasonSlotId, consequence });
    await drainWithCloseJob();
    // The world matches it: the job reached the two contests counted, never the closed year's, which stands.
    const reached = await prisma.backgroundJob.findMany({ where: { type: BackgroundJobType.RESETTLE_CONTEST }, select: { payload: true } });
    expect(reached.map((job) => (job.payload as { contestId: string }).contestId).sort()).toEqual([corrected.contest.id, sameLeague.id].sort());
    const { resettledAt } = await prisma.contest.findUniqueOrThrow({ where: { id: standing.id }, select: { resettledAt: true } });
    expect(resettledAt).toBeNull();
  });

  it('previews that a slot every contest of which is in a closed year cannot be re-settled, the request refusing it', async () => {
    const corrected = await weekOneCorrected();
    const prisma = getPrisma();
    const contest = await prisma.contest.findUniqueOrThrow({ where: { id: corrected.contest.id }, select: { leagueId: true, championshipYear: true } });
    await prisma.leagueChampionshipYear.create({ data: { leagueId: contest.leagueId, championshipYear: contest.championshipYear, closedAt: new Date(), ...CLOSED_ON_DEFAULTS } });

    const preview = await get(`/api/v1/events/${corrected.event.id}/slots/${corrected.week1Slot.seasonSlotId}/resettle`, corrected.admin);

    expect(preview.json<SlotResettlePreviewResponse>()).toEqual({
      seasonSlotId: corrected.week1Slot.seasonSlotId,
      canResettle: false,
      consequence: { resettles: { contests: 0, leagues: 0 }, standsYearClosed: { contests: 1, leagues: 1 }, undoable: false },
    });
    expect((await corrected.resettle()).statusCode).toBe(409);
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
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS } })).resolves.toBe(0);
  });
});

/** The slot's waiting automatic Re-settle jobs (#3060): who started each and when each is due. */
function automaticResettles() {
  return getPrisma().backgroundJob.findMany({
    where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS },
    select: { status: true, runAt: true, payload: true, startedByUserId: true },
  });
}

describe('a correction to a settled slot re-settles it by itself (#3060)', () => {
  it('queues the slot\'s Re-settle half an hour out, then settles the contest again, tells its commissioner and the root admins, and resolves the finding', async () => {
    const correctedAt = new Date();
    const corrected = await weekOneCorrected({ automatic: 'waiting' });
    const prisma = getPrisma();

    const [waiting] = await automaticResettles();
    // Queued by the root admin's test result that corrected it (a test event's results are test data, #3278).
    expect(waiting).toMatchObject({ status: BackgroundJobStatus.QUEUED, startedByUserId: expect.any(String), payload: expect.objectContaining({ of: 'CORRECTION', seasonSlotId: corrected.week1Slot.seasonSlotId }) });
    expect(expectDefined(waiting).runAt.getTime()).toBeGreaterThanOrEqual(correctedAt.getTime() + 30 * 60 * 1000);

    await expect(automaticResettlesDueNow(prisma, { sportEventId: corrected.event.id })).resolves.toBe(1);
    await drainWithCloseJob();

    const after = await corrected.settled();
    expect(after.contestStatus).toBe(ContestStatus.COMPLETED);
    expect(after.totals).toEqual([{ totalScore: 2 * GAMES_PER_WEEK - 1, position: 1 }]);
    await expect(prisma.emailMessage.findMany({
      where: { templateKey: EmailTemplateKey.CONTEST_RESULTS_CORRECTED, contestId: corrected.contest.id },
      select: { recipientUserId: true },
    })).resolves.toEqual([{ recipientUserId: corrected.commissioner.user.id }]);
    const told = await prisma.emailMessage.findMany({
      where: { templateKey: EmailTemplateKey.SLOT_RESETTLED_AUTOMATICALLY, recipientUserId: corrected.admin.user.id },
      select: { subject: true, subjectSlotResettles: { select: { seasonSlotId: true } } },
    });
    expect(told).toEqual([{ subject: expect.stringMatching(/^Re-settled automatically: /), subjectSlotResettles: [{ seasonSlotId: corrected.week1Slot.seasonSlotId }] }]);
    await expect(prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: corrected.week1Slot.seasonSlotId },
      select: { status: true },
    })).resolves.toEqual([{ status: ProviderSyncFindingStatus.RESOLVED }]);
  });

  it('queues no second Re-settle for a further correction while the first waits, and a root admin\'s press joins it too', async () => {
    const corrected = await weekOneCorrected({ automatic: 'waiting' });

    await correctResult(corrected.event.id, matchPlaceOf(corrected.game), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 27 }, { sideNumber: HOME_SIDE, score: 20 }] });
    await drainBackgroundJobs();
    expect((await corrected.resettle()).statusCode).toBe(200);

    await expect(automaticResettles()).resolves.toEqual([expect.objectContaining({ status: BackgroundJobStatus.QUEUED, payload: expect.objectContaining({ of: 'CORRECTION' }) })]);
  });

  it('waits for a slot with a game added late by queueing its own next look under the slot\'s key, so two corrections while it waits join it, and once the slot completes it re-settles once and tells the root admins once', async () => {
    const corrected = await weekOneCorrected({ automatic: 'waiting' });
    const prisma = getPrisma();
    const secondGame = expectDefined(corrected.week1.games[1]);
    // The feed adds a game to week 1 late: the slot's games no longer complete it.
    const played = await readMatchRow(prisma, corrected.game.id);
    const lateId = (await createMatchRow(prisma, {
      sportEventId: corrected.event.id, sportEventRoundId: played.sportEventRoundId, sportEventSlotId: (await getPrisma().sportEventRound.findUniqueOrThrow({ where: { id: played.sportEventRoundId }, select: { sportEventSlotId: true } })).sportEventSlotId, matchNumber: GAMES_PER_WEEK + 1, isNeutralSite: false,
      teams: [rowSideTeam(played, 1), rowSideTeam(played, 2)],
    })).id;
    await expect(automaticResettlesDueNow(prisma, { sportEventId: corrected.event.id })).resolves.toBe(1);
    await drainBackgroundJobs();
    const queuedResettles = () => prisma.backgroundJob.count({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: BackgroundJobStatus.QUEUED } });
    await expect(queuedResettles()).resolves.toBe(1);

    for (const awayScore of [24, 31]) {
      const game = expectDefined((await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(corrected.event.id)).find((match) => match.id === secondGame.id));
      await correctResult(corrected.event.id, matchPlaceOf(game), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: awayScore }, { sideNumber: HOME_SIDE, score: 20 }] });
      await drainBackgroundJobs();
    }
    await expect(queuedResettles()).resolves.toBe(1);

    // The late game is played, and the slot's games complete it again.
    const late = expectDefined((await new PrismaSportEventRoundMatchRepository(getAppPrisma()).findBySportEvent(corrected.event.id)).find((match) => match.id === lateId));
    await correctResult(corrected.event.id, matchPlaceOf(late), { winnerSideNumber: HOME_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 10 }, { sideNumber: HOME_SIDE, score: 13 }] });
    await expect(automaticResettlesDueNow(prisma, { sportEventId: corrected.event.id })).resolves.toBe(1);
    await drainWithCloseJob();

    await expect(queuedResettles()).resolves.toBe(0);
    await expect(prisma.emailMessage.count({ where: { templateKey: EmailTemplateKey.SLOT_RESETTLED_AUTOMATICALLY, recipientUserId: corrected.admin.user.id } })).resolves.toBe(1);
    await expect(prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, seasonSlotId: corrected.week1Slot.seasonSlotId, status: ProviderSyncFindingStatus.OPEN },
    })).resolves.toEqual([]);
  });
});

describe('the Re-settle repository on rows that are not there', () => {
  it('answers no contests for a slot that does not exist, and no re-settle time for a contest that does not exist', async () => {
    const resettles = new PrismaContestResettleRepository(getAppPrisma());

    await expect(resettles.findCandidates('00000000-0000-4000-8000-000000000000')).resolves.toEqual([]);
    await expect(resettles.findResettledAt('00000000-0000-4000-8000-000000000000')).resolves.toBeNull();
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
  const resettles = () => new PrismaContestResettleRepository(getAppPrisma());

  describe('findCandidates', () => {
    it('[every-started] reaches every contest on the slot past DRAFT, leaving the draft out', async () => {
      const { season, seasonSlotId, open, completed, draft } = await contestsOnWeekOne();

      const ids = (await resettles().findCandidates(seasonSlotId)).map((candidate) => candidate.contestId);

      expect([...ids].sort()).toEqual([season.contest.id, open, completed].sort());
      expect(ids).not.toContain(draft);
    });

    it('[one-type-status] reaches only the contests of the named type in the named status', async () => {
      const { season, seasonSlotId, completed } = await contestsOnWeekOne();

      const candidates = await resettles().findCandidates(seasonSlotId, { contestType: season.contest.contestType, status: ContestStatus.COMPLETED });

      expect(candidates.map((candidate) => candidate.contestId)).toEqual([completed]);
    });
  });

  describe('countCandidates', () => {
    /** The slot named with its Season, as the service reads it. */
    async function slotOfSeason(seasonSlotId: string) {
      const { sportLeagueSeasonId } = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { sportLeagueSeasonId: true } });
      return { seasonSlotId, sportLeagueSeasonId };
    }

    it('[every-started] [leaves-others] counts what findCandidates lists, leaving the draft out, and a league that closed the year apart', async () => {
      const { season, seasonSlotId } = await contestsOnWeekOne();
      const prisma = getPrisma();
      // A contest in a second league that closed the year: it stands, counted apart.
      const closedLeague = await prisma.league.create({ data: { cupName: 'Closed Cup', leagueCode: 'CLOSEDCOUNT', name: 'Closed League' }, select: { id: true } });
      const standing = await prisma.contest.create({
        data: { leagueId: closedLeague.id, ...(await contestOnEvents(prisma, [season.event.id])), name: 'Closed-year pool', status: ContestStatus.COMPLETED, contestType: season.contest.contestType },
        select: { championshipYear: true },
      });
      await prisma.leagueChampionshipYear.create({ data: { leagueId: closedLeague.id, championshipYear: standing.championshipYear, closedAt: new Date(), ...CLOSED_ON_DEFAULTS } });

      const counted = await resettles().countCandidates(await slotOfSeason(seasonSlotId));
      const listed = await resettles().findCandidates(seasonSlotId);

      expect(counted).toEqual({ resettles: { contests: 3, leagues: 1 }, standsYearClosed: { contests: 1, leagues: 1 } });
      expect(listed.filter((candidate) => !candidate.yearClosed)).toHaveLength(counted.resettles.contests);
      expect(listed.filter((candidate) => candidate.yearClosed)).toHaveLength(counted.standsYearClosed.contests);
    });

    it('[one-type-status] counts only the contests of the named type in the named status', async () => {
      const { season, seasonSlotId } = await contestsOnWeekOne();

      await expect(resettles().countCandidates(await slotOfSeason(seasonSlotId), { contestType: season.contest.contestType, status: ContestStatus.COMPLETED }))
        .resolves.toEqual({ resettles: { contests: 1, leagues: 1 }, standsYearClosed: { contests: 0, leagues: 0 } });
    });
  });

  describe('countCandidatesOfSlots', () => {
    /** The slot named with its Season, as the service reads it. */
    async function slotOfSeason(seasonSlotId: string) {
      const { sportLeagueSeasonId } = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { sportLeagueSeasonId: true } });
      return { seasonSlotId, sportLeagueSeasonId };
    }

    it('[every-started] [one-type-status] [mixed] counts each slot\'s contests as countCandidates does for that slot and filter, a closed year\'s apart, in a fixed set of statements however many slots and contests: one grouped count of each filter\'s slot links in an open year and one in a closed year', async () => {
      const { season, seasonSlotId } = await contestsOnWeekOne();
      const prisma = getPrisma();
      const closedLeague = await prisma.league.create({ data: { cupName: 'Closed Cup', leagueCode: 'CLOSEDMANY', name: 'Closed League' }, select: { id: true } });
      const standing = await prisma.contest.create({
        data: { leagueId: closedLeague.id, ...(await contestOnEvents(prisma, [season.event.id])), name: 'Closed-year pool', status: ContestStatus.COMPLETED, contestType: season.contest.contestType },
        select: { championshipYear: true },
      });
      await prisma.leagueChampionshipYear.create({ data: { leagueId: closedLeague.id, championshipYear: standing.championshipYear, closedAt: new Date(), ...CLOSED_ON_DEFAULTS } });
      const weekOne = await slotOfSeason(seasonSlotId);
      const weekTwo = await slotOfSeason(expectDefined(season.contest.coveredSlots[1], 'week 2').seasonSlotId);
      const completedOnly = { contestType: season.contest.contestType, status: ContestStatus.COMPLETED };

      const { result: counted, statements } = await recordStatements(() => resettles().countCandidatesOfSlots({ everyStarted: [weekOne], narrowed: [weekTwo], only: completedOnly }));

      const one = await resettles().countCandidates(weekOne);
      const two = await resettles().countCandidates(weekTwo, completedOnly);
      expect(counted.get(weekOne.seasonSlotId)).toEqual({ resettles: one.resettles.contests, standsYearClosed: one.standsYearClosed.contests });
      expect(counted.get(weekTwo.seasonSlotId)).toEqual({ resettles: two.resettles.contests, standsYearClosed: two.standsYearClosed.contests });
      expect(counted.get(weekOne.seasonSlotId)).toEqual({ resettles: 3, standsYearClosed: 1 });
      // Each kind's slot links counted in the database, an open year's and a closed year's apart: no contest row is read.
      expectAtMostStatements(statements, 4);
      await expect(resettles().countCandidatesOfSlots({ everyStarted: [], narrowed: [], only: completedOnly })).resolves.toEqual(new Map());
    });
  });

  it('records a contest\'s re-settle time with its follow-up jobs, leaving another contest unmarked', async () => {
    const { open, completed } = await contestsOnWeekOne();
    const at = new Date('2026-12-01T12:00:00.000Z');

    await resettles().markResettled(open, at, []);

    const rows = await getPrisma().contest.findMany({ where: { id: { in: [open, completed] } }, select: { id: true, resettledAt: true } });
    expect(new Map(rows.map((row) => [row.id, row.resettledAt]))).toEqual(new Map([[open, at], [completed, null]]));
  });
});

/** A season of two weeks, week 1 played, with `contests` contests covering week 1, for the Re-settle preview's cost. */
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

describe('the Re-settle jobs cost the same statements for 2 contests on the slot as for 20', () => {
  /** The Re-settle's slot job, as the runner runs it: its contests are read together and their jobs written in one insert. */
  it('RESETTLE_SLOT_CONTESTS queues a re-settle job for each of 2 contests on the slot and of 20 in the same statements', async () => {
    await expectSameStatementCount({
      seed: seedContestsOnSlot,
      call: async ({ eventId, seasonSlotId }) => {
        const at = new Date().toISOString();
        await endJobAnswer(() => integrationSlotResettles().resettleSlotContests({ of: ResettleOf.ROOT_ADMIN, seasonSlotId, sportEventId: eventId, requestedAt: at, askedAt: at }));
        const queued = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RESETTLE_CONTEST, status: BackgroundJobStatus.QUEUED }, select: { payload: true } });
        return queued.filter((job) => (job.payload as { seasonSlotId?: string }).seasonSlotId === seasonSlotId).length;
      },
      rowsShown: (queued) => queued,
    });
  });

  /**
   * The close job past its give-up time, with no contest settled again: it reads the slot's
   * contests together and tells the root admins of each one left, so a read or a line per contest
   * would show here.
   */
  it('CLOSE_RESETTLED_SLOT_FINDINGS gives up on 2 contests not settled again and on 20 in the same statements, naming each to the root admins', async () => {
    await expectSameStatementCount({
      seed: seedContestsOnSlot,
      call: async ({ eventId, seasonSlotId }) => {
        const asked = new Date(Date.now() - 2 * 86_400_000).toISOString();
        const end = await endJobAnswer(() => integrationSlotResettles().closeResettledSlotFindings({ of: ResettleOf.CORRECTION, seasonSlotId, sportEventId: eventId, requestedAt: asked, askedAt: asked, giveUpAt: asked }));
        return (end as { result?: { contestsNotResettled?: number } }).result?.contestsNotResettled ?? 0;
      },
      rowsShown: (left) => left,
    });
  });
});
