/**
 * The contest started and final results email jobs (#1387): each reads again what the request
 * that moved the contest no longer hands over, and asks the notices for the same emails.
 */
import type { ContestEntryStandingResult, ContestEntryWithSquad, GameLock, SlotTiebreakerRuleRow, SportEventNotice } from '@poolmaster/shared/db';
import { JobStartedAs, BackgroundJobSubjectKind, BackgroundJobType, ContestEventChangeKind, ContestStatus, ContestType, MatchStatus, PickWindowScope, SportEventStatus, type ContestRules } from '@poolmaster/shared/domain';
import {
  ContestEmailJobs,
  contestEventChangedEmailsJob,
  contestSettledEmailsJob,
  contestStartedEmailsJob,
  type ContestEmailJobDeps,
} from '../../../packages/core-api/src/modules/notifications';
import { BackgroundJobQueue, InvalidBackgroundJobPayloadError } from '../../../packages/core-api/src/modules/background-jobs';
import { inMemoryBackgroundJobs, TEST_JOB_START, calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { buildContest, buildCoveredSlot, buildContestConfiguration } from '../../factories';
import type { BackgroundJobPayload } from '../../../packages/core-api/src/modules/background-jobs/background-job-payloads';
import { squaresGameOf } from '../../support/match-sides';
import { fakeLogger } from '../../support/fake-logger';
import { fakeContestConfigurationRepo } from '../../support/repo-fakes';
import type { WholeSportEvent } from '../../support/sport-event-reads';

/** The job's clock. */
const NOW = new Date('2026-04-14T15:00:00.000Z');

const SPORT_EVENT = { id: 'sport-event-1', name: 'Masters Tournament', startDate: new Date('2026-04-23T11:40:00.000Z'), sportLeagueName: 'PGA Tour' } as WholeSportEvent & SportEventNotice;

/** The tiered rules the contest's configuration answers with. */
const TIERED_RULES = { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 };

/** One slot of the event as the tiebreaker read gives it, with its tiebreaker game. */
function slotWithTiebreaker(seasonSlotId: string, tiebreakerGameId: string | null, gameStartsAt: Date | null = null): SlotTiebreakerRuleRow {
  const games = tiebreakerGameId === null ? [] : [{
    id: tiebreakerGameId, scheduledDate: gameStartsAt, roundNumber: 1, status: MatchStatus.SCHEDULED, moved: false, sportEventRoundMatchId: `match-${tiebreakerGameId}`, gameNumber: 1, participantIds: [],
  }];
  return { sportEventId: 'sport-event-1', sportEventSlotId: `event-${seasonSlotId}`, seasonSlotId, tiebreakerGameId, chosen: null, games };
}

function setup(options: { contest?: ReturnType<typeof buildContest> | null; sportEvent?: typeof SPORT_EVENT | null; slots?: SlotTiebreakerRuleRow[]; toldStart?: Date; gameLocks?: GameLock[]; rules?: ContestRules } = {}) {
  const contest = options.contest === undefined ? buildContest({ id: 'contest-1', status: ContestStatus.COMPLETED, contestType: ContestType.SQUARES }) : options.contest;
  const sportEvent = options.sportEvent === undefined ? SPORT_EVENT : options.sportEvent;
  const logger = fakeLogger();
  const notices = {
    contestStarted: jest.fn<Promise<number>, Parameters<ContestEmailJobDeps['notices']['contestStarted']>>(async () => 2),
    contestSettled: jest.fn<Promise<number>, Parameters<ContestEmailJobDeps['notices']['contestSettled']>>(async () => 2),
    contestEventChanged: jest.fn<Promise<number>, Parameters<ContestEmailJobDeps['notices']['contestEventChanged']>>(async () => 2),
    contestResultsCorrected: jest.fn<Promise<number>, Parameters<ContestEmailJobDeps['notices']['contestResultsCorrected']>>(async () => 2),
  };
  const configurations = fakeContestConfigurationRepo({ findForEditByContest: jest.fn(async () => buildContestConfiguration({ contestId: 'contest-1', rules: options.rules ?? TIERED_RULES })) });
  const at = new Date('2026-04-13T00:00:00.000Z');
  const standing = (contestEntryId: string, position: number, totalScore: number): ContestEntryStandingResult => ({
    id: `standing-${contestEntryId}`, contestId: 'contest-1', contestEntryId, position, displayPosition: String(position), scoredPickCount: 1, correctPickCount: null, totalScore, asOf: at, settledAt: at,
  });
  const entry = (id: string, name: string, squadId: string, squadName: string): ContestEntryWithSquad => ({
    id, contestId: 'contest-1', squadId, squadName, entryNumber: 1, name, slots: [], createdAt: at, updatedAt: at,
  });
  const standings = [standing('entry-2', 2, 1), standing('entry-1', 1, 3)];
  const messages = {
    findLastToldStartOfContest: jest.fn(async (): Promise<Date | undefined> => options.toldStart),
    findLastToldLockOfContest: jest.fn(async (): Promise<{ locksAt: Date; toldAt: Date } | undefined> => undefined),
  };
  const gameLocks = jest.fn(async (_gameIds: readonly string[]) => options.gameLocks ?? []);
  const jobs = calledVia(new ContestEmailJobs({
    contests: { findWithCoverageById: jest.fn(async () => contest), findWithDrawById: jest.fn(async () => contest) },
    sportEvents: { findNoticeEvents: jest.fn(async () => (sportEvent === null ? [] : [sportEvent])), findWithRoundCounts: jest.fn(async () => (sportEvent === null ? [] : [sportEvent])) },
    configurations,
    finalStandings: {
      configurations,
      standings: { findByContest: jest.fn(async () => standings) },
      entriesWithSquads: {
        findNamesByContestWithSquad: jest.fn(async () => [
          entry('entry-1', 'Alpha', 'squad-1', 'Team One'),
          entry('entry-2', 'Bravo', 'squad-2', 'Team Two'),
        ]),
      },
    },
    eventGames: { gameLocks },
    slots: { findTiebreakerGame: jest.fn(async (_sportEventId: string, seasonSlotId: string) => {
      const slot = (options.slots ?? []).find((each) => each.seasonSlotId === seasonSlotId);
      const game = slot?.games.find((each) => each.id === slot.tiebreakerGameId);
      return game === undefined ? null : { gameId: game.id, scheduledDate: game.scheduledDate };
    }) },
    messages,
    readEmailConfig: () => ({ rescheduleNoticeGapHours: 24 }),
    notices,
    logger,
    now: () => NOW,
  }), viaJobHandler);
  return { jobs, notices, logger, contest, messages, gameLocks };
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

  it('sends no good luck email, and says why, for a contest no longer live or finished before the job ran (#3112)', async () => {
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
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: () => TEST_JOB_START });

  it('keys each job by its type and contest, so a second move before it runs queues nothing more', () => {
    expect(contestStartedEmailsJob(queue, 'contest-1', 'sport-event-1')).toEqual({
      type: BackgroundJobType.CONTEST_STARTED_EMAILS,
      payload: { contestId: 'contest-1', sportEventId: 'sport-event-1' },
      sportEventId: 'sport-event-1',
      runAt: undefined,
      start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP,
      dedupeKey: 'CONTEST_STARTED_EMAILS:contest-1',
      subject: { kind: BackgroundJobSubjectKind.CONTEST, id: 'contest-1' },
    });
    expect(contestSettledEmailsJob(queue, 'contest-1')).toEqual({
      type: BackgroundJobType.CONTEST_SETTLED_EMAILS,
      payload: { contestId: 'contest-1' },
      runAt: undefined,
      start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP,
      dedupeKey: 'CONTEST_SETTLED_EMAILS:contest-1',
      subject: { kind: BackgroundJobSubjectKind.CONTEST, id: 'contest-1' },
    });
  });

  it('refuses a job naming no contest where it is made', () => {
    expect(() => contestSettledEmailsJob(queue, '')).toThrow(InvalidBackgroundJobPayloadError);
    expect(() => contestStartedEmailsJob(queue, 'contest-1', '')).toThrow(InvalidBackgroundJobPayloadError);
  });

  describe('contestEventChanged (#1458)', () => {
    const change = { kind: 'RESCHEDULED' } as const;
    /** The job's own run: its id keys a move's emails (#3039). */
    const RUN = { jobId: 'job-1' };

    it('asks for the event changed emails of the contest, with the event as it stands when the job runs and the move keyed by this job, whatever the contest\'s status now', async () => {
      const { jobs, notices, contest } = setup();

      await jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change }, RUN);

      expect(notices.contestEventChanged).toHaveBeenCalledWith(contest, SPORT_EVENT, { kind: 'RESCHEDULED', jobId: 'job-1' });
    });

    it('skips the event changed emails, and says why, when the contest or its event is gone', async () => {
      for (const gone of [{ contest: null }, { sportEvent: null }]) {
        const { jobs, notices, logger } = setup(gone);

        await jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change }, RUN);

        expect(notices.contestEventChanged).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith({ action: 'email.sportEventChanged.skipped', data: { contestId: 'contest-1' } }, expect.any(String));
      }
    });

    it('sends nothing, and says why, for a move whose start another job already told this contest, as a second job for one move or a move back to the start told (#3039)', async () => {
      const { jobs, notices, logger } = setup({ toldStart: SPORT_EVENT.startDate });

      await expect(jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change }, RUN)).resolves.toEqual({ changedCount: 0 });

      expect(notices.contestEventChanged).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith({ action: 'email.sportEventChanged.skipped', data: { contestId: 'contest-1' } }, expect.any(String));
    });

    it('tells a move to a start other than the one this contest was last told, reading that start with this job\'s own earlier try left out (#3039)', async () => {
      const { jobs, notices, contest, messages } = setup({ toldStart: new Date('2026-04-16T11:40:00.000Z') });

      await expect(jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change }, RUN)).resolves.toEqual({ changedCount: 2 });

      expect(messages.findLastToldStartOfContest).toHaveBeenCalledWith({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, exceptBackgroundJobId: 'job-1' });
      expect(notices.contestEventChanged).toHaveBeenCalledWith(contest, SPORT_EVENT, { kind: 'RESCHEDULED', jobId: 'job-1' });
    });

    it('tells a squares contest\'s new lock as its own Game\'s, reading that Game alone, and reads no Game for a contest that closes at its event (#3440)', async () => {
      const locksAt = new Date('2026-04-23T17:00:00.000Z');
      const moved = { contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change: { kind: ContestEventChangeKind.LOCK_MOVED, window: { scope: PickWindowScope.CONTEST } } } as const;
      const squares = setup({
        contest: buildContest({ id: 'contest-1', status: ContestStatus.OPEN, contestType: ContestType.SQUARES, squaresGame: squaresGameOf('final') }),
        rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 },
        gameLocks: [{ id: 'final-g1', sportEventId: SPORT_EVENT.id, locksAt }],
      });
      const tiered = setup({ contest: buildContest({ id: 'contest-1', status: ContestStatus.OPEN, contestType: ContestType.TIERED }) });

      await squares.jobs.contestEventChanged(moved, { jobId: 'job-1' });
      await tiered.jobs.contestEventChanged(moved, { jobId: 'job-2' });

      expect(squares.notices.contestEventChanged).toHaveBeenCalledWith(squares.contest, SPORT_EVENT, expect.objectContaining({ entriesCloseAt: locksAt }));
      expect(squares.gameLocks.mock.calls).toEqual([[['final-g1']]]);
      expect(tiered.notices.contestEventChanged).toHaveBeenCalledWith(tiered.contest, SPORT_EVENT, expect.objectContaining({ entriesCloseAt: SPORT_EVENT.startDate }));
      expect(tiered.gameLocks).not.toHaveBeenCalled();
    });

    it('tells a cancellation only while the event is still cancelled (#3112)', async () => {
      const cancelled = { kind: 'CANCELLED' } as const;
      const stillCancelled = setup({ sportEvent: { ...SPORT_EVENT, status: SportEventStatus.CANCELLED } });
      const scheduledAgain = setup({ sportEvent: { ...SPORT_EVENT, status: SportEventStatus.SCHEDULED } });

      await expect(stillCancelled.jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change: cancelled }, RUN)).resolves.toEqual({ changedCount: 2 });
      await expect(scheduledAgain.jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change: cancelled }, RUN)).resolves.toEqual({ changedCount: 0 });

      expect(stillCancelled.notices.contestEventChanged).toHaveBeenCalledWith(stillCancelled.contest, { ...SPORT_EVENT, status: SportEventStatus.CANCELLED }, cancelled);
      expect(scheduledAgain.notices.contestEventChanged).not.toHaveBeenCalled();
      expect(scheduledAgain.logger.warn).toHaveBeenCalledWith({ action: 'email.sportEventChanged.skipped', data: { contestId: 'contest-1' } }, expect.any(String));
    });

    it('tells a replaced tiebreaker game only while it is still its slot\'s tiebreaker game, with the start its Game has when the job runs (#3112, #3039)', async () => {
      const replaced = { kind: 'TIEBREAKER_GAME_CHANGED', seasonSlotId: 'week-12', tiebreakerGameId: 'game-2' } as const;
      const kickoff = new Date('2026-04-23T20:00:00.000Z');
      const stands = setup({ slots: [slotWithTiebreaker('week-11', 'game-1'), slotWithTiebreaker('week-12', 'game-2', kickoff)] });
      const noStartYet = setup({ slots: [slotWithTiebreaker('week-12', 'game-2')] });
      const replacedAgain = setup({ slots: [slotWithTiebreaker('week-12', 'game-3')] });

      await expect(stands.jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change: replaced }, RUN)).resolves.toEqual({ changedCount: 2 });
      await expect(noStartYet.jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change: replaced }, RUN)).resolves.toEqual({ changedCount: 2 });
      await expect(replacedAgain.jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change: replaced }, RUN)).resolves.toEqual({ changedCount: 0 });

      expect(stands.notices.contestEventChanged).toHaveBeenCalledWith(stands.contest, SPORT_EVENT, { ...replaced, gameStartsAt: kickoff });
      expect(noStartYet.notices.contestEventChanged).toHaveBeenCalledWith(noStartYet.contest, SPORT_EVENT, { ...replaced, gameStartsAt: null });
      expect(replacedAgain.notices.contestEventChanged).not.toHaveBeenCalled();
      expect(replacedAgain.logger.warn).toHaveBeenCalledWith({ action: 'email.sportEventChanged.skipped', data: { contestId: 'contest-1' } }, expect.any(String));
    });

    it('lets a failure to queue the emails throw, so the runner retries the job', async () => {
      const { jobs, notices } = setup();
      notices.contestEventChanged.mockRejectedValueOnce(new Error('outbox unavailable'));

      await expect(jobs.contestEventChanged({ contestId: 'contest-1', sportEventId: SPORT_EVENT.id, change }, RUN)).rejects.toThrow('outbox unavailable');
    });

    it('builds a job of ids only, keyed by the contest, the event and the kind of change, so two moves before it runs are one job (#3039)', () => {
      const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: () => TEST_JOB_START });

      expect(contestEventChangedEmailsJob(queue, 'contest-1', 'sport-event-1', { kind: 'CANCELLED' })).toEqual({
        type: BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS,
        payload: { contestId: 'contest-1', sportEventId: 'sport-event-1', change: { kind: 'CANCELLED' } },
        sportEventId: 'sport-event-1',
        runAt: undefined,
        start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP,
        dedupeKey: 'CONTEST_EVENT_CHANGED_EMAILS:contest-1:sport-event-1:cancelled',
      });
      expect(contestEventChangedEmailsJob(queue, 'contest-1', 'sport-event-1', { kind: 'RESCHEDULED' }).dedupeKey)
        .toBe('CONTEST_EVENT_CHANGED_EMAILS:contest-1:sport-event-1:rescheduled');
    });

    it('parses a job queued in the old shape, with the starts it copied, to ids only (#3039)', () => {
      const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: () => TEST_JOB_START });
      const old = { contestId: 'contest-1', sportEventId: 'sport-event-1', change: { kind: 'RESCHEDULED', startsAt: '2026-04-16T11:40:00.000Z', previousStart: '2026-04-09T11:40:00.000Z' } };

      expect(queue.request(BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS, old as BackgroundJobPayload<typeof BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS>, { dedupeKey: null }).payload)
        .toEqual({ contestId: 'contest-1', sportEventId: 'sport-event-1', change: { kind: 'RESCHEDULED' } });
    });
  });
});
