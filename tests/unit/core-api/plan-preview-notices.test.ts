/**
 * The end of a league's Premium preview period (#986): its commissioners are reminded 30, 7 and 1
 * days before, at the overnight hour, and once the date has passed the league moves to Free. The
 * league world is in memory; the email service is the real one over an in-memory outbox, so the
 * tests assert on the emails recorded.
 */
import { JobSchedule, JobStartedAs, LeagueStatus, BackgroundJobStatus, BackgroundJobType, LeaguePlan, LeaguePlanChangeReason, LeagueRole, type League, type User } from '@poolmaster/shared/domain';
import { BackgroundJobQueue, BackgroundJobRunner, DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs';
import { inMemoryBackgroundJobs, jobHandlers, testCurrentJobStart, testJobStarts, calledVia, viaSweep } from '../../support/in-memory-background-jobs';
import { EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { PlanPreviewNotices, PlanPreviewNoticesSweep } from '../../../packages/core-api/src/modules/notifications';
import { planPreviewEndingJobHandler } from '../../../packages/core-api/src/modules/notifications/plan-preview-ending-job-handler';
import { LeaguePlanService } from '../../../packages/core-api/src/modules/plans/league-plan-service';
import { moveEndedPlansToFreeJobHandler } from '../../../packages/core-api/src/modules/plans/move-ended-plans-job';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { emailServiceInto } from '../../support/email-service';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryEmailMessages, type InMemoryEmailMessages } from '../../support/in-memory-email-messages';
import { failFirstOutboxWrite } from '../../support/outbox-failures';
import { inMemoryLeagueWorld, type InMemoryLeagueWorld } from '../../support/in-memory-league-world';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING } from '../../support/system-config';
import { createPlanEntitlements } from '../../../packages/core-api/src/modules/plans/wiring';
import { PLAN_DEFINITION_PORTS } from '../../support/plan-entitlements';
import { emailTemplateDefinitions } from '../../support/email-template-definitions';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

/** 2:30pm US Eastern (daylight time) on Saturday 2027-04-24: the preview period ends. */
const ENDS_AT = new Date('2027-04-24T18:30:00.000Z');
/** 3am US Eastern, the overnight hour (EMAIL_CONFIG.weeklyDigestHour), on an Eastern date in 2027 after daylight time starts. */
const overnight = (date: string) => new Date(`2027-${date}T07:00:00.000Z`);
const HOUR = 60 * 60_000;

describe('PlanPreviewNotices', () => {
  let world: InMemoryLeagueWorld;
  let outbox: InMemoryEmailMessages;
  let league: League;
  let commissioner: User;

  beforeEach(() => {
    world = inMemoryLeagueWorld();
    outbox = inMemoryEmailMessages();
    league = world.addLeague({ name: 'Office Pool', leagueCode: 'OFFICE', plan: LeaguePlan.PREMIUM, planRenewsAt: ENDS_AT });
    commissioner = world.addUser({ firstName: 'Casey', lastName: 'Commish', email: 'casey@example.com' });
    world.addMember({ league, user: commissioner, role: LeagueRole.COMMISSIONER });
  });

  function notices(overrides: { findPlansEndingFails?: boolean; hasEndedFails?: boolean; commissionerReadFails?: boolean } = {}) {
    const logger = fakeLogger();
    const planEntitlements = createPlanEntitlements({ leagues: world.leagues, ...PLAN_DEFINITION_PORTS }, () => PLAN_SETTINGS.defaults({}));
    const jobRows = inMemoryBackgroundJobs();
    const leagues = {
      ...world.leagues,
      ...(overrides.findPlansEndingFails ? { findPlansEndingBetween: async () => { throw new Error('connection reset'); } } : {}),
      ...(overrides.hasEndedFails ? { hasEndedPlans: async () => { throw new Error('ended read failed'); } } : {}),
    };
    const email = emailServiceInto(outbox);
    const readConfig = () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' });
    const service = new PlanPreviewNotices({ emailTemplateDefinitions,
      leagues,
      planEntitlements,
      users: overrides.commissionerReadFails ? { ...world.users, findActiveCommissioners: async () => { throw new Error('connection reset'); } } : world.users,
      email,
      readConfig,
      appBaseUrl: 'https://app.example.test',
      logger,
    });
    // The sweep is built apart, from its due reads and the job starter only (#3415).
    const sweepPart = calledVia(new PlanPreviewNoticesSweep({ emailTemplateDefinitions,
      leagues,
      email,
      readConfig,
      jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.PLAN_PREVIEW_NOTICES),
    }), viaSweep);
    const plans = new LeaguePlanService({ now: () => new Date(), leagues: world.leagues, planEntitlements });
    /** Runs every job queued, at `now`. */
    const runJobs = async (now: Date): Promise<void> => {
      await new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
        unitOfWork: passThroughUnitOfWork,
        jobs: jobRows,
        handlers: jobHandlers({
          LEAGUE_PLAN_PREVIEW_ENDING_EMAILS: planPreviewEndingJobHandler(service, () => now),
          MOVE_ENDED_PLANS_TO_FREE: moveEndedPlansToFreeJobHandler(plans, () => now),
        }),
        logger: fakeLogger(),
      }).drain();
    };
    /**
     * One sweep at `now` as the app runs it (#2852, #3415): the sweep queues each due league's
     * reminder as a LEAGUE_PLAN_PREVIEW_ENDING_EMAILS job, and the move to Free as a
     * MOVE_ENDED_PLANS_TO_FREE job once a league's preview has ended; the runner then runs every
     * job queued.
     */
    const sweep = async (now: Date): Promise<void> => {
      await sweepPart.queueDue(now);
      await runJobs(now);
    };
    return { service, sweepPart, logger, sweep, runJobs, jobRows };
  }

  const reminders = () => outbox.rows.filter((row) => row.templateKey === 'LEAGUE_PLAN_PREVIEW_ENDING');

  it('reminds the commissioners 30 days before the preview period ends, saying what Free allows and linking to the Plan page', async () => {
    await notices().sweep(overnight('03-25'));

    expect(reminders()).toHaveLength(1);
    const email = expectDefined(reminders()[0]);
    expect(email).toMatchObject({ recipientEmail: 'casey@example.com', subject: 'Office Pool\'s Premium preview period ends in 30 days' });
    expect(email.textBody).toContain('Office Pool was gifted Premium for its preview period. The preview period ends in 30 days');
    expect(email.textBody).toContain('After that, Office Pool moves to the Free plan: up to 20 entries per contest and 5 sports leagues a year.');
    expect(email.textBody).toContain('See your plan: https://app.example.test/league/OFFICE/admin/plan');
  });

  it('reminds them again 7 days and 1 day before, the last saying it ends tomorrow', async () => {
    const { sweep } = notices();

    for (const date of ['03-25', '03-26', '04-17', '04-18', '04-23']) {
      await sweep(overnight(date));
    }

    expect(reminders().map((row) => row.subject)).toEqual([
      'Office Pool\'s Premium preview period ends in 30 days',
      'Office Pool\'s Premium preview period ends in 7 days',
      'Office Pool\'s Premium preview period ends tomorrow',
    ]);
  });

  it('reads every ending league\'s told check once for the sweep, then reminds each league in a job of its own that reads only its own told check and its own commissioners, none of its other members (#1336, #2852, #2967)', async () => {
    const leagues = [league];
    const commissioners = [commissioner];
    for (const [index, renewsAt] of [ENDS_AT, ENDS_AT, new Date(ENDS_AT.getTime() + 24 * HOUR)].entries()) {
      const other = world.addLeague({ name: `Pool ${String(index)}`, leagueCode: `POOL${String(index)}`, plan: LeaguePlan.PREMIUM, planRenewsAt: renewsAt });
      const owner = world.addUser({ firstName: `Owner${String(index)}`, lastName: 'Commish' });
      world.addMember({ league: other, user: owner, role: LeagueRole.COMMISSIONER });
      world.addMember({ league: other, user: world.addUser({ firstName: `Member${String(index)}`, lastName: 'Player' }) });
      leagues.push(other);
      commissioners.push(owner);
    }
    const told = jest.spyOn(outbox, 'findLeaguesTold');
    const toldOwn = jest.spyOn(outbox, 'findTold');
    const users = jest.spyOn(world.users, 'findActiveCommissioners');
    const { sweep, jobRows } = notices();

    await sweep(overnight('04-17'));

    expect(reminders()).toHaveLength(4);
    expect(jobRows.rows.filter((row) => row.type === BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS).map((row) => row.payload))
      .toEqual(expect.arrayContaining(leagues.map((each) => ({ leagueId: each.id }))));
    // The sweep's one told check for every league; each league's job asks after its own league only.
    expect(told).toHaveBeenCalledTimes(1);
    expect(toldOwn).toHaveBeenCalledTimes(leagues.length);
    // Each job's read answers again for the same league, to see whom it read.
    const readUsers = (await Promise.all(users.mock.calls.map((args) => world.users.findActiveCommissioners(...args)))).flat();
    expect(new Set(readUsers.map((user) => user.id))).toEqual(new Set(commissioners.map((user) => user.id)));
  });

  it('reads no commissioners on a sweep where every ending league has already been reminded (#1336)', async () => {
    await notices().sweep(overnight('04-17'));
    const memberReads = jest.spyOn(world.users, 'findActiveCommissioners');

    await notices().sweep(new Date(overnight('04-17').getTime() + HOUR));

    expect(reminders()).toHaveLength(1);
    expect(memberReads).not.toHaveBeenCalled();
  });

  it('sends each reminder once, however many sweeps run that day', async () => {
    const { sweep } = notices();

    await sweep(overnight('04-17'));
    await sweep(new Date(overnight('04-17').getTime() + 5 * HOUR));

    expect(reminders()).toHaveLength(1);
  });

  it('reminds every commissioner on the next sweep when the outbox write fails part way, so none is lost to the told check, and a sweep after that reminds nobody again', async () => {
    const second = world.addUser({ firstName: 'Robin', lastName: 'Commish', email: 'robin@example.com' });
    world.addMember({ league, user: second, role: LeagueRole.COMMISSIONER });
    failFirstOutboxWrite(outbox);
    const { sweep } = notices();

    await sweep(overnight('04-17'));
    await sweep(new Date(overnight('04-17').getTime() + HOUR));
    await sweep(new Date(overnight('04-17').getTime() + 2 * HOUR));

    expect(reminders().map((row) => row.recipientEmail).sort((a, b) => a.localeCompare(b))).toEqual(['casey@example.com', 'robin@example.com']);
  });

  it('waits for the overnight hour in US Eastern time before sending a reminder', async () => {
    // 2am Eastern on the day the 30-day reminder is due.
    await notices().sweep(new Date(overnight('03-25').getTime() - HOUR));

    expect(reminders()).toHaveLength(0);
  });

  it('sends only the most urgent reminder due when earlier ones were missed, saying the days really left', async () => {
    const { sweep } = notices();

    await sweep(overnight('04-20'));
    await sweep(overnight('04-21'));

    expect(reminders().map((row) => row.subject)).toEqual(['Office Pool\'s Premium preview period ends in 4 days']);
    expect(expectDefined(reminders()[0]).textBody).toContain('The preview period ends in 4 days');
  });

  it('starts the reminders over for the new date when the preview period is extended', async () => {
    const { sweep } = notices();
    await sweep(overnight('04-17'));
    await world.leagues.extendPlanRenewal(league.id, { renewsAt: new Date('2027-10-24T18:30:00.000Z'), changedById: commissioner.id, giftPlan: LeaguePlan.PREMIUM });

    await sweep(overnight('04-23'));
    await sweep(new Date('2027-09-24T07:00:00.000Z'));

    expect(reminders().map((row) => row.subject)).toEqual([
      'Office Pool\'s Premium preview period ends in 7 days',
      'Office Pool\'s Premium preview period ends in 30 days',
    ]);
  });

  it('tells only the commissioners, not the members', async () => {
    world.addMember({ league, user: world.addUser({ email: 'morgan@example.com' }) });

    await notices().sweep(overnight('03-25'));

    expect(reminders().map((row) => row.recipientEmail)).toEqual(['casey@example.com']);
  });

  it('reminds a commissioner of two leagues ending at the same moment once for each league', async () => {
    const other = world.addLeague({ name: 'Golf Pool', plan: LeaguePlan.PRO, planRenewsAt: ENDS_AT });
    world.addMember({ league: other, user: commissioner, role: LeagueRole.COMMISSIONER });

    await notices().sweep(overnight('03-25'));

    expect(reminders().map((row) => row.subject ?? '').sort((left, right) => left.localeCompare(right))).toEqual([
      'Golf Pool\'s Premium preview period ends in 30 days',
      'Office Pool\'s Premium preview period ends in 30 days',
    ]);
  });

  it('sends no reminder to a league already on Free or no longer active', async () => {
    world.tables.leagues.patch(league.id, { plan: LeaguePlan.FREE });
    const inactive = world.addLeague({ plan: LeaguePlan.PREMIUM, planRenewsAt: ENDS_AT, status: LeagueStatus.INACTIVE });
    world.addMember({ league: inactive, user: commissioner, role: LeagueRole.COMMISSIONER });

    await notices().sweep(overnight('03-25'));

    expect(reminders()).toHaveLength(0);
  });

  it('sends nothing from a league\'s reminder job run before the overnight hour, the day before the first reminder is due, after the league was told, or after it moved to Free', async () => {
    const { service } = notices();

    await expect(service.remindLeague(league.id, new Date(overnight('03-25').getTime() - HOUR))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    await expect(service.remindLeague(league.id, new Date('2027-03-24T19:00:00.000Z'))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    await expect(service.remindLeague(league.id, overnight('03-25'))).resolves.toMatchObject({ changedCount: 1 });
    await expect(service.remindLeague(league.id, overnight('03-25'))).resolves.toBe(DISCARD_BACKGROUND_JOB);
    world.tables.leagues.patch(league.id, { plan: LeaguePlan.FREE });
    await expect(service.remindLeague(league.id, overnight('04-17'))).resolves.toBe(DISCARD_BACKGROUND_JOB);

    expect(reminders()).toHaveLength(1);
  });

  it('fails a league\'s reminder job for good when its reminder cannot be sent, logging it, with no runner retry: the next sweep is the retry', async () => {
    const { sweep, jobRows, logger } = notices({ commissionerReadFails: true });

    await sweep(overnight('03-25'));

    expect(reminders()).toHaveLength(0);
    expect(jobRows.rows.filter((row) => row.type === BackgroundJobType.LEAGUE_PLAN_PREVIEW_ENDING_EMAILS).map(({ status, attempts }) => ({ status, attempts })))
      .toEqual([{ status: BackgroundJobStatus.FAILED, attempts: 1 }]);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.planPreviewEnding.failed' }), expect.any(String));
  });

  it('moves the league to Free once its preview period has ended, with no grace period', async () => {
    const { sweep } = notices();

    await sweep(new Date(ENDS_AT.getTime() - 60_000));
    expect((await world.leagues.findById(league.id))?.plan).toBe(LeaguePlan.PREMIUM);

    await sweep(ENDS_AT);
    expect((await world.leagues.findById(league.id))?.plan).toBe(LeaguePlan.FREE);
    expect(world.planChanges).toEqual([{
      leagueId: league.id, fromPlan: LeaguePlan.PREMIUM, toPlan: LeaguePlan.FREE, changeReason: LeaguePlanChangeReason.PREVIEW_ENDED, changedById: null,
    }]);
  });

  it('leaves no row from a move to Free that finds no ended league, as when a root admin extended the gift after the sweep queued it', async () => {
    const plans = { moveEndedToFree: jest.fn(async () => 0) };

    await expect(moveEndedPlansToFreeJobHandler(plans, () => ENDS_AT)()).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(plans.moveEndedToFree).toHaveBeenCalledWith(ENDS_AT);
  });

  it('still moves an ended league to Free when the reminders fail', async () => {
    const { sweepPart, runJobs } = notices({ findPlansEndingFails: true });
    await expect(sweepPart.queueDue(ENDS_AT)).rejects.toThrow('connection reset');
    await runJobs(ENDS_AT);

    expect((await world.leagues.findById(league.id))?.plan).toBe(LeaguePlan.FREE);
  });

  it('still sends the day\'s reminders when the ended-plans read fails, and the sweep reports that failure', async () => {
    const { sweepPart, runJobs } = notices({ hasEndedFails: true });
    await expect(sweepPart.queueDue(overnight('03-25'))).rejects.toThrow('ended read failed');
    await runJobs(overnight('03-25'));

    expect(reminders()).toHaveLength(1);
  });
});
