/**
 * Re-settle (18.B): the service's refusals, the one job a request queues and the jobs it fans out,
 * a contest job that skips a contest already re-settled, and the close job that waits until every
 * contest is settled again before it resolves the slot's findings.
 */
import type { ContestSettlementService } from '../../../packages/core-api/src/modules/contests/contest-settlement-service';
import { expect, jest } from '@jest/globals';
import type { ContestResettleRepository, EventSlotState, LeagueName, ResettleCandidate } from '@poolmaster/shared/db';
import { JobStartedAs, BackgroundJobStatus, BackgroundJobType, ContestStatus, ContestType, MatchStatus, ScoringFamily, SeasonSlotStatus, type BackgroundJobRequest, RESETTLE_GIVE_UP_AFTER_MS } from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { RunAgainLater } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { SlotResettleService } from '../../../packages/core-api/src/modules/events/slot-resettle-service';
import { ResettleOf, resettleSlotContestsJob } from '../../../packages/core-api/src/modules/events/slot-resettle-job-requests';
import type { SlotResettleNotices } from '../../../packages/core-api/src/modules/notifications/slot-resettle-notices';
import { buildSportEvent } from '../../factories';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { mockFn } from '../../support/mock-fn';
import { testDomainEvents } from '../../support/domain-events';
import { inMemoryBackgroundJobs, testCurrentJobStart, calledVia, viaJobHandler, viaAdmin } from '../../support/in-memory-background-jobs';
import { endOfAnswer } from '../../support/job-answers';
import type { ChampionshipYearFrozenRead } from '../../../packages/core-api/src/modules/championship/year-open';
import { FROZEN_CHAMPIONSHIP_YEARS, OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { TEST_TUNING } from '../../support/system-config';
import { contestTypeDefinitions } from '../../support/contest-type-definitions';

const EVENT = 'event-1';
const SLOT = 'slot-1';
const ADMIN = 'admin-1';
const REQUESTED = new Date('2026-12-02T12:00:00.000Z');
const LATER = new Date(REQUESTED.getTime() + 60_000);
const EARLIER = new Date(REQUESTED.getTime() - 60_000);

function candidate(contestId: string, { resettledAt = null }: { resettledAt?: Date | null } = {}): ResettleCandidate {
  return { contestId, contestName: `Pool ${contestId}`, leagueId: 'league-1', resettledAt };
}

function setup({ status = SeasonSlotStatus.COMPLETED, candidates = [candidate('contest-a')], resettledAt = null, now = REQUESTED, matchStatuses = [], years = OPEN_CHAMPIONSHIP_YEARS, leagues = [{ id: 'league-1', leagueCode: 'OFFICE', name: 'Office' }] }: {
  status?: SeasonSlotStatus;
  candidates?: ResettleCandidate[];
  resettledAt?: Date | null;
  now?: Date;
  /** The slot's Matches: on a head-to-head event, one not decided means its games no longer complete it. */
  matchStatuses?: MatchStatus[];
  /** Whether the slot's championship year takes no change any more (#4017). */
  years?: ChampionshipYearFrozenRead;
  /** The leagues still there, by what they are called. */
  leagues?: LeagueName[];
} = {}) {
  const slot: EventSlotState = { sportEventId: EVENT, seasonSlotId: SLOT, sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'nfl', status, isTestData: false };
  const jobRows = inMemoryBackgroundJobs();
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart });
  const enqueueAll = jest.spyOn(queue, 'enqueueAll');
  const resettles = {
    findCandidates: mockFn<ContestResettleRepository['findCandidates']>(async () => candidates),
    findResettledAt: mockFn<ContestResettleRepository['findResettledAt']>(async () => resettledAt),
    markResettled: mockFn<ContestResettleRepository['markResettled']>(async () => undefined),
    // The same contests, counted: the adapter counts by the filter it lists them by (#3300).
    countCandidates: mockFn<ContestResettleRepository['countCandidates']>(async () => ({ contests: candidates.length, leagues: new Set(candidates.map((contest) => contest.leagueId)).size })),
  };
  const settlement = { resettleContest: mockFn<ContestSettlementService['resettleContest']>(async (contestId) => ({ yearClosed: false, contestId, slotsSettled: 1, standingsUpserted: 2, completed: true, waiting: null, notLive: false })) };
  const findings = { resolveResettledSlot: jest.fn<(seasonSlotId: string, lastSeenBefore: Date) => Promise<number>>(async () => 3) };
  const logger = fakeLogger();
  const notices = { tellRootAdmins: mockFn<SlotResettleNotices['tellRootAdmins']>(async () => 1) };
  const service = calledVia(new SlotResettleService({ recheckMs: TEST_TUNING.checkEvery.regularMs,
    contestTypeDefinitions,
    years,
    slots: { findSlots: async (asked) => [slot].filter((each) => asked.some((key) => key.sportEventId === each.sportEventId && key.seasonSlotId === each.seasonSlotId)) },
    slotPlays: { findOfSlot: async (key) => (key.sportEventId === slot.sportEventId && key.seasonSlotId === slot.seasonSlotId ? { matchStatuses, feedFinal: true } : null) },
    sportEvents: { findScoringFamily: async (id) => (id === EVENT ? buildSportEvent({ id: EVENT, scoringFamily: ScoringFamily.HEAD_TO_HEAD }) : null) },
    notices,
    resettles,
    leagues: { findNames: async (ids) => leagues.filter((league) => ids.includes(league.id)) },
    queued: jobRows,
    settlement,
    findings,
    domainEvents: testDomainEvents({ queue }),
    jobs: queue,
    ownRequestJobs: queue.as(JobStartedAs.OWN_REQUEST),
    now: () => now,
    logger,
  }), viaJobHandler, { preview: viaAdmin(), resettleJob: viaAdmin(), automaticResettleOf: viaAdmin(), queuedResettleOf: viaAdmin() });
  // The slot's job as the runner ends it: the jobs it answers are written through the queue.
  const answerSlotJob = service.resettleSlotContests.bind(service);
  service.resettleSlotContests = async (payload) => endOfAnswer(await answerSlotJob(payload), (requests) => queue.enqueueAll(requests));
  // What the root admin route does with the service's answer (#3152): queue its job, answer its consequence.
  const resettle = async (input: { sportEventId: string; seasonSlotId: string; actorUserId: string }) => {
    const { consequence, job } = await service.resettleJob(input);
    await queue.enqueueAll([job]);
    return consequence;
  };
  return { service, resettle, resettles, settlement, findings, enqueueAll, logger, jobRows, notices };
}

/** The jobs of the one `enqueueAll` call made. */
function queuedJobs(enqueueAll: { mock: { calls: Array<Parameters<BackgroundJobQueue['enqueueAll']>> } }): readonly BackgroundJobRequest[] {
  expect(enqueueAll.mock.calls).toHaveLength(1);
  return expectDefined(enqueueAll.mock.calls[0])[0];
}

const slotPayload = { of: ResettleOf.ROOT_ADMIN, seasonSlotId: SLOT, sportEventId: EVENT, requestedAt: REQUESTED.toISOString(), askedAt: REQUESTED.toISOString() };
/** A correction's Re-settle (#3060): due, and asked for, a quiet window after the change. */
const correctionPayload = { ...slotPayload, of: ResettleOf.CORRECTION };
/** The close job gives up a day after the request. */
const closePayload = { ...slotPayload, giveUpAt: new Date(REQUESTED.getTime() + 24 * 60 * 60 * 1000).toISOString() };

describe('a root admin\'s Re-settle of a slot', () => {
  it('queues its one job with the slot and when it was asked for, and answers how many contests it settles again, as the preview does', async () => {
    const { service, resettle, enqueueAll } = setup({ candidates: [candidate('contest-a'), candidate('contest-b')] });

    const previewed = await service.preview(EVENT, SLOT);
    const consequence = await resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });

    expect(consequence).toEqual({ resettles: { contests: 2, leagues: 1 }, undoable: false });
    expect(consequence).toEqual(previewed.consequence);
    expect(queuedJobs(enqueueAll).map((job) => [job.type, job.payload])).toEqual([[BackgroundJobType.RESETTLE_SLOT_CONTESTS, slotPayload]]);
  });

  it('queues one slot job when the same slot is asked for twice before the first runs, and answers both requests with the plan', async () => {
    const { resettle, jobRows } = setup({ candidates: [candidate('contest-a'), candidate('contest-b')] });

    const first = await resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });
    const second = await resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });

    expect(second).toEqual(first);
    expect(jobRows.rows.filter((row) => row.type === BackgroundJobType.RESETTLE_SLOT_CONTESTS)).toHaveLength(1);
  });

  it('queues a second slot job for a Re-settle asked after the first job was claimed, so the key never blocks a later Re-settle', async () => {
    const { resettle, jobRows } = setup();

    await resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });
    const claimAt = new Date(Date.now() + 60_000);
    await expect(jobRows.claimDue({ now: claimAt, limit: 1, leaseUntil: new Date(claimAt.getTime() + 60_000) })).resolves.toHaveLength(1);
    await resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });

    expect(jobRows.rows.filter((row) => row.type === BackgroundJobType.RESETTLE_SLOT_CONTESTS).map((row) => row.status)).toEqual([BackgroundJobStatus.RUNNING, BackgroundJobStatus.QUEUED]);
  });

  it('refuses a slot the event does not cover with 404 SEASON_SLOT_NOT_FOUND, and one not COMPLETED with no settled squares contest with 409 SEASON_SLOT_NOT_COMPLETED, queueing nothing', async () => {
    const live = setup({ status: SeasonSlotStatus.IN_PROGRESS, candidates: [] });

    await expect(live.resettle({ sportEventId: EVENT, seasonSlotId: 'other-slot', actorUserId: ADMIN })).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND' });
    await expect(live.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN })).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_COMPLETED' });
    expect(live.enqueueAll).not.toHaveBeenCalled();
  });

  it('previews a slot still in play with nothing settled on it as not re-settleable, the same answer the request refuses with 409 SEASON_SLOT_NOT_COMPLETED', async () => {
    const live = setup({ status: SeasonSlotStatus.IN_PROGRESS, candidates: [] });

    await expect(live.service.preview(EVENT, SLOT)).resolves.toEqual({ canResettle: false, consequence: { resettles: { contests: 0, leagues: 0 }, undoable: false } });
    await expect(live.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN })).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_COMPLETED' });
    expect(live.enqueueAll).not.toHaveBeenCalled();
  });

  it('re-settles a slot still in play that has a COMPLETED squares contest on one of its Games, reaching only those contests, never a pick\'em still being played', async () => {
    const squares = { ...candidate('squares-a'), contestType: ContestType.SQUARES };
    const live = setup({ status: SeasonSlotStatus.IN_PROGRESS, candidates: [squares] });

    const consequence = await live.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });
    await live.service.resettleSlotContests(slotPayload);

    expect(consequence.resettles.contests).toBe(1);
    // The request counts, and the job lists, by the one filter: the slot's COMPLETED squares contests.
    expect(live.resettles.countCandidates.mock.calls).toEqual([[expect.objectContaining({ seasonSlotId: SLOT, sportLeagueSeasonId: 'season-1' }), { contestTypes: [ContestType.SQUARES], status: ContestStatus.COMPLETED }]]);
    expect(live.resettles.findCandidates.mock.calls).toEqual([[expect.objectContaining({ seasonSlotId: SLOT, sportLeagueSeasonId: 'season-1' }), { contestTypes: [ContestType.SQUARES], status: ContestStatus.COMPLETED }]]);
  });

  it('reaches every contest covering a COMPLETED slot, unnarrowed', async () => {
    const done = setup();

    await done.service.preview(EVENT, SLOT);
    await done.service.resettleSlotContests(slotPayload);

    expect(done.resettles.countCandidates.mock.calls).toEqual([[expect.objectContaining({ seasonSlotId: SLOT }), undefined]]);
    expect(done.resettles.findCandidates.mock.calls).toEqual([[expect.objectContaining({ seasonSlotId: SLOT, sportLeagueSeasonId: 'season-1' }), undefined]]);
  });

  it('refuses with 409 CHAMPIONSHIP_YEAR_CLOSED once the slot\'s championship year has begun to close, queueing nothing, and previews it as not re-settleable', async () => {
    const closing = setup({ years: FROZEN_CHAMPIONSHIP_YEARS });

    await expect(closing.service.preview(EVENT, SLOT)).resolves.toMatchObject({ canResettle: false });
    await expect(closing.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN })).rejects.toMatchObject({ code: 'CHAMPIONSHIP_YEAR_CLOSED' });
    expect(closing.enqueueAll).not.toHaveBeenCalled();
  });

  it('previews and re-settles a COMPLETED slot no contest covers, so its findings can be closed', async () => {
    const uncovered = setup({ candidates: [] });

    await expect(uncovered.service.preview(EVENT, SLOT)).resolves.toEqual({ canResettle: true, consequence: { resettles: { contests: 0, leagues: 0 }, undoable: false } });
    await uncovered.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });
    expect(queuedJobs(uncovered.enqueueAll).map((job) => job.type)).toEqual([BackgroundJobType.RESETTLE_SLOT_CONTESTS]);
  });

  it('previews what it will do without queueing anything', async () => {
    const { service, enqueueAll } = setup({ candidates: [candidate('contest-a')] });

    await expect(service.preview(EVENT, SLOT)).resolves.toEqual({ canResettle: true, consequence: { resettles: { contests: 1, leagues: 1 }, undoable: false } });
    expect(enqueueAll).not.toHaveBeenCalled();
  });
});

/** The COMPLETED slot a change to a settled result is in, as the settled-slot rule answers it. */
function completedSlot(): EventSlotState {
  return { sportEventId: EVENT, seasonSlotId: SLOT, sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'nfl', status: SeasonSlotStatus.COMPLETED, isTestData: false };
}

describe('the automatic Re-settle a change to a settled result is followed by', () => {
  it('reaches the contests a Re-settle of the slot reaches, by the same count', async () => {
    const { service } = setup({ candidates: [candidate('contest-a'), candidate('contest-b')] });
    const { consequence } = await service.preview(EVENT, SLOT);

    await expect(service.automaticResettleOf(completedSlot())).resolves.toEqual({ seasonSlotId: SLOT, resettles: consequence.resettles });
    expect(consequence.resettles).toEqual({ contests: 2, leagues: 1 });
  });

  it('answers the slot\'s waiting Re-settle and when it is due, a correction\'s or one it joined, and none once that job was claimed', async () => {
    const { service, jobRows } = setup();
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart });
    const due = new Date(REQUESTED.getTime() + 30 * 60_000);
    await expect(service.queuedResettleOf(SLOT)).resolves.toBeNull();

    await viaJobHandler(() => queue.enqueueAll([resettleSlotContestsJob(queue, { of: ResettleOf.CORRECTION, seasonSlotId: SLOT, sportEventId: EVENT, requestedAt: due }, due)]));
    // A later correction joins the waiting one, so the time stays the first one's.
    await viaJobHandler(() => queue.enqueueAll([resettleSlotContestsJob(queue, { of: ResettleOf.CORRECTION, seasonSlotId: SLOT, sportEventId: EVENT, requestedAt: LATER }, LATER)]));

    await expect(service.queuedResettleOf(SLOT)).resolves.toEqual({ seasonSlotId: SLOT, dueAt: due });
    await expect(service.queuedResettleOf('another-slot')).resolves.toBeNull();
    await jobRows.claimDue({ now: due, limit: 10, leaseUntil: due });
    await expect(service.queuedResettleOf(SLOT)).resolves.toBeNull();
  });
});

describe('the Re-settle\'s slot job', () => {
  it('queues one contest job per contest and the close job, its first look ten minutes out, in one write', async () => {
    const { service, enqueueAll } = setup({ candidates: [candidate('contest-a'), candidate('contest-b')] });

    await expect(service.resettleSlotContests(slotPayload)).resolves.toEqual({ changedCount: 3 });

    const jobs = queuedJobs(enqueueAll);
    expect(jobs.map((job) => [job.type, job.payload])).toEqual([
      [BackgroundJobType.RESETTLE_CONTEST, { contestId: 'contest-a', seasonSlotId: SLOT, requestedAt: slotPayload.requestedAt }],
      [BackgroundJobType.RESETTLE_CONTEST, { contestId: 'contest-b', seasonSlotId: SLOT, requestedAt: slotPayload.requestedAt }],
      [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS, closePayload],
    ]);
    expect(jobs[2]?.runAt).toEqual(new Date(REQUESTED.getTime() + TEST_TUNING.checkEvery.regularMs));
  });

  it('queues each contest job and the close job once when it runs twice for one request, so a retry never runs twin contest jobs that both email', async () => {
    const { service, jobRows } = setup({ candidates: [candidate('contest-a'), candidate('contest-b')] });

    await expect(service.resettleSlotContests(slotPayload)).resolves.toEqual({ changedCount: 3 });
    await expect(service.resettleSlotContests(slotPayload)).resolves.toEqual({ changedCount: 0 });

    expect(jobRows.rows.map((job) => job.type)).toEqual([
      BackgroundJobType.RESETTLE_CONTEST,
      BackgroundJobType.RESETTLE_CONTEST,
      BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS,
    ]);

    // A later press of Re-settle is a new request: its jobs queue alongside.
    await expect(service.resettleSlotContests({ ...slotPayload, requestedAt: LATER.toISOString() })).resolves.toEqual({ changedCount: 3 });
    expect(jobRows.rows).toHaveLength(6);
  });
});

describe('the Re-settle\'s contest job', () => {
  it('settles the contest again on the slot, then records it re-settled with its boards\' rebuild and the email keyed to this job', async () => {
    const { service, settlement, resettles } = setup({ now: LATER });

    await expect(service.resettleContest({ contestId: 'contest-a', seasonSlotId: SLOT, requestedAt: slotPayload.requestedAt }, { jobId: 'job-7' })).resolves.toEqual({ changedCount: 3 });

    expect(settlement.resettleContest).toHaveBeenCalledWith('contest-a', { seasonSlotId: SLOT, settleAt: LATER });
    const [contestId, at, jobs] = expectDefined(resettles.markResettled.mock.calls[0]);
    expect([contestId, at]).toEqual(['contest-a', LATER]);
    expect(jobs.map((job) => job.type)).toEqual(expect.arrayContaining([BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS]));
    expect(jobs.find((job) => job.type === BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS)?.payload).toEqual({ contestId: 'contest-a', seasonSlotId: SLOT, resettleJobId: 'job-7' });
  });

  it('records a contest whose settlement froze and rewrote nothing for the slot re-settled with no "Results corrected" email or board rebuild, so its close job still completes', async () => {
    const { service, settlement, resettles } = setup({ now: LATER });
    settlement.resettleContest.mockResolvedValueOnce({ yearClosed: false, contestId: 'contest-a', slotsSettled: 0, standingsUpserted: 0, completed: true, waiting: null, notLive: false });

    await expect(service.resettleContest({ contestId: 'contest-a', seasonSlotId: SLOT, requestedAt: slotPayload.requestedAt }, { jobId: 'job-7' })).resolves.toEqual({ changedCount: 0 });

    expect(resettles.markResettled).toHaveBeenCalledWith('contest-a', LATER, []);
  });

  it('skips a contest already re-settled since the Re-settle was asked for (a second job for it), but not one re-settled before', async () => {
    const done = setup({ resettledAt: REQUESTED });
    await expect(done.service.resettleContest({ contestId: 'contest-a', seasonSlotId: SLOT, requestedAt: slotPayload.requestedAt }, { jobId: 'job-8' })).resolves.toEqual({ changedCount: 0 });
    expect(done.settlement.resettleContest).not.toHaveBeenCalled();
    expect(done.resettles.markResettled).not.toHaveBeenCalled();

    const before = setup({ resettledAt: EARLIER });
    await before.service.resettleContest({ contestId: 'contest-a', seasonSlotId: SLOT, requestedAt: slotPayload.requestedAt }, { jobId: 'job-9' });
    expect(before.settlement.resettleContest).toHaveBeenCalled();
  });

  it('leaves a contest its championship year refused as it settled, not recorded re-settled and with no "Results corrected" email', async () => {
    const { service, settlement, resettles } = setup({ now: LATER });
    settlement.resettleContest.mockResolvedValueOnce({ yearClosed: true });

    await expect(service.resettleContest({ contestId: 'contest-a', seasonSlotId: SLOT, requestedAt: slotPayload.requestedAt }, { jobId: 'job-7' })).resolves.toEqual({ changedCount: 0, result: { yearClosed: true } });

    expect(resettles.markResettled).not.toHaveBeenCalled();
  });

  it('records nothing when settling the contest again fails, so its retry settles it', async () => {
    const { service, settlement, resettles } = setup();
    settlement.resettleContest.mockRejectedValueOnce(new Error('settlement failed'));

    await expect(service.resettleContest({ contestId: 'contest-a', seasonSlotId: SLOT, requestedAt: slotPayload.requestedAt }, { jobId: 'job-7' })).rejects.toThrow('settlement failed');

    expect(resettles.markResettled).not.toHaveBeenCalled();
  });
});

describe('the Re-settle\'s close job', () => {
  it('resolves the slot\'s findings last seen before the request once every contest is re-settled since it', async () => {
    const { service, findings } = setup({ now: LATER, candidates: [candidate('contest-a', { resettledAt: LATER }), candidate('contest-b', { resettledAt: LATER })] });

    await expect(service.closeResettledSlotFindings(closePayload)).resolves.toEqual({ changedCount: 3 });

    expect(findings.resolveResettledSlot).toHaveBeenCalledWith(SLOT, REQUESTED);
  });

  it('runs again in ten minutes, as no error, while a contest is not re-settled since the request, resolving nothing', async () => {
    const { service, findings } = setup({ now: LATER, candidates: [candidate('contest-a', { resettledAt: LATER }), candidate('contest-b', { resettledAt: EARLIER }), candidate('contest-c')] });

    const answer = await service.closeResettledSlotFindings(closePayload);

    expect(answer).toBeInstanceOf(RunAgainLater);
    expect((answer as RunAgainLater).at).toEqual(new Date(LATER.getTime() + TEST_TUNING.checkEvery.regularMs));
    expect(findings.resolveResettledSlot).not.toHaveBeenCalled();
  });

  it('gives up past its deadline, leaving the findings open and warning which contests were never re-settled', async () => {
    const { service, findings, logger } = setup({ now: new Date(closePayload.giveUpAt), candidates: [candidate('contest-a')] });

    await expect(service.closeResettledSlotFindings(closePayload)).resolves.toEqual({ changedCount: 0, result: { contestsNotResettled: 1 } });

    expect(findings.resolveResettledSlot).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'events.slotResettle.gaveUp', data: { seasonSlotId: SLOT, contestIds: ['contest-a'] } }), expect.any(String));
  });
});

describe('a correction\'s automatic Re-settle of a slot', () => {
  it('fans out like a root admin\'s once the slot\'s games still complete it, its close job carrying who started it', async () => {
    const { service, enqueueAll, notices } = setup({ matchStatuses: [MatchStatus.COMPLETED] });

    await expect(service.resettleSlotContests(correctionPayload)).resolves.toEqual({ changedCount: 2 });

    expect(queuedJobs(enqueueAll).map((job) => [job.type, job.payload])).toEqual([
      [BackgroundJobType.RESETTLE_CONTEST, { contestId: 'contest-a', seasonSlotId: SLOT, requestedAt: slotPayload.requestedAt }],
      [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS, { ...closePayload, of: ResettleOf.CORRECTION }],
    ]);
    expect(notices.tellRootAdmins).not.toHaveBeenCalled();
  });

  it('waits by queueing its own next look ten minutes out under the slot\'s key, asked for as of then and still counting from when it was first due, while the slot\'s games no longer complete it', async () => {
    const { service, enqueueAll, notices } = setup({ now: LATER, matchStatuses: [MatchStatus.COMPLETED, MatchStatus.IN_PROGRESS] });
    const nextLook = new Date(LATER.getTime() + TEST_TUNING.checkEvery.regularMs);

    await expect(service.resettleSlotContests(correctionPayload)).resolves.toEqual({ changedCount: 0, result: { waitingForSlotUntil: nextLook.toISOString() } });

    expect(queuedJobs(enqueueAll).map((job) => [job.type, job.payload, job.runAt])).toEqual([[
      BackgroundJobType.RESETTLE_SLOT_CONTESTS,
      { ...correctionPayload, requestedAt: nextLook.toISOString(), askedAt: REQUESTED.toISOString() },
      nextLook,
    ]]);
    expect(notices.tellRootAdmins).not.toHaveBeenCalled();
  });

  it('holds the slot\'s key while it waits, so a further correction joins its next look instead of queueing a second Re-settle', async () => {
    const { service, jobRows } = setup({ now: LATER, matchStatuses: [MatchStatus.IN_PROGRESS] });
    await service.resettleSlotContests(correctionPayload);

    // A further correction's write, in the feed's sync job, queues its Re-settle.
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart });
    await viaJobHandler(() => queue.enqueueAll([resettleSlotContestsJob(queue, { of: ResettleOf.CORRECTION, seasonSlotId: SLOT, sportEventId: EVENT, requestedAt: new Date(LATER.getTime() + 30 * 60_000) })]));

    expect(jobRows.rows.filter((row) => row.type === BackgroundJobType.RESETTLE_SLOT_CONTESTS).map((row) => row.payload)).toEqual([
      expect.objectContaining({ of: ResettleOf.CORRECTION, askedAt: REQUESTED.toISOString() }),
    ]);
  });

  it('gives up a day after it was first due, not a day after its latest look, telling the root admins about the Re-settle as first due', async () => {
    const giveUp = new Date(REQUESTED.getTime() + RESETTLE_GIVE_UP_AFTER_MS);
    const { service, enqueueAll, notices } = setup({ now: giveUp, matchStatuses: [MatchStatus.IN_PROGRESS] });

    await expect(service.resettleSlotContests({ ...correctionPayload, requestedAt: new Date(giveUp.getTime() - TEST_TUNING.checkEvery.regularMs).toISOString() })).resolves.toEqual({ changedCount: 0 });

    expect(enqueueAll).not.toHaveBeenCalled();
    expect(notices.tellRootAdmins).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'SLOT_NOT_COMPLETE', requestedAt: REQUESTED }));
  });

  it('gives up a day after it was due when the slot\'s games still do not complete it, telling the root admins the slot needs them and queueing nothing', async () => {
    const giveUp = new Date(REQUESTED.getTime() + RESETTLE_GIVE_UP_AFTER_MS);
    const { service, enqueueAll, notices, logger } = setup({ now: giveUp, matchStatuses: [MatchStatus.IN_PROGRESS] });

    await expect(service.resettleSlotContests(correctionPayload)).resolves.toEqual({ changedCount: 0 });

    expect(enqueueAll).not.toHaveBeenCalled();
    expect(notices.tellRootAdmins).toHaveBeenCalledWith({ seasonSlotId: SLOT, sportEventId: EVENT, outcome: 'SLOT_NOT_COMPLETE', contests: [], requestedAt: REQUESTED });
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'events.slotResettle.slotNotComplete' }), expect.any(String));
  });

  it('never waits on a root admin\'s own Re-settle, whatever the slot\'s games say: the root admin chose to settle now', async () => {
    const { service, enqueueAll } = setup({ matchStatuses: [MatchStatus.IN_PROGRESS] });

    await expect(service.resettleSlotContests(slotPayload)).resolves.toEqual({ changedCount: 2 });
    expect(enqueueAll).toHaveBeenCalledTimes(1);
  });

  it('ends unchanged when the championship year began to close while it waited, queueing no contest and telling the root admins the year closed', async () => {
    const { service, enqueueAll, notices, findings } = setup({ now: LATER, years: FROZEN_CHAMPIONSHIP_YEARS });

    await expect(service.resettleSlotContests(correctionPayload)).resolves.toEqual({ changedCount: 0, result: { yearClosed: true } });

    expect(enqueueAll).not.toHaveBeenCalled();
    expect(findings.resolveResettledSlot).not.toHaveBeenCalled();
    expect(notices.tellRootAdmins).toHaveBeenCalledWith({ seasonSlotId: SLOT, sportEventId: EVENT, outcome: 'YEAR_CLOSED', contests: [], requestedAt: REQUESTED });
  });

  it('tells no one when it is a root admin\'s own Re-settle the year closed on: the root admin sees the run', async () => {
    const { service, enqueueAll, notices } = setup({ years: FROZEN_CHAMPIONSHIP_YEARS });

    await expect(service.resettleSlotContests(slotPayload)).resolves.toEqual({ changedCount: 0, result: { yearClosed: true } });
    expect(enqueueAll).not.toHaveBeenCalled();
    expect(notices.tellRootAdmins).not.toHaveBeenCalled();
  });

  it('refuses with 404 SPORT_EVENT_NOT_FOUND when the slot\'s event is gone, so the job fails rather than settling blind', async () => {
    const { service } = setup({ matchStatuses: [MatchStatus.COMPLETED] });

    await expect(service.resettleSlotContests({ ...correctionPayload, sportEventId: 'gone' })).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND' });
  });
});

describe('the close job of a correction\'s Re-settle', () => {
  const correctionClose = { ...closePayload, of: ResettleOf.CORRECTION };

  it('tells the root admins the slot was re-settled, each contest\'s line with it, once every contest is settled again', async () => {
    const { service, notices } = setup({ now: LATER, candidates: [candidate('contest-a', { resettledAt: LATER }), candidate('contest-b', { resettledAt: LATER })] });

    await service.closeResettledSlotFindings(correctionClose);

    expect(notices.tellRootAdmins).toHaveBeenCalledWith({
      seasonSlotId: SLOT,
      sportEventId: EVENT,
      outcome: 'RESETTLED',
      contests: [
        { contestName: 'Pool contest-a', leagueName: 'Office', state: 'RESETTLED' },
        { contestName: 'Pool contest-b', leagueName: 'Office', state: 'RESETTLED' },
      ],
      requestedAt: REQUESTED,
    });
  });

  it('stops waiting for a contest once the championship year has begun to close, leaving the findings open and telling the root admins which contests were not settled again', async () => {
    const { service, notices, findings } = setup({ now: LATER, years: FROZEN_CHAMPIONSHIP_YEARS, candidates: [candidate('contest-a', { resettledAt: LATER }), candidate('contest-b')] });

    await expect(service.closeResettledSlotFindings(correctionClose)).resolves.toEqual({ changedCount: 0, result: { yearClosed: true } });

    expect(findings.resolveResettledSlot).not.toHaveBeenCalled();
    expect(notices.tellRootAdmins).toHaveBeenCalledWith({
      seasonSlotId: SLOT,
      sportEventId: EVENT,
      outcome: 'YEAR_CLOSED',
      contests: [
        { contestName: 'Pool contest-a', leagueName: 'Office', state: 'RESETTLED' },
        { contestName: 'Pool contest-b', leagueName: 'Office', state: 'NOT_RESETTLED' },
      ],
      requestedAt: REQUESTED,
    });
  });

  it('leaves out of the root admins\' lines a contest whose league was deleted after the contests were read', async () => {
    const { service, notices } = setup({ now: LATER, candidates: [candidate('contest-a', { resettledAt: LATER })], leagues: [] });

    await service.closeResettledSlotFindings(correctionClose);

    expect(notices.tellRootAdmins).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'RESETTLED', contests: [] }));
  });

  it('tells no one while it waits for a contest', async () => {
    const { service, notices } = setup({ now: LATER, candidates: [candidate('contest-a')] });

    await expect(service.closeResettledSlotFindings(correctionClose)).resolves.toBeInstanceOf(RunAgainLater);
    expect(notices.tellRootAdmins).not.toHaveBeenCalled();
  });

  it('tells the root admins which contests were never settled again when it gives up', async () => {
    const { service, notices } = setup({ now: new Date(closePayload.giveUpAt), candidates: [candidate('contest-a'), candidate('contest-b', { resettledAt: LATER })] });

    await service.closeResettledSlotFindings(correctionClose);

    expect(notices.tellRootAdmins).toHaveBeenCalledWith(expect.objectContaining({
      outcome: 'CONTESTS_NOT_RESETTLED',
      contests: [
        { contestName: 'Pool contest-a', leagueName: 'Office', state: 'NOT_RESETTLED' },
        { contestName: 'Pool contest-b', leagueName: 'Office', state: 'RESETTLED' },
      ],
    }));
  });

  it('tells the root admins nothing for a root admin\'s own Re-settle, finished or given up', async () => {
    const finished = setup({ now: LATER, candidates: [candidate('contest-a', { resettledAt: LATER })] });
    await finished.service.closeResettledSlotFindings(closePayload);
    expect(finished.notices.tellRootAdmins).not.toHaveBeenCalled();

    const gaveUp = setup({ now: new Date(closePayload.giveUpAt), candidates: [candidate('contest-a')] });
    await gaveUp.service.closeResettledSlotFindings(closePayload);
    expect(gaveUp.notices.tellRootAdmins).not.toHaveBeenCalled();
  });

  it('throws when telling the root admins fails, so its retry tells them', async () => {
    const { service, notices } = setup({ now: LATER, candidates: [candidate('contest-a', { resettledAt: LATER })] });
    notices.tellRootAdmins.mockRejectedValueOnce(new Error('outbox down'));

    await expect(service.closeResettledSlotFindings(correctionClose)).rejects.toThrow('outbox down');
  });
});
