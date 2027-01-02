/**
 * "Event still in draft" (#845 G1), queued by the scheduler's sweep for root admins: the sweep
 * queues one SPORT_EVENT_STILL_DRAFT_EMAILS job per draft (#2917) and the job tells the admins.
 * The events, users and job table are in memory; the email service is the real one over an
 * in-memory outbox, so the tests assert on the emails recorded.
 */
import { JobSchedule, JobStartedAs, BackgroundJobStatus, BackgroundJobType, SeasonSlotStatus, ReleaseCheckHold, ReleaseCheckKey, Sport, SportEventStatus, type ReleaseCheck, type User } from '@poolmaster/shared/domain';
import { EMAIL_SETTINGS, EmailService } from '../../../packages/core-api/src/modules/email';
import { DraftEventNotices, DraftEventNoticesSweep, type DraftEventNoticeDeps, type DraftEventNoticesSweepDeps } from '../../../packages/core-api/src/modules/notifications';
import { sportEventStillDraftEmailsJobHandler } from '../../../packages/core-api/src/modules/notifications/draft-event-notices-job-handler';
import { SportEventStillDraftEmailsJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/draft-event-notices-job';
import { BackgroundJobQueue, BackgroundJobRunner, DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs';
import { inMemoryBackgroundJobs, jobHandlers, testCurrentJobStart, type InMemoryBackgroundJobs, testJobStarts, calledVia, viaSweep } from '../../support/in-memory-background-jobs';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryEmailMessages, inMemoryEmailOptOuts, inMemoryEmailSuppressions, type InMemoryEmailMessages } from '../../support/in-memory-email-messages';
import { TEST_UNSUBSCRIBE, TEST_PLAN_ENTITLEMENTS } from '../../support/email-service';
import { failFirstOutboxWrite } from '../../support/outbox-failures';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import type { WholeSportEvent } from '../../support/sport-event-reads';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING } from '../../support/system-config';
import { emailTemplateDefinitions } from '../../support/email-template-definitions';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

const NOW = new Date('2026-04-02T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const inDays = (days: number) => new Date(NOW.getTime() + days * DAY);

describe('DraftEventNotices', () => {
  let world: InMemoryContestWorld;
  let outbox: InMemoryEmailMessages;
  let blockers: Map<string, ReleaseCheck[]>;
  let logger: ReturnType<typeof fakeLogger>;
  /** The job table the sweep queues each draft's warning on (#2917). */
  let jobRows: InMemoryBackgroundJobs;

  beforeEach(() => {
    jobRows = inMemoryBackgroundJobs();
    world = new InMemoryContestWorld();
    outbox = inMemoryEmailMessages();
    blockers = new Map();
    logger = fakeLogger();
  });

  function notices(): DraftEventNotices {
    return new DraftEventNotices(noticeDeps());
  }

  /** The sweep, built apart from its due reads and the job starter only (#3415). */
  function draftSweep(): DraftEventNoticesSweep {
    return calledVia(new DraftEventNoticesSweep(noticeDeps()), viaSweep);
  }

  /** Both parts' dependencies: the job's handler takes the sender and readiness, the sweep the job starter. */
  function noticeDeps(): DraftEventNoticeDeps & DraftEventNoticesSweepDeps {
    const config = EMAIL_SETTINGS.defaults('prod');
    const users = (): User[] => [...world.users.values()];
    return {
      emailTemplateDefinitions,
      sportEvents: world.sportEventRepo(),
      releaseReadiness: {
        releaseBlockersOf: async (sportEventId) => {
          if (sportEventId === 'unreadable') throw new Error('readiness read failed');
          return { sport: Sport.GOLF, failed: blockers.get(sportEventId) ?? [] };
        },
      },
      users: {
        findActiveRootAdmins: async () => users().filter((user) => user.status === 'ACTIVE' && user.isRootAdmin === true),
      },
      email: new EmailService({ emailTemplateDefinitions, now: () => new Date(),
        messages: outbox,
        providerName: 'smtp',
        readConfig: () => config,
        planEntitlements: TEST_PLAN_ENTITLEMENTS,
        senderAddress: 'noreply@poolmaster.test',
        suppressions: inMemoryEmailSuppressions(),
        optOuts: inMemoryEmailOptOuts(),
        unsubscribe: TEST_UNSUBSCRIBE,
        logger,
      }),
      jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.DRAFT_EVENT_NOTICES),
      appBaseUrl: 'https://app.example.test/',
      logger,
    };
  }

  /** Runs every job queued, each at `now`, as the app's runner would. */
  async function runJobs(service: DraftEventNotices, now: Date): Promise<void> {
    await new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
      unitOfWork: passThroughUnitOfWork,
      jobs: jobRows,
      handlers: jobHandlers({ SPORT_EVENT_STILL_DRAFT_EMAILS: sportEventStillDraftEmailsJobHandler(service, () => now) }),
      logger: fakeLogger(),
    }).drain();
  }

  /** One sweep at `now` as the app runs it: the sweep queues each due draft's job, then the runner runs them. */
  async function sweep(service: DraftEventNotices, now: Date): Promise<void> {
    await draftSweep().queueDue(now);
    await runJobs(service, now);
  }

  const draftJobs = () => jobRows.rows.filter((row) => row.type === BackgroundJobType.SPORT_EVENT_STILL_DRAFT_EMAILS);

  function draft(overrides: Partial<WholeSportEvent> & { startDate: Date }): WholeSportEvent {
    return world.addSportEvent({ status: SportEventStatus.DRAFT, ...overrides });
  }

  it('tells every active root admin, from the app, what a draft starting within 7 days still needs, with a link to the event', async () => {
    const riley = world.addUser({ firstName: 'Riley', isRootAdmin: true });
    world.addUser({ firstName: 'Former', isRootAdmin: true, status: 'INACTIVE' });
    world.addUser({ firstName: 'Member' });
    const masters = draft({ name: 'The Masters', startDate: inDays(6.5) });
    blockers.set(masters.id, [
      { key: ReleaseCheckKey.FIELD_LOADED, passed: false, holds: ReleaseCheckHold.EVERY_RELEASE, value: 0 },
      { key: ReleaseCheckKey.PRICES_ASSIGNED, passed: false, holds: ReleaseCheckHold.EVERY_RELEASE, value: null },
    ]);

    await sweep(notices(), NOW);
    await sweep(notices(), new Date(NOW.getTime() + HOUR));

    expect(outbox.rows.map((row) => [row.templateKey, row.recipientUserId, row.leagueId])).toEqual([['EVENT_STILL_DRAFT', riley.id, undefined]]);
    const text = outbox.rows[0]?.textBody ?? '';
    expect(text).toContain('The Masters starts in 7 days (Wed, Apr 8, 2026) and is still a draft, so no league can set up a contest on it.');
    expect(text).toContain('Still needed before release:\n- its field is not loaded\n- its prices have not been assigned');
    expect(text).toContain(`Open event: https://app.example.test/manage/sports/golf/events/${masters.id}`);
  });

  it('tells again each day until the event starts, and says when one that is ready only needs releasing', async () => {
    const riley = world.addUser({ firstName: 'Riley', isRootAdmin: true });
    const race = draft({ name: 'Daytona 500', sport: Sport.AUTO_RACING, startDate: inDays(2.5) });

    await sweep(notices(), NOW);
    await sweep(notices(), inDays(1));
    await sweep(notices(), inDays(2));
    await sweep(notices(), inDays(2.6));

    const texts = outbox.rows.filter((row) => row.recipientUserId === riley.id).map((row) => row.textBody ?? '');
    expect(texts.map((text) => /starts (in \d days|within a day)/.exec(text)?.[0])).toEqual(['starts in 3 days', 'starts in 2 days', 'starts within a day']);
    expect(texts[0]).toContain('It has everything it needs: release it.');
    expect(texts[0]).toContain(`https://app.example.test/manage/sports/auto-racing/events/${race.id}`);
  });

  it('sends nothing for a draft more than 7 days out or already started, or for a released event', async () => {
    world.addUser({ firstName: 'Riley', isRootAdmin: true });
    draft({ name: 'Far Off', startDate: inDays(7.5) });
    draft({ name: 'Started', startDate: new Date(NOW.getTime() - HOUR) });
    world.addSportEvent({ name: 'Released', status: SportEventStatus.SCHEDULED, startDate: inDays(3) });

    await sweep(notices(), NOW);

    expect(outbox.rows).toEqual([]);
  });

  it('tells about a draft whose first slot already started while a later slot starts within 7 days, counting the days to that slot by its posted start, though the feed calls it under way early (#2049, #3010)', async () => {
    world.addUser({ firstName: 'Riley', isRootAdmin: true });
    const playoffs = draft({ name: 'Playoffs', startDate: new Date(NOW.getTime() - DAY) });
    world.addSeasonSlot(playoffs.id, { startsAt: inDays(2.5), status: SeasonSlotStatus.SCHEDULED });
    const earlyFeed = draft({ name: 'Early Feed', startDate: new Date(NOW.getTime() - DAY) });
    world.addSeasonSlot(earlyFeed.id, { startsAt: inDays(4.5), status: SeasonSlotStatus.IN_PROGRESS });

    await sweep(notices(), NOW);

    expect(outbox.rows.map((row) => row.textBody ?? '').sort()).toEqual([expect.stringContaining('Early Feed starts in 5 days'), expect.stringContaining('Playoffs starts in 3 days')]);
  });

  it('sends nothing for a draft whose slot ahead reached its posted start between the sweep queueing its job and the job running (#3010)', async () => {
    world.addUser({ firstName: 'Riley', isRootAdmin: true });
    const playoffs = draft({ name: 'Playoffs', startDate: new Date(NOW.getTime() - DAY) });
    world.addSeasonSlot(playoffs.id, { startsAt: inDays(2.5), status: SeasonSlotStatus.SCHEDULED });
    const service = notices();

    await draftSweep().queueDue(NOW);
    // The feed is silent: the slot is still SCHEDULED, but its posted start has passed.
    await runJobs(service, inDays(2.6));

    expect(outbox.rows).toEqual([]);
    // The job did nothing worth a row, so the runner deleted it.
    expect(draftJobs()).toEqual([]);
  });

  it('sends nothing for a draft released between the sweep queueing its job and the job running', async () => {
    world.addUser({ firstName: 'Riley', isRootAdmin: true });
    const masters = draft({ name: 'The Masters', startDate: inDays(3) });
    const service = notices();

    await draftSweep().queueDue(NOW);
    world.sportEvents.set(masters.id, { ...masters, status: SportEventStatus.SCHEDULED });
    await runJobs(service, NOW);

    expect(outbox.rows).toEqual([]);
  });

  it('queues one job per draft due and none for a draft whose job is still waiting, then tells nothing itself', async () => {
    world.addUser({ firstName: 'Riley', isRootAdmin: true });
    const masters = draft({ name: 'The Masters', startDate: inDays(3) });
    const race = draft({ name: 'Daytona 500', startDate: inDays(4) });

    await draftSweep().queueDue(NOW);
    await draftSweep().queueDue(new Date(NOW.getTime() + HOUR));

    expect(outbox.rows).toEqual([]);
    expect(draftJobs().map((row) => row.payload)).toEqual([{ sportEventId: masters.id }, { sportEventId: race.id }]);
  });

  it('[run-twice] a draft\'s job run twice the same day tells each root admin once, the second run leaving no row', async () => {
    world.addUser({ firstName: 'Riley', isRootAdmin: true });
    world.addUser({ firstName: 'Sam', isRootAdmin: true });
    const masters = draft({ name: 'The Masters', startDate: inDays(3) });
    const service = notices();

    expect(await service.noticeEvent(masters.id, NOW)).toEqual({ changedCount: 2 });
    expect(await service.noticeEvent(masters.id, new Date(NOW.getTime() + HOUR))).toBe(DISCARD_BACKGROUND_JOB);

    expect(outbox.rows).toHaveLength(2);
  });

  it('tells every root admin on the next sweep when the outbox write fails part way, so no admin is lost to the told check, and a sweep after that tells nobody again', async () => {
    const riley = world.addUser({ firstName: 'Riley', isRootAdmin: true });
    const sam = world.addUser({ firstName: 'Sam', isRootAdmin: true });
    draft({ name: 'The Masters', startDate: inDays(3) });
    failFirstOutboxWrite(outbox);
    const service = notices();

    await sweep(service, NOW);
    expect(draftJobs().map((row) => row.status)).toEqual([BackgroundJobStatus.FAILED]);

    await sweep(service, new Date(NOW.getTime() + 5 * 60 * 1000));
    await sweep(service, new Date(NOW.getTime() + 10 * 60 * 1000));

    expect(outbox.rows.filter((row) => row.templateKey === 'EVENT_STILL_DRAFT').map((row) => row.recipientUserId ?? '').sort((a, b) => a.localeCompare(b))).toEqual([riley.id, sam.id].sort((a, b) => a.localeCompare(b)));
  });

  it('queues no job for a draft already told today, so the sweep does not wake a job every five minutes only for it to find the warning sent', async () => {
    world.addUser({ firstName: 'Riley', isRootAdmin: true });
    draft({ name: 'The Masters', startDate: inDays(3) });
    const service = notices();
    await sweep(service, NOW);
    const before = draftJobs().length;

    await draftSweep().queueDue(new Date(NOW.getTime() + HOUR));

    expect(draftJobs()).toHaveLength(before);
    expect(outbox.rows).toHaveLength(1);
  });

  it('leaves no row for a draft when there is no active root admin to tell', async () => {
    const masters = draft({ name: 'The Masters', startDate: inDays(3) });

    expect(await notices().noticeEvent(masters.id, NOW)).toBe(DISCARD_BACKGROUND_JOB);
  });

  it('greets a root admin with no first name by username, and logs a draft whose readiness cannot be read while still telling the others', async () => {
    const admin = world.addUser({ firstName: '', username: 'commish', isRootAdmin: true });
    draft({ id: 'unreadable', name: 'Broken', startDate: inDays(2) });
    draft({ name: 'Fine', startDate: inDays(3) });

    await sweep(notices(), NOW);

    expect(outbox.rows.map((row) => row.recipientUserId)).toEqual([admin.id]);
    expect(outbox.rows[0]?.textBody).toContain('Hi commish');
    expect(logger.error).toHaveBeenCalledWith(
      { action: 'email.eventStillDraft.failed', data: { sportEventId: 'unreadable', error: 'readiness read failed' } },
      expect.any(String),
    );
    // The sweep is the retry: the failed job is not queued again by the runner.
    const failed = draftJobs().filter((row) => SportEventStillDraftEmailsJobPayloadSchema.parse(row.payload).sportEventId === 'unreadable');
    expect(failed.map(({ status, attempts }) => ({ status, attempts }))).toEqual([{ status: BackgroundJobStatus.FAILED, attempts: 1 }]);
  });
});
