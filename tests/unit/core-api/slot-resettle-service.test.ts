/**
 * Re-settle (18.B, #4553): the service's refusals, the slot's results revision a request raises and
 * the one settle job it queues, and that job's close, which resolves the slot's findings once no
 * contest is due on it and tells the root admins how a corrected slot's settle ended.
 */
import type { ContestSettlementService } from '../../../packages/core-api/src/modules/contests/contest-settlement-service';
import { expect, jest } from '@jest/globals';
import type { ContestResettleRepository, EventSlotState, LeagueName, ResettleCandidate, SlotStatusRepository } from '@poolmaster/shared/db';
import { JobStartedAs, BackgroundJobStatus, BackgroundJobType, ContestStatus, ContestType, MatchStatus, ScoringFamily, SeasonSlotStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { SlotResettleService } from '../../../packages/core-api/src/modules/events/slot-resettle-service';
import { settleSlotContestsJob } from '../../../packages/core-api/src/modules/contests/settle-slot-job-requests';
import type { SlotResettleNotices } from '../../../packages/core-api/src/modules/notifications/slot-resettle-notices';
import { buildSportEvent } from '../../factories';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { mockFn } from '../../support/mock-fn';
import { inMemoryBackgroundJobs, testCurrentJobStart, calledVia, viaJobHandler, viaAdmin } from '../../support/in-memory-background-jobs';
import type { ChampionshipYearFrozenRead } from '../../../packages/core-api/src/modules/championship/year-open';
import { FROZEN_CHAMPIONSHIP_YEARS, OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { contestTypeDefinitions } from '../../support/contest-type-definitions';

const EVENT = 'event-1';
const SLOT = 'slot-1';
const ADMIN = 'admin-1';
const REQUESTED = new Date('2026-12-02T12:00:00.000Z');
const LATER = new Date(REQUESTED.getTime() + 60_000);

/** A contest covering the slot: taken in at the slot's revision 1 unless told otherwise. */
function candidate(contestId: string, { settledResultsRevision = 1 }: { settledResultsRevision?: number | null } = {}): ResettleCandidate {
  return { contestId, contestName: `Pool ${contestId}`, leagueId: 'league-1', settledResultsRevision };
}

function setup({ status = SeasonSlotStatus.COMPLETED, candidates = [candidate('contest-a')], resultsRevision = 0, due = [], now = REQUESTED, matchStatuses = [], years = OPEN_CHAMPIONSHIP_YEARS, leagues = [{ id: 'league-1', leagueCode: 'OFFICE', name: 'Office' }] }: {
  status?: SeasonSlotStatus;
  candidates?: ResettleCandidate[];
  /** The slot's results revision before the test acts: 0 for a slot never corrected. */
  resultsRevision?: number;
  /** The contests still due on the slot at its revision, by id. */
  due?: string[];
  now?: Date;
  /** The slot's Matches: on a head-to-head event, one not decided means its games no longer complete it. */
  matchStatuses?: MatchStatus[];
  /** Whether the slot's championship year takes no change any more (#4017). */
  years?: ChampionshipYearFrozenRead;
  /** The leagues still there, by what they are called. */
  leagues?: LeagueName[];
} = {}) {
  const slot: EventSlotState = { sportEventId: EVENT, seasonSlotId: SLOT, sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'nfl', status, isTestData: false };
  const revision = { value: resultsRevision };
  const jobRows = inMemoryBackgroundJobs();
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart });
  const enqueueAll = jest.spyOn(queue, 'enqueueAll');
  const resettles = {
    findCandidates: mockFn<ContestResettleRepository['findCandidates']>(async () => candidates),
    // The same contests, counted: the adapter counts by the filter it lists them by (#3300).
    countCandidates: mockFn<ContestResettleRepository['countCandidates']>(async () => ({ contests: candidates.length, leagues: new Set(candidates.map((contest) => contest.leagueId)).size })),
  };
  const raiseResultsRevision = mockFn<SlotStatusRepository['raiseResultsRevision']>(async (seasonSlotIds) => { if (seasonSlotIds.includes(SLOT)) revision.value += 1; });
  const settlement = {
    contestsDueOnSlot: mockFn<ContestSettlementService['contestsDueOnSlot']>(async () => due.map((id) => ({ id, name: `Pool ${id}` }))),
    countDueOnSlot: mockFn<ContestSettlementService['countDueOnSlot']>(async () => due.length),
  };
  const findings = { resolveResettledSlot: jest.fn<(seasonSlotId: string, lastSeenBefore: Date) => Promise<number>>(async () => 3) };
  const logger = fakeLogger();
  const notices = { tellRootAdmins: mockFn<SlotResettleNotices['tellRootAdmins']>(async () => 1) };
  const service = calledVia(new SlotResettleService({
    contestTypeDefinitions,
    years,
    slots: {
      findSlots: async (asked) => [slot].filter((each) => asked.some((key) => key.sportEventId === each.sportEventId && key.seasonSlotId === each.seasonSlotId)),
      findSettleState: async (seasonSlotId) => (seasonSlotId === SLOT ? { status, resultsRevision: revision.value } : null),
      raiseResultsRevision,
    },
    slotPlays: { findOfSlot: async (key) => (key.sportEventId === slot.sportEventId && key.seasonSlotId === slot.seasonSlotId ? { matchStatuses, feedFinal: true } : null) },
    sportEvents: { findScoringFamily: async (id) => (id === EVENT ? buildSportEvent({ id: EVENT, scoringFamily: ScoringFamily.HEAD_TO_HEAD }) : null) },
    notices,
    resettles,
    leagues: { findNames: async (ids) => leagues.filter((league) => ids.includes(league.id)) },
    queued: jobRows,
    settlement,
    findings,
    ownRequestJobs: queue.as(JobStartedAs.OWN_REQUEST),
    now: () => now,
    logger,
  }), viaJobHandler, { preview: viaAdmin(), resettleJob: viaAdmin(), automaticResettleOf: viaAdmin(), queuedResettleOf: viaAdmin() });
  // What the root admin route does with the service's answer (#3152): queue its job, answer its consequence.
  const resettle = async (input: { sportEventId: string; seasonSlotId: string; actorUserId: string }) => {
    const { consequence, job } = await service.resettleJob(input);
    await queue.enqueueAll([job]);
    return consequence;
  };
  return { service, resettle, resettles, settlement, findings, enqueueAll, logger, jobRows, notices, raiseResultsRevision, revision };
}

/** The jobs of the one `enqueueAll` call made. */
function queuedJobs(enqueueAll: { mock: { calls: Array<Parameters<BackgroundJobQueue['enqueueAll']>> } }): readonly BackgroundJobRequest[] {
  expect(enqueueAll.mock.calls).toHaveLength(1);
  return expectDefined(enqueueAll.mock.calls[0])[0];
}

/** The slot's one settle job, as a root admin's Re-settle and a correction both queue it. */
const slotPayload = { seasonSlotId: SLOT, sportEventId: EVENT, settleAt: REQUESTED.toISOString() };
/** The close of a run nobody asked for by name: a correction's, or a routine settle's. */
const FOLLOW_UP = { startedAs: JobStartedAs.FOLLOW_UP };
/** The close of a root admin's own Re-settle. */
const OWN_REQUEST = { startedAs: JobStartedAs.OWN_REQUEST };

describe('a root admin\'s Re-settle of a slot', () => {
  it('raises the slot\'s results revision once and queues the slot\'s one settle job as the root admin\'s own, answering how many contests it settles again, as the preview does', async () => {
    const { service, resettle, enqueueAll, raiseResultsRevision } = setup({ candidates: [candidate('contest-a'), candidate('contest-b')] });

    const previewed = await service.preview(EVENT, SLOT);
    const consequence = await resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });

    expect(consequence).toEqual({ resettles: { contests: 2, leagues: 1 }, undoable: false });
    expect(consequence).toEqual(previewed.consequence);
    expect(raiseResultsRevision.mock.calls).toEqual([[[SLOT], REQUESTED]]);
    expect(queuedJobs(enqueueAll).map((job) => [job.type, job.payload, job.startedAs, job.dedupeKey])).toEqual([[BackgroundJobType.SETTLE_SLOT_CONTESTS, slotPayload, JobStartedAs.OWN_REQUEST, `SETTLE_SLOT_CONTESTS:${SLOT}`]]);
  });

  it('queues one slot job when the same slot is asked for twice before the first runs, and answers both requests with the plan, the revision raised by each', async () => {
    const { resettle, jobRows, revision } = setup({ candidates: [candidate('contest-a'), candidate('contest-b')] });

    const first = await resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });
    const second = await resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });

    expect(second).toEqual(first);
    expect(revision.value).toBe(2);
    expect(jobRows.rows.filter((row) => row.type === BackgroundJobType.SETTLE_SLOT_CONTESTS)).toHaveLength(1);
  });

  it('queues a second slot job for a Re-settle asked after the first job was claimed, so the key never blocks a later Re-settle', async () => {
    const { resettle, jobRows } = setup();

    await resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });
    const claimAt = new Date(Date.now() + 60_000);
    await expect(jobRows.claimDue({ now: claimAt, limit: 1, leaseUntil: new Date(claimAt.getTime() + 60_000) })).resolves.toHaveLength(1);
    await resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });

    expect(jobRows.rows.filter((row) => row.type === BackgroundJobType.SETTLE_SLOT_CONTESTS).map((row) => row.status)).toEqual([BackgroundJobStatus.RUNNING, BackgroundJobStatus.QUEUED]);
  });

  it('refuses a slot the event does not cover with 404 SEASON_SLOT_NOT_FOUND, and one not COMPLETED with no settled squares contest with 409 SEASON_SLOT_NOT_COMPLETED, queueing nothing', async () => {
    const live = setup({ status: SeasonSlotStatus.IN_PROGRESS, candidates: [] });

    await expect(live.resettle({ sportEventId: EVENT, seasonSlotId: 'other-slot', actorUserId: ADMIN })).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND' });
    await expect(live.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN })).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_COMPLETED' });
    expect(live.enqueueAll).not.toHaveBeenCalled();
    expect(live.raiseResultsRevision).not.toHaveBeenCalled();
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

    expect(consequence.resettles.contests).toBe(1);
    // The request counts by the one filter: the slot's COMPLETED squares contests.
    expect(live.resettles.countCandidates.mock.calls).toEqual([[expect.objectContaining({ seasonSlotId: SLOT, sportLeagueSeasonId: 'season-1' }), { contestTypes: [ContestType.SQUARES], status: ContestStatus.COMPLETED }]]);
  });

  it('counts every contest covering a COMPLETED slot, unnarrowed', async () => {
    const done = setup();

    await done.service.preview(EVENT, SLOT);

    expect(done.resettles.countCandidates.mock.calls).toEqual([[expect.objectContaining({ seasonSlotId: SLOT }), undefined]]);
  });

  it('refuses with 409 CHAMPIONSHIP_YEAR_CLOSED once the slot\'s championship year has begun to close, queueing nothing, and previews it as not re-settleable', async () => {
    const closing = setup({ years: FROZEN_CHAMPIONSHIP_YEARS });

    await expect(closing.service.preview(EVENT, SLOT)).resolves.toMatchObject({ canResettle: false });
    await expect(closing.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN })).rejects.toMatchObject({ code: 'CHAMPIONSHIP_YEAR_CLOSED' });
    expect(closing.enqueueAll).not.toHaveBeenCalled();
    expect(closing.raiseResultsRevision).not.toHaveBeenCalled();
  });

  it('previews and re-settles a COMPLETED slot no contest covers, so its findings can be closed', async () => {
    const uncovered = setup({ candidates: [] });

    await expect(uncovered.service.preview(EVENT, SLOT)).resolves.toEqual({ canResettle: true, consequence: { resettles: { contests: 0, leagues: 0 }, undoable: false } });
    await uncovered.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });
    expect(queuedJobs(uncovered.enqueueAll).map((job) => job.type)).toEqual([BackgroundJobType.SETTLE_SLOT_CONTESTS]);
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

  it('answers the slot\'s waiting settle job and when it is due, a correction\'s or one it joined, and none once that job was claimed', async () => {
    const { service, jobRows } = setup();
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart });
    const due = new Date(REQUESTED.getTime() + 30 * 60_000);
    await expect(service.queuedResettleOf(SLOT)).resolves.toBeNull();

    await viaJobHandler(() => queue.enqueueAll([settleSlotContestsJob(queue, { seasonSlotId: SLOT, sportEventId: EVENT, settleAt: due }, due)]));
    // A later correction joins the waiting one, so the time stays the first one's.
    await viaJobHandler(() => queue.enqueueAll([settleSlotContestsJob(queue, { seasonSlotId: SLOT, sportEventId: EVENT, settleAt: LATER }, LATER)]));

    await expect(service.queuedResettleOf(SLOT)).resolves.toEqual({ seasonSlotId: SLOT, dueAt: due });
    await expect(service.queuedResettleOf('another-slot')).resolves.toBeNull();
    await jobRows.claimDue({ now: due, limit: 10, leaseUntil: due });
    await expect(service.queuedResettleOf(SLOT)).resolves.toBeNull();
  });
});
describe('the close of the slot\'s settle job', () => {
  it('does nothing for a slot whose results were never corrected: no finding to resolve, no one to tell, and no read of its contests', async () => {
    const { service, findings, notices, settlement } = setup({ resultsRevision: 0 });

    await service.closeSlotSettle(slotPayload, FOLLOW_UP);

    expect(settlement.countDueOnSlot).not.toHaveBeenCalled();
    expect(findings.resolveResettledSlot).not.toHaveBeenCalled();
    expect(notices.tellRootAdmins).not.toHaveBeenCalled();
  });

  it('does nothing for a slot that is gone', async () => {
    const { service, findings, notices } = setup({ resultsRevision: 1 });

    await service.closeSlotSettle({ ...slotPayload, seasonSlotId: 'slot-gone' }, FOLLOW_UP);

    expect(findings.resolveResettledSlot).not.toHaveBeenCalled();
    expect(notices.tellRootAdmins).not.toHaveBeenCalled();
  });

  it('resolves the corrected slot\'s findings as of now once no contest is due on it at its revision, asking by that revision', async () => {
    const { service, findings, settlement } = setup({ resultsRevision: 2, now: LATER });

    await service.closeSlotSettle(slotPayload, OWN_REQUEST);

    expect(settlement.countDueOnSlot.mock.calls).toEqual([[{ seasonSlotId: SLOT, resultsRevision: 2, finished: true }]]);
    expect(findings.resolveResettledSlot.mock.calls).toEqual([[SLOT, LATER]]);
  });

  it('leaves the findings open while a contest is still due on the slot, so a Re-settle whose item failed is seen', async () => {
    const { service, findings, logger } = setup({ resultsRevision: 1, due: ['contest-a'] });

    await service.closeSlotSettle(slotPayload, OWN_REQUEST);

    expect(findings.resolveResettledSlot).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'events.slotResettle.stillDue', data: { seasonSlotId: SLOT, resultsRevision: 1, contests: 1 } }), expect.any(String));
  });

  it('answers the same when it runs twice [run-twice]: the findings resolve as of each close and the root admins\' email carries the one slot and revision it is sent once by', async () => {
    const { service, findings, notices } = setup({ resultsRevision: 1 });

    await service.closeSlotSettle(slotPayload, FOLLOW_UP);
    await service.closeSlotSettle(slotPayload, FOLLOW_UP);

    expect(findings.resolveResettledSlot.mock.calls).toEqual([[SLOT, REQUESTED], [SLOT, REQUESTED]]);
    expect(notices.tellRootAdmins.mock.calls.map(([notice]) => [notice.seasonSlotId, notice.resultsRevision])).toEqual([[SLOT, 1], [SLOT, 1]]);
  });
});

describe('what the close of a corrected slot\'s settle job tells the root admins', () => {
  it('tells them the slot was settled again, each contest\'s line with it, once no contest is due', async () => {
    const { service, notices } = setup({ resultsRevision: 1, candidates: [candidate('contest-a'), candidate('contest-b')] });

    await service.closeSlotSettle(slotPayload, FOLLOW_UP);

    expect(notices.tellRootAdmins.mock.calls).toEqual([[{
      seasonSlotId: SLOT,
      sportEventId: EVENT,
      outcome: 'RESETTLED',
      contests: [
        { contestName: 'Pool contest-a', leagueName: 'Office', state: 'RESETTLED' },
        { contestName: 'Pool contest-b', leagueName: 'Office', state: 'RESETTLED' },
      ],
      resultsRevision: 1,
    }]]);
  });

  it('leaves out a contest that never took the slot in and is not due on it: it has nothing to settle again', async () => {
    const { service, notices } = setup({ resultsRevision: 1, candidates: [candidate('contest-a'), candidate('contest-new', { settledResultsRevision: null })] });

    await service.closeSlotSettle(slotPayload, FOLLOW_UP);

    expect(notices.tellRootAdmins).toHaveBeenCalledWith(expect.objectContaining({ contests: [{ contestName: 'Pool contest-a', leagueName: 'Office', state: 'RESETTLED' }] }));
  });

  it('tells them the championship year closed when contests are still due in a year that takes no change any more, the findings left open', async () => {
    const { service, notices, findings } = setup({ resultsRevision: 1, years: FROZEN_CHAMPIONSHIP_YEARS, candidates: [candidate('contest-a', { settledResultsRevision: 1 }), candidate('contest-b', { settledResultsRevision: 0 })], due: ['contest-b'] });

    await service.closeSlotSettle(slotPayload, FOLLOW_UP);

    expect(findings.resolveResettledSlot).not.toHaveBeenCalled();
    expect(notices.tellRootAdmins.mock.calls).toEqual([[{
      seasonSlotId: SLOT,
      sportEventId: EVENT,
      outcome: 'YEAR_CLOSED',
      contests: [
        { contestName: 'Pool contest-a', leagueName: 'Office', state: 'RESETTLED' },
        { contestName: 'Pool contest-b', leagueName: 'Office', state: 'NOT_RESETTLED' },
      ],
      resultsRevision: 1,
    }]]);
  });

  it('tells them the slot needs them when contests are still due because the completed slot\'s games no longer complete it', async () => {
    const { service, notices } = setup({ resultsRevision: 1, matchStatuses: [MatchStatus.IN_PROGRESS], candidates: [candidate('contest-a', { settledResultsRevision: 0 })], due: ['contest-a'] });

    await service.closeSlotSettle(slotPayload, FOLLOW_UP);

    expect(notices.tellRootAdmins).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'SLOT_NOT_COMPLETE', contests: [{ contestName: 'Pool contest-a', leagueName: 'Office', state: 'NOT_RESETTLED' }] }));
  });

  it('tells them which contests were not settled again when some are still due though the slot\'s games complete it: an item failed or still waits', async () => {
    const { service, notices } = setup({ resultsRevision: 1, matchStatuses: [MatchStatus.COMPLETED], candidates: [candidate('contest-a', { settledResultsRevision: 0 }), candidate('contest-b')], due: ['contest-a'] });

    await service.closeSlotSettle(slotPayload, FOLLOW_UP);

    expect(notices.tellRootAdmins).toHaveBeenCalledWith(expect.objectContaining({
      outcome: 'CONTESTS_NOT_RESETTLED',
      contests: [
        { contestName: 'Pool contest-a', leagueName: 'Office', state: 'NOT_RESETTLED' },
        { contestName: 'Pool contest-b', leagueName: 'Office', state: 'RESETTLED' },
      ],
    }));
  });

  it('names a slot still in play with squares contests due as contests not settled again, never as a slot played again', async () => {
    const { service, notices, settlement } = setup({ status: SeasonSlotStatus.IN_PROGRESS, resultsRevision: 1, matchStatuses: [MatchStatus.IN_PROGRESS], candidates: [candidate('squares-a', { settledResultsRevision: 0 })], due: ['squares-a'] });

    await service.closeSlotSettle(slotPayload, FOLLOW_UP);

    expect(settlement.countDueOnSlot.mock.calls).toEqual([[{ seasonSlotId: SLOT, resultsRevision: 1, finished: false }]]);
    expect(notices.tellRootAdmins).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'CONTESTS_NOT_RESETTLED' }));
  });

  it('leaves out of the root admins\' lines a contest whose league was deleted after the contests were read', async () => {
    const { service, notices } = setup({ resultsRevision: 1, leagues: [] });

    await service.closeSlotSettle(slotPayload, FOLLOW_UP);

    expect(notices.tellRootAdmins).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'RESETTLED', contests: [] }));
  });

  it('tells no one for a root admin\'s own Re-settle, finished or not: the root admin sees its job', async () => {
    const finished = setup({ resultsRevision: 1 });
    await finished.service.closeSlotSettle(slotPayload, OWN_REQUEST);
    expect(finished.notices.tellRootAdmins).not.toHaveBeenCalled();
    expect(finished.findings.resolveResettledSlot).toHaveBeenCalledTimes(1);

    const stillDue = setup({ resultsRevision: 1, due: ['contest-a'] });
    await stillDue.service.closeSlotSettle(slotPayload, OWN_REQUEST);
    expect(stillDue.notices.tellRootAdmins).not.toHaveBeenCalled();
  });

  it('tells no one for a slot no event plays, whose settle names no event, though its findings still resolve', async () => {
    const { service, notices, findings } = setup({ resultsRevision: 1 });

    await service.closeSlotSettle({ seasonSlotId: SLOT, settleAt: REQUESTED.toISOString() }, FOLLOW_UP);

    expect(findings.resolveResettledSlot).toHaveBeenCalledTimes(1);
    expect(notices.tellRootAdmins).not.toHaveBeenCalled();
  });

  it('throws when telling the root admins fails, so the close is tried again and tells them', async () => {
    const { service, notices } = setup({ resultsRevision: 1 });
    notices.tellRootAdmins.mockRejectedValueOnce(new Error('outbox down'));

    await expect(service.closeSlotSettle(slotPayload, FOLLOW_UP)).rejects.toThrow('outbox down');
  });

  it('refuses with 404 SEASON_SLOT_NOT_FOUND when the event no longer covers the slot, so the close fails rather than telling of a slot it cannot read', async () => {
    const { service } = setup({ resultsRevision: 1, matchStatuses: [MatchStatus.IN_PROGRESS], due: ['contest-a'] });

    await expect(service.closeSlotSettle({ ...slotPayload, sportEventId: 'event-gone' }, FOLLOW_UP)).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND' });
  });
});
