/**
 * The contest started and final results email jobs (#1387): each reads again what the request
 * that moved the contest no longer hands over, and asks the notices for the same emails.
 */
import type { ContestEntryStandingResult, ContestEntryWithSquad, SlotTiebreakerState } from '@poolmaster/shared/db';
import { BackgroundJobType, ContestStatus, ContestType, SlotPollStatus, SportEventStatus, type SportEvent } from '@poolmaster/shared/domain';
import {
  ContestEmailJobs,
  contestEventChangedEmailsJob,
  contestReopenedEmailsJob,
  contestSettledEmailsJob,
  contestStartedEmailsJob,
  type ContestEmailJobDeps,
} from '../../../packages/core-api/src/modules/notifications';
import { BackgroundJobQueue, InvalidBackgroundJobPayloadError } from '../../../packages/core-api/src/modules/background-jobs';
import { inMemoryBackgroundJobs, TEST_JOB_START, calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { buildContest, buildCoveredSlot, buildContestConfiguration } from '../../factories';
import type { BackgroundJobPayload } from '../../../packages/core-api/src/modules/background-jobs/background-job-payloads';
import { fakeLogger } from '../../support/fake-logger';
import { fakeContestConfigurationRepo } from '../../support/repo-fakes';

/** The job's clock. */
const NOW = new Date('2026-04-14T15:00:00.000Z');

const SPORT_EVENT = { id: 'sport-event-1', name: 'Masters Tournament', startDate: new Date('2026-04-23T11:40:00.000Z') } as SportEvent;

/** The tiered rules a reopened contest's cutoff is computed with: at its event's start, since it covers no synced slot here. */
const TIERED_RULES = { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 };

/** One slot of the event as the tiebreaker read gives it, with its tiebreaker game. */
function slotWithTiebreaker(seasonSlotId: string, tiebreakerGameId: string | null): SlotTiebreakerState {
  return { sportEventId: 'sport-event-1', sportEventSlotId: `event-${seasonSlotId}`, seasonSlotId, sportLeagueId: 'sport-league-1', pollStatus: SlotPollStatus.NOT_POLLED, tiebreakerGameId, chosen: null, locksAt: null, games: [] };
}

function setup(options: { contest?: ReturnType<typeof buildContest> | null; sportEvent?: SportEvent | null; slots?: SlotTiebreakerState[] } = {}) {
  const contest = options.contest === undefined ? buildContest({ id: 'contest-1', status: ContestStatus.COMPLETED, contestType: ContestType.SQUARES }) : options.contest;
  const sportEvent = options.sportEvent === undefined ? SPORT_EVENT : options.sportEvent;
  const logger = fakeLogger();
  const notices = {
    contestStarted: jest.fn<Promise<number>, Parameters<ContestEmailJobDeps['notices']['contestStarted']>>(async () => 2),
    contestSettled: jest.fn<Promise<number>, Parameters<ContestEmailJobDeps['notices']['contestSettled']>>(async () => 2),
    contestEventChanged: jest.fn<Promise<number>, Parameters<ContestEmailJobDeps['notices']['contestEventChanged']>>(async () => 2),
    contestReopened: jest.fn<Promise<number>, Parameters<ContestEmailJobDeps['notices']['contestReopened']>>(async () => 2),
    contestResultsCorrected: jest.fn<Promise<number>, Parameters<ContestEmailJobDeps['notices']['contestResultsCorrected']>>(async () => 2),
  };
  const at = new Date('2026-04-13T00:00:00.000Z');
  const standing = (contestEntryId: string, position: number, totalScore: number): ContestEntryStandingResult => ({
    id: `standing-${contestEntryId}`, contestId: 'contest-1', contestEntryId, position, displayPosition: String(position), scoredPickCount: 1, totalScore, asOf: at, settledAt: at,
  });
  const entry = (id: string, name: string, squadId: string, squadName: string): ContestEntryWithSquad => ({
    id, contestId: 'contest-1', squadId, squadName, entryNumber: 1, name, slots: [], createdAt: at, updatedAt: at,
  });
  const standings = [standing('entry-2', 2, 1), standing('entry-1', 1, 3)];
  const jobs = calledVia(new ContestEmailJobs({
    contests: { findById: jest.fn(async () => contest) },
    sportEvents: { findById: jest.fn(async () => sportEvent) },
    finalStandings: {
      configurations: fakeContestConfigurationRepo({ findByContest: jest.fn(async () => buildContestConfiguration({ contestId: 'contest-1', rules: TIERED_RULES })) }),
      standings: { findByContest: jest.fn(async () => standings) },
      entries: {
        findByContestWithSquad: jest.fn(async () => [
          entry('entry-1', 'Alpha', 'squad-1', 'Team One'),
          entry('entry-2', 'Bravo', 'squad-2', 'Team Two'),
        ]),
      },
    },
    matches: { findBySportEvent: jest.fn(async () => []) },
    slots: { findBySportEvents: jest.fn(async () => options.slots ?? []) },
    notices,
    logger,
    now: () => NOW,
  }), viaJobHandler);
  return { jobs, notices, logger, contest };
}

describe('ContestEmailJobs', () => {
  it('asks for the good luck emails of a contest still live, with the event its job names', async () => {
    const { jobs, notices, contest } = setup({ contest: buildContest({ id: 'contest-1', status: ContestStatus.ACTIVE }) });

    await expect(jobs.contestStarted({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id })).resolves.toEqual({ changedCount: 2 });

    expect(notices.contestStarted).toHaveBeenCalledWith(contest, SPORT_EVENT);
  });

  it('skips the good luck emails, and says why, when the contest or its event is gone', async () => {
    for (const gone of [{ contest: null }, { sportEvent: null }]) {
      const { jobs, notices, logger } = setup(gone);

      await expect(jobs.contestStarted({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id })).resolves.toEqual({ changedCount: 0 });

      expect(notices.contestStarted).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        { action: 'email.contestStarted.skipped', data: { contestId: 'contest-1' } },
        expect.any(String),
      );
    }
  });

  it('sends no good luck email, and says why, for a contest reopened or finished before the job ran (#3112)', async () => {
    for (const status of [ContestStatus.OPEN, ContestStatus.COMPLETED]) {
      const { jobs, notices, logger } = setup({ contest: buildContest({ id: 'contest-1', status }) });

      await expect(jobs.contestStarted({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id })).resolves.toEqual({ changedCount: 0 });

      expect(notices.contestStarted).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        { action: 'email.contestStarted.skipped', data: { contestId: 'contest-1' } },
        expect.any(String),
      );
    }
  });

  it('asks for the final results emails with the contest\'s final places read again, best first', async () => {
    const { jobs, notices, contest } = setup();

    await jobs.contestSettled({ contestId: 'contest-1' });

    expect(notices.contestSettled).toHaveBeenCalledWith(contest, {
      scoringDefinitionId: null,
      entries: [
        { entryId: 'entry-1', entryName: 'Alpha', squadId: 'squad-1', squadName: 'Team One', position: 1, displayPosition: '1', score: 3 },
        { entryId: 'entry-2', entryName: 'Bravo', squadId: 'squad-2', squadName: 'Team Two', position: 2, displayPosition: '2', score: 1 },
      ],
    });
  });

  it('skips the final results emails of a contest no longer completed, since its next settlement queues its own job', async () => {
    const { jobs, notices, logger } = setup({ contest: buildContest({ id: 'contest-1', status: ContestStatus.ACTIVE }) });

    await jobs.contestSettled({ contestId: 'contest-1' });

    expect(notices.contestSettled).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      { action: 'email.contestSettled.skipped', data: { contestId: 'contest-1' } },
      expect.any(String),
    );
  });

  it('asks for the results corrected emails with the contest, the corrected slot and its name, as of now: the day caps them (#3060)', async () => {
    const week = buildCoveredSlot({ seasonSlotId: 'week-12', name: 'Week 12' });
    const { jobs, notices } = setup({ contest: buildContest({ id: 'contest-1', status: ContestStatus.COMPLETED, coveredSlots: [week] }) });

    await jobs.contestResultsCorrected({ contestId: 'contest-1', seasonSlotId: 'week-12', resettleJobId: 'job-1' });

    expect(notices.contestResultsCorrected).toHaveBeenCalledWith(expect.objectContaining({ id: 'contest-1' }), { seasonSlotId: 'week-12', name: 'Week 12' }, NOW);
  });

  it('skips the results corrected emails of a contest that is gone or no longer covers the slot', async () => {
    const { jobs, notices, logger } = setup();

    await expect(jobs.contestResultsCorrected({ contestId: 'contest-1', seasonSlotId: 'week-12', resettleJobId: 'job-1' })).resolves.toEqual({ changedCount: 0 });

    expect(notices.contestResultsCorrected).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith({ action: 'email.contestResultsCorrected.skipped', data: { contestId: 'contest-1' } }, expect.any(String));
  });

  it('lets a failure to queue the emails throw, so the runner retries the job', async () => {
    const { jobs, notices } = setup();
    notices.contestSettled.mockRejectedValueOnce(new Error('outbox unavailable'));

    await expect(jobs.contestSettled({ contestId: 'contest-1' })).rejects.toThrow('outbox unavailable');
  });
});

describe('contest email job requests', () => {
  // The job builders are the unit here: what started their jobs is an input the queue is given.
  const queue = new BackgroundJobQueue({ now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: () => TEST_JOB_START });

  it('keys each job by its type and contest, so a second move before it runs queues nothing more', () => {
    expect(contestStartedEmailsJob(queue, 'contest-1', 'sport-event-1')).toEqual({
      type: BackgroundJobType.CONTEST_STARTED_EMAILS,
      payload: { contestId: 'contest-1', sportEventId: 'sport-event-1' },
      sportEventId: 'sport-event-1',
      runAt: undefined,
      start: TEST_JOB_START,
      dedupeKey: 'CONTEST_STARTED_EMAILS:contest-1',
    });
    expect(contestSettledEmailsJob(queue, 'contest-1')).toEqual({
      type: BackgroundJobType.CONTEST_SETTLED_EMAILS,
      payload: { contestId: 'contest-1' },
      runAt: undefined,
      start: TEST_JOB_START,
      dedupeKey: 'CONTEST_SETTLED_EMAILS:contest-1',
    });
  });

  it('refuses a job naming no contest where it is made', () => {
    expect(() => contestSettledEmailsJob(queue, '')).toThrow(InvalidBackgroundJobPayloadError);
    expect(() => contestStartedEmailsJob(queue, 'contest-1', '')).toThrow(InvalidBackgroundJobPayloadError);
  });

  describe('contestEventChanged (#1458)', () => {
    const change = { kind: 'RESCHEDULED', startsAt: '2026-04-16T11:40:00.000Z', previousStart: '2026-04-09T11:40:00.000Z' } as const;

    it('asks for the event changed emails of the contest, with the event at the start the change left it, whatever the contest\'s status now', async () => {
      const { jobs, notices, contest } = setup();

      await jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change });

      expect(notices.contestEventChanged).toHaveBeenCalledWith(contest, { ...SPORT_EVENT, startDate: new Date(change.startsAt) }, change);
    });

    it('skips the event changed emails, and says why, when the contest or its event is gone', async () => {
      for (const gone of [{ contest: null }, { sportEvent: null }]) {
        const { jobs, notices, logger } = setup(gone);

        await jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change });

        expect(notices.contestEventChanged).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith({ action: 'email.sportEventChanged.skipped', data: { contestId: 'contest-1' } }, expect.any(String));
      }
    });

    it('sends nothing, and says why, for an event moved and then moved back before the job ran (#3112)', async () => {
      const { jobs, notices, logger } = setup({ sportEvent: { ...SPORT_EVENT, startDate: new Date(change.previousStart) } });

      await expect(jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change })).resolves.toEqual({ changedCount: 0 });

      expect(notices.contestEventChanged).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith({ action: 'email.sportEventChanged.skipped', data: { contestId: 'contest-1' } }, expect.any(String));
    });

    it('tells a cancellation only while the event is still cancelled (#3112)', async () => {
      const cancelled = { kind: 'CANCELLED', startsAt: '2026-04-23T11:40:00.000Z' } as const;
      const stillCancelled = setup({ sportEvent: { ...SPORT_EVENT, status: SportEventStatus.CANCELLED } });
      const scheduledAgain = setup({ sportEvent: { ...SPORT_EVENT, status: SportEventStatus.SCHEDULED } });

      await expect(stillCancelled.jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change: cancelled })).resolves.toEqual({ changedCount: 2 });
      await expect(scheduledAgain.jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change: cancelled })).resolves.toEqual({ changedCount: 0 });

      expect(stillCancelled.notices.contestEventChanged).toHaveBeenCalled();
      expect(scheduledAgain.notices.contestEventChanged).not.toHaveBeenCalled();
      expect(scheduledAgain.logger.warn).toHaveBeenCalledWith({ action: 'email.sportEventChanged.skipped', data: { contestId: 'contest-1' } }, expect.any(String));
    });

    it('tells a replaced tiebreaker game only while it is still its slot\'s tiebreaker game (#3112)', async () => {
      const replaced = { kind: 'TIEBREAKER_GAME_CHANGED', seasonSlotId: 'week-12', tiebreakerGameId: 'game-2', gameStartsAt: '2026-04-23T20:00:00.000Z' } as const;
      const stands = setup({ slots: [slotWithTiebreaker('week-11', 'game-1'), slotWithTiebreaker('week-12', 'game-2')] });
      const replacedAgain = setup({ slots: [slotWithTiebreaker('week-12', 'game-3')] });

      await expect(stands.jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change: replaced })).resolves.toEqual({ changedCount: 2 });
      await expect(replacedAgain.jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change: replaced })).resolves.toEqual({ changedCount: 0 });

      expect(stands.notices.contestEventChanged).toHaveBeenCalledWith(stands.contest, SPORT_EVENT, replaced);
      expect(replacedAgain.notices.contestEventChanged).not.toHaveBeenCalled();
      expect(replacedAgain.logger.warn).toHaveBeenCalledWith({ action: 'email.sportEventChanged.skipped', data: { contestId: 'contest-1' } }, expect.any(String));
    });

    it('lets a failure to queue the emails throw, so the runner retries the job', async () => {
      const { jobs, notices } = setup();
      notices.contestEventChanged.mockRejectedValueOnce(new Error('outbox unavailable'));

      await expect(jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change })).rejects.toThrow('outbox unavailable');
    });

    it('builds a job keyed by the contest and the change, and refuses a change with no start', () => {
      const queue = new BackgroundJobQueue({ now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: () => TEST_JOB_START });

      expect(contestEventChangedEmailsJob(queue, 'contest-1', { id: 'sport-event-1', startDate: new Date('2026-04-16T11:40:00.000Z') }, { kind: 'CANCELLED' })).toEqual({
        type: BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS,
        payload: { contestId: 'contest-1', sportEventId: 'sport-event-1', change: { kind: 'CANCELLED', startsAt: '2026-04-16T11:40:00.000Z' } },
        sportEventId: 'sport-event-1',
        runAt: undefined,
        start: TEST_JOB_START,
        dedupeKey: 'CONTEST_EVENT_CHANGED_EMAILS:contest-1:sport-event-1:cancelled-2026-04-16T11:40:00.000Z',
      });
      // A payload whose change lost its start, as a stored job written before the field could hold.
      const noStart: BackgroundJobPayload<typeof BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS> = {
        contestId: 'contest-1', sportEventId: 'sport-event-1', change: { kind: 'CANCELLED', startsAt: '2026-04-16T11:40:00.000Z' },
      };
      Reflect.deleteProperty(noStart.change, 'startsAt');
      expect(() => queue.request(BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS, noStart, { dedupeKey: null }))
        .toThrow(InvalidBackgroundJobPayloadError);
    });
  });

  describe('contestReopened (#1808)', () => {
    const reopen = { contestId: 'contest-1', sportEventId: SPORT_EVENT.id, startsAt: '2026-04-30T11:40:00.000Z' };
    const reopenedContest = () => buildContest({ id: 'contest-1', status: ContestStatus.OPEN });
    /** The postponed event as it stands when the job runs: scheduled again to `startDate`. */
    const movedTo = (startDate: string) => ({ ...SPORT_EVENT, status: SportEventStatus.SCHEDULED, startDate: new Date(startDate) }) as SportEvent;

    it('asks for the picks are open again emails of a contest whose computed cutoff is still the start its job names', async () => {
      const sportEvent = movedTo(reopen.startsAt);
      const { jobs, notices, contest } = setup({ contest: reopenedContest(), sportEvent });

      await jobs.contestReopened(reopen);

      expect(notices.contestReopened).toHaveBeenCalledWith(contest, sportEvent, reopen);
    });

    it('sends nothing, and says why, when the contest went live again or its cutoff moved to another start before the job ran', async () => {
      for (const moved of [
        { contest: buildContest({ id: 'contest-1', status: ContestStatus.ACTIVE }), sportEvent: movedTo(reopen.startsAt) },
        { contest: reopenedContest(), sportEvent: movedTo('2026-05-07T11:40:00.000Z') },
      ]) {
        const { jobs, notices, logger } = setup(moved);

        await jobs.contestReopened(reopen);

        expect(notices.contestReopened).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith({ action: 'email.contestReopened.skipped', data: { contestId: 'contest-1' } }, expect.any(String));
      }
    });

    it('sends nothing, and says why, when the contest or its event is gone', async () => {
      for (const gone of [{ contest: null }, { contest: reopenedContest(), sportEvent: null }]) {
        const { jobs, notices, logger } = setup(gone);

        await jobs.contestReopened(reopen);

        expect(notices.contestReopened).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith({ action: 'email.contestReopened.skipped', data: { contestId: 'contest-1' } }, expect.any(String));
      }
    });

    it('builds a job keyed by the contest, the event and the new start, so a later reopen is its own job', () => {
      const queue = new BackgroundJobQueue({ now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: () => TEST_JOB_START });

      expect(contestReopenedEmailsJob(queue, 'contest-1', 'sport-event-1', new Date(reopen.startsAt))).toEqual({
        type: BackgroundJobType.CONTEST_REOPENED_EMAILS,
        payload: { contestId: 'contest-1', sportEventId: 'sport-event-1', startsAt: reopen.startsAt },
        sportEventId: 'sport-event-1',
        runAt: undefined,
        start: TEST_JOB_START,
        dedupeKey: 'CONTEST_REOPENED_EMAILS:contest-1:sport-event-1:reopened-2026-04-30T11:40:00.000Z',
      });
    });
  });
});
