/**
 * Re-settle (18.B): the service's refusals, the record and fan-out it writes, and the rule that a
 * slot's findings resolve only once every contest of the Re-settle has settled again.
 */
import { expect, jest } from '@jest/globals';
import type { ResettleCandidate, ResettleContestRow, SeasonSlotResettleRepository, SlotStatusState } from '@poolmaster/shared/db';
import { BackgroundJobType, ContestType, SeasonSlotStatus } from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { SlotResettleService } from '../../../packages/core-api/src/modules/events/slot-resettle-service';
import { expectDefined } from '../../support/expect-defined';
import { mockFn } from '../../support/mock-fn';
import { testDomainEvents } from '../../support/domain-events';
import { inMemoryBackgroundJobs, testCurrentJobStart } from '../../support/in-memory-background-jobs';

const EVENT = 'event-1';
const SLOT = 'slot-1';
const ADMIN = 'admin-1';
const AT = new Date('2026-12-02T12:00:00.000Z');

function candidate(contestId: string, yearClosed = false): ResettleCandidate {
  return { contestId, contestName: `Pool ${contestId}`, contestType: ContestType.PICK_EM, leagueId: 'league-1', leagueName: 'Office', championshipYear: 2026, yearClosed };
}

function contestRow(id: string, settledAt: Date | null = null): ResettleContestRow {
  return { id, seasonSlotResettleId: 'resettle-1', contestId: `contest-${id}`, seasonSlotId: SLOT, resettledAt: AT, settledAt };
}

function setup({ status = SeasonSlotStatus.COMPLETED, candidates = [candidate('contest-a')], remaining = 0 }: { status?: SeasonSlotStatus; candidates?: ResettleCandidate[]; remaining?: number } = {}) {
  const slot: SlotStatusState = { seasonSlotId: SLOT, sportLeagueId: 'nfl', status, isTestData: false, feedFinal: true, matchStatuses: [] };
  const queue = new BackgroundJobQueue({ jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart });
  const enqueueAll = jest.spyOn(queue, 'enqueueAll');
  const resettles = {
    findCandidates: mockFn<SeasonSlotResettleRepository['findCandidates']>(async () => candidates),
    create: mockFn<SeasonSlotResettleRepository['create']>(async () => undefined),
    findContests: mockFn<SeasonSlotResettleRepository['findContests']>(async () => []),
    findContest: mockFn<SeasonSlotResettleRepository['findContest']>(async () => null),
    markSettled: mockFn<SeasonSlotResettleRepository['markSettled']>(async () => ({ marked: true, remaining })),
  };
  const settlement = { resettleContest: jest.fn<(contestId: string, at: { seasonSlotId: string; settleAt: Date }) => Promise<{ slotsSettled: number; standingsUpserted: number }>>(async () => ({ slotsSettled: 1, standingsUpserted: 2 })) };
  const findings = { resolveResettledSlot: jest.fn<(seasonSlotId: string) => Promise<number>>(async () => 3) };
  const service = new SlotResettleService({
    slots: { findBySportEvent: async () => [slot] },
    resettles,
    settlement: settlement as unknown as ConstructorParameters<typeof SlotResettleService>[0]['settlement'],
    findings,
    domainEvents: testDomainEvents({ queue }),
    jobs: queue,
    newId: () => 'resettle-1',
    now: () => AT,
  });
  return { service, resettles, settlement, findings, enqueueAll, wakes: jest.spyOn(queue, 'queued') };
}

describe('a root admin\'s Re-settle of a slot', () => {
  it('records the Re-settle with the root admin, the open-year contests it changes and its one fan-out job, and answers every contest, the closed-year one marked skipped', async () => {
    const { service, resettles } = setup({ candidates: [candidate('contest-a'), candidate('contest-b', true)] });

    const plan = await service.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });

    expect(plan.contests.map((contest) => [contest.contestId, contest.yearClosed])).toEqual([['contest-a', false], ['contest-b', true]]);
    const [record, jobs] = expectCall(resettles.create);
    expect(record).toEqual({ id: 'resettle-1', seasonSlotId: SLOT, resettledByUserId: ADMIN, resettledAt: AT, contestIds: ['contest-a'] });
    expect(jobs.map((job) => job.type)).toEqual([BackgroundJobType.RESETTLE_SLOT_CONTESTS]);
  });

  it('refuses a slot the event does not cover with 404 SEASON_SLOT_NOT_FOUND, and one not COMPLETED with 409 SEASON_SLOT_NOT_COMPLETED, recording nothing', async () => {
    const live = setup({ status: SeasonSlotStatus.IN_PROGRESS });

    await expect(live.service.resettle({ sportEventId: EVENT, seasonSlotId: 'other-slot', actorUserId: ADMIN })).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
    await expect(live.service.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN })).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_COMPLETED', statusCode: 409 });
    expect(live.resettles.create).not.toHaveBeenCalled();
  });

  it('refuses with 409 CHAMPIONSHIP_YEAR_CLOSED when every contest covering the slot is in a closed year, but re-settles a slot no contest covers', async () => {
    const closed = setup({ candidates: [candidate('contest-a', true)] });
    await expect(closed.service.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN })).rejects.toMatchObject({ code: 'CHAMPIONSHIP_YEAR_CLOSED', statusCode: 409 });
    expect(closed.resettles.create).not.toHaveBeenCalled();

    const uncovered = setup({ candidates: [] });
    await uncovered.service.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });
    expect(expectCall(uncovered.resettles.create)[0].contestIds).toEqual([]);
  });

  it('previews the contests without recording anything', async () => {
    const { service, resettles } = setup({ candidates: [candidate('contest-a')] });

    await expect(service.preview(EVENT, SLOT)).resolves.toEqual({ seasonSlotId: SLOT, contests: [candidate('contest-a')] });
    expect(resettles.create).not.toHaveBeenCalled();
  });
});

describe('the Re-settle jobs', () => {
  it('fans out one job per contest still to settle again, and resolves nothing yet', async () => {
    const { service, resettles, findings, enqueueAll } = setup();
    resettles.findContests.mockResolvedValue([contestRow('a'), contestRow('b', AT)]);

    await service.resettleSlotContests({ seasonSlotResettleId: 'resettle-1', seasonSlotId: SLOT, sportEventId: EVENT });

    const [queued] = expectCall(enqueueAll);
    expect(queued.map((job) => [job.type, job.dedupeKey])).toEqual([[BackgroundJobType.RESETTLE_CONTEST, `${BackgroundJobType.RESETTLE_CONTEST}:a`]]);
    expect(findings.resolveResettledSlot).not.toHaveBeenCalled();
  });

  it('resolves the slot\'s findings at once for a Re-settle with no contest', async () => {
    const { service, findings } = setup();

    await expect(service.resettleSlotContests({ seasonSlotResettleId: 'resettle-1', seasonSlotId: SLOT, sportEventId: EVENT })).resolves.toEqual({ changedCount: 3 });
    expect(findings.resolveResettledSlot).toHaveBeenCalledWith(SLOT);
  });

  it('settles a contest again and marks it with the Results corrected jobs, leaving the findings open while another contest is still to settle', async () => {
    const { service, resettles, settlement, findings, wakes } = setup({ remaining: 1 });
    resettles.findContest.mockResolvedValue(contestRow('a'));

    await expect(service.resettleContest({ seasonSlotResettleContestId: 'a' })).resolves.toEqual({ changedCount: 3 });

    expect(wakes).toHaveBeenCalled();
    expect(settlement.resettleContest).toHaveBeenCalledWith('contest-a', { seasonSlotId: SLOT, settleAt: AT });
    const [, , jobs] = expectCall(resettles.markSettled);
    expect(jobs.map((job) => job.type)).toEqual([BackgroundJobType.REBUILD_LEADERBOARDS, BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS]);
    expect(findings.resolveResettledSlot).not.toHaveBeenCalled();
  });

  it('resolves the slot\'s findings when the last contest settles, and settles nothing again on a retry after it was marked', async () => {
    const { service, resettles, settlement, findings } = setup({ remaining: 0 });
    resettles.findContest.mockResolvedValue(contestRow('a', AT));

    await expect(service.resettleContest({ seasonSlotResettleContestId: 'a' })).resolves.toEqual({ changedCount: 0 });

    expect(settlement.resettleContest).not.toHaveBeenCalled();
    expect(findings.resolveResettledSlot).toHaveBeenCalledWith(SLOT);
  });

  it('leaves the findings open when settling the contest again fails, so the job retries', async () => {
    const { service, resettles, settlement, findings } = setup();
    resettles.findContest.mockResolvedValue(contestRow('a'));
    settlement.resettleContest.mockRejectedValue(new Error('settlement failed'));

    await expect(service.resettleContest({ seasonSlotResettleContestId: 'a' })).rejects.toThrow('settlement failed');
    expect(resettles.markSettled).not.toHaveBeenCalled();
    expect(findings.resolveResettledSlot).not.toHaveBeenCalled();
  });
});

describe('the Re-settle jobs on a retry', () => {
  it('does nothing for a contest row no longer there', async () => {
    const { service, settlement, findings } = setup();

    await expect(service.resettleContest({ seasonSlotResettleContestId: 'gone' })).resolves.toEqual({ changedCount: 0 });
    expect(settlement.resettleContest).not.toHaveBeenCalled();
    expect(findings.resolveResettledSlot).not.toHaveBeenCalled();
  });

  it('queues no Results corrected jobs again when another run marked the contest first', async () => {
    const { service, resettles, wakes } = setup({ remaining: 1 });
    resettles.findContest.mockResolvedValue(contestRow('a'));
    resettles.markSettled.mockResolvedValue({ marked: false, remaining: 1 });

    await service.resettleContest({ seasonSlotResettleContestId: 'a' });

    expect(wakes).not.toHaveBeenCalled();
  });
});

describe('a Re-settle with no id or clock given', () => {
  it('records it under a fresh id at the time it was asked for', async () => {
    const queue = new BackgroundJobQueue({ jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart });
    const create = mockFn<SeasonSlotResettleRepository['create']>(async () => undefined);
    const service = new SlotResettleService({
      slots: { findBySportEvent: async () => [{ seasonSlotId: SLOT, sportLeagueId: 'nfl', status: SeasonSlotStatus.COMPLETED, isTestData: false, feedFinal: true, matchStatuses: [] }] },
      resettles: { findCandidates: async () => [candidate('contest-a')], create, findContests: async () => [], findContest: async () => null, markSettled: async () => ({ marked: true, remaining: 0 }) },
      settlement: { resettleContest: async () => ({ contestId: 'contest-a', slotsSettled: 0, standingsUpserted: 0, completed: false }) },
      findings: { resolveResettledSlot: async () => 0 },
      domainEvents: testDomainEvents({ queue }),
      jobs: queue,
    });
    const before = Date.now();

    await service.resettle({ sportEventId: EVENT, seasonSlotId: SLOT, actorUserId: ADMIN });

    const [record] = expectCall(create);
    expect(record.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(record.resettledAt.getTime()).toBeGreaterThanOrEqual(before);
  });
});

/** The first call's arguments of a mock that must have been called. */
function expectCall<Args extends unknown[]>(mock: { mock: { calls: Args[] } }): Args {
  return expectDefined(mock.mock.calls.at(0), 'a call');
}
