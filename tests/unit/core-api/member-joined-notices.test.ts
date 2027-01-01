/**
 * "New member joined" (#903 B6): the first three people to join a league on a day are told to its
 * commissioners at once, and the rest of a busy day in one email the next day. The league world is
 * in memory; the email service is the real one over an in-memory outbox, so the tests assert on
 * the emails recorded.
 */
import { failFirstOutboxWrite } from '../../support/outbox-failures';
import { JobSchedule, JobStartedAs, LeagueStatus, BackgroundJobStatus, BackgroundJobType, LeagueMembershipStatus, LeagueRole, type League, type User } from '@poolmaster/shared/domain';
import { EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { MemberJoinedNotices, MemberJoinedNoticesSweep } from '../../../packages/core-api/src/modules/notifications';
import { memberJoinedAtOnceJobHandler, memberJoinedNextDayJobHandler } from '../../../packages/core-api/src/modules/notifications/member-joined-job-handler';
import { BackgroundJobQueue, BackgroundJobRunner, DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs';
import { inMemoryBackgroundJobs, jobHandlers, testCurrentJobStart, testJobStarts, calledVia, viaSweep } from '../../support/in-memory-background-jobs';
import { emailServiceInto } from '../../support/email-service';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryEmailMessages, type InMemoryEmailMessages } from '../../support/in-memory-email-messages';
import { inMemoryLeagueWorld, type InMemoryLeagueWorld } from '../../support/in-memory-league-world';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING } from '../../support/system-config';
import { emailTemplateDefinitions } from '../../support/email-template-definitions';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

/** 9am US Eastern (daylight time) on Thursday 2026-10-22. */
const THURSDAY_MORNING = new Date('2026-10-22T13:00:00.000Z');
/** 1am US Eastern on Friday 2026-10-23: Thursday is over there, but the overnight hour hasn't come. */
const FRIDAY_SMALL_HOURS = new Date('2026-10-23T05:00:00.000Z');
/** 3am US Eastern on Friday, the overnight hour (EMAIL_CONFIG.weeklyDigestHour) every scheduled email goes at. */
const FRIDAY_OVERNIGHT = new Date('2026-10-23T07:00:00.000Z');
const MINUTE = 60_000;

describe('MemberJoinedNotices', () => {
  let world: InMemoryLeagueWorld;
  let outbox: InMemoryEmailMessages;
  let league: League;
  let commissioner: User;

  beforeEach(() => {
    world = inMemoryLeagueWorld();
    outbox = inMemoryEmailMessages();
    league = world.addLeague({ name: 'Office Pool', leagueCode: 'OFFICE' });
    commissioner = world.addUser({ firstName: 'Casey', lastName: 'Commish', email: 'casey@example.com' });
    world.addMember({ league, user: commissioner, role: LeagueRole.COMMISSIONER });
  });

  function notices(overrides: { commissionersReadFail?: boolean } = {}) {
    const logger = fakeLogger();
    const jobRows = inMemoryBackgroundJobs();
    const service = new MemberJoinedNotices({ emailTemplateDefinitions,
      memberships: world.memberships,
      leagues: world.leagues,
      squadMemberships: world.squadMemberships,
      users: overrides.commissionersReadFail
        ? { ...world.users, findActiveCommissioners: async () => { throw new Error('connection reset'); } }
        : world.users,
      email: emailServiceInto(outbox),
      appBaseUrl: 'https://app.example.test',
      logger,
    });
    // The sweep is built apart, from its due reads and the job starter only (#3415).
    const sweepPart = calledVia(new MemberJoinedNoticesSweep({
      memberships: world.memberships,
      email: emailServiceInto(outbox),
      readConfig: () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' }),
      jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.MEMBER_JOINED_NOTICES),
    }), viaSweep);
    /**
     * One sweep at `now` as the app runs it (#2851): the sweep queues each busy league's next day
     * email as a LEAGUE_MEMBER_JOINED_EMAILS job, and the runner then runs every job queued.
     */
    const sweep = async (now: Date): Promise<void> => {
      await sweepPart.queueDue(now);
      await new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(),
        unitOfWork: passThroughUnitOfWork,
        jobs: jobRows,
        handlers: jobHandlers({ LEAGUE_MEMBER_JOINED_EMAILS: memberJoinedNextDayJobHandler(service) }),
        logger: fakeLogger(),
      }).drain();
    };
    return { service, sweepPart, logger, sweep, jobRows };
  }

  /**
   * `firstName` joins at `joinedAt`, with a squad of their own, which the world names after them.
   * Joining tells the commissioners, as accepting an invitation does, unless `tell` is false.
   */
  async function join(firstName: string, joinedAt: Date, options: { inLeague?: League; tell?: boolean } = {}) {
    const user = world.addUser({ firstName, lastName: 'Joiner' });
    const { membership } = world.addMember({ league: options.inLeague ?? league, user });
    const joined = world.tables.memberships.patch(membership.id, { joinedAt });
    if (options.tell ?? true) await notices().service.tellJoined(joined.leagueId, joined.userId);
    return { user, membership: joined };
  }

  const joinedEmails = () => outbox.rows.filter((row) => row.templateKey === 'LEAGUE_MEMBER_JOINED');
  const nextDayEmails = () => joinedEmails().filter((row) => row.subject?.includes('more joined') ?? false);

  it('tells the commissioners the next day of every join after the third on a busy day, in the order they joined, in one email', async () => {
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee', 'Eve'].entries()) {
      await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE));
    }

    await notices().sweep(FRIDAY_OVERNIGHT);

    expect(nextDayEmails()).toHaveLength(1);
    const email = expectDefined(nextDayEmails()[0]);
    expect(email).toMatchObject({ recipientEmail: 'casey@example.com', subject: '2 more joined Office Pool' });
    expect(email.textBody).toContain([
      'After the first three, 2 more people joined Office Pool yesterday:',
      'Dee Joiner (Dee Joiner)',
      'Eve Joiner (Eve Joiner)',
    ].join('\n'));
    expect(email.textBody).toContain('The league has 6 members now.');
    expect(email.textBody).toContain('Members and owners: https://app.example.test/league/OFFICE/admin/teams');
  });

  it('counts joins made in the same instant in one fixed order, so the same three are told at once and the next day lists the rest by membership', async () => {
    const joined = [];
    for (const name of ['Ann', 'Ben', 'Cal', 'Dee', 'Eve']) {
      joined.push(await join(name, THURSDAY_MORNING));
    }
    const byMembership = [...joined].sort((left, right) => left.membership.id.localeCompare(right.membership.id));

    await notices().sweep(FRIDAY_OVERNIGHT);

    const email = expectDefined(nextDayEmails()[0]);
    expect(email.textBody).toContain(byMembership.slice(3).map(({ user }) => `${user.firstName} Joiner (${user.firstName} Joiner)`).join('\n'));
  });

  it('tells every commissioner the next day on the next sweep when the outbox write fails part way, so none is lost to the told check, and a sweep after that tells nobody again', async () => {
    const second = world.addUser({ firstName: 'Robin', lastName: 'Commish', email: 'robin@example.com' });
    world.addMember({ league, user: second, role: LeagueRole.COMMISSIONER });
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee'].entries()) {
      await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE));
    }
    failFirstOutboxWrite(outbox);
    const { sweep } = notices();

    await sweep(FRIDAY_OVERNIGHT);
    await sweep(new Date(FRIDAY_OVERNIGHT.getTime() + 5 * MINUTE));
    await sweep(new Date(FRIDAY_OVERNIGHT.getTime() + 10 * MINUTE));

    expect(nextDayEmails().map((row) => row.recipientEmail).sort((a, b) => a.localeCompare(b))).toEqual(['casey@example.com', 'robin@example.com']);
  });

  it('reads who was told for every busy league once for the sweep, the day\'s email in one outbox read and each join\'s own in another, then sends each league\'s email in a job of its own that reads only its own league (#1169, #2851)', async () => {
    const other = world.addLeague({ name: 'Golf Pool', leagueCode: 'GOLF' });
    world.addMember({ league: other, user: commissioner, role: LeagueRole.COMMISSIONER });
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee'].entries()) {
      await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE));
      await join(`${name}2`, new Date(THURSDAY_MORNING.getTime() + index * MINUTE), { inLeague: other });
    }
    const { sweepPart, sweep } = notices();
    const toldReads = [jest.spyOn(outbox, 'findLeaguesTold'), jest.spyOn(outbox, 'findTold')];

    await sweepPart.queueDue(FRIDAY_OVERNIGHT);
    expect(toldReads.map((read) => read.mock.calls.length)).toEqual([1, 1]);
    const leagueRead = jest.spyOn(world.leagues, 'findById');
    await sweep(FRIDAY_OVERNIGHT);

    expect(new Set(nextDayEmails().map((row) => row.subject))).toEqual(new Set(['1 more joined Golf Pool', '1 more joined Office Pool']));
    expect(leagueRead.mock.calls.map(([leagueId]) => leagueId).sort()).toEqual([league.id, other.id].sort());
  });

  it('reads no league and sends nothing on each sweep of a day whose joins were all told at once, though nothing records the day (#1169)', async () => {
    for (const [index, name] of ['Ann', 'Ben'].entries()) {
      await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE));
    }
    await notices().sweep(FRIDAY_OVERNIGHT);
    const leagueReads = [jest.spyOn(world.leagues, 'findByIds'), jest.spyOn(world.leagues, 'findById')];
    const sent = joinedEmails().length;

    await notices().sweep(new Date(FRIDAY_OVERNIGHT.getTime() + 5 * MINUTE));

    expect(joinedEmails()).toHaveLength(sent);
    expect(nextDayEmails()).toEqual([]);
    expect(leagueReads.map((read) => read.mock.calls.length)).toEqual([0, 0]);
  });

  it('reads each busy league\'s commissioners, member count and joiners\' squads in one read each in its own job, naming only that league, however many joiners (#1336, #2851)', async () => {
    const other = world.addLeague({ name: 'Golf Pool', leagueCode: 'GOLF' });
    world.addMember({ league: other, user: commissioner, role: LeagueRole.COMMISSIONER });
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee', 'Eve'].entries()) {
      await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE));
      await join(`${name}2`, new Date(THURSDAY_MORNING.getTime() + index * MINUTE), { inLeague: other });
    }
    const reads = [
      jest.spyOn(world.users, 'findActiveCommissioners'),
      jest.spyOn(world.memberships, 'countActiveByLeagues'),
      jest.spyOn(world.squadMemberships, 'findByLeagueUsersWithSquadName'),
    ];

    await notices().sweep(FRIDAY_OVERNIGHT);

    expect(new Set(nextDayEmails().map((row) => row.subject))).toEqual(new Set(['2 more joined Golf Pool', '2 more joined Office Pool']));
    // One of each per league's job, none across leagues.
    expect(reads.map((read) => read.mock.calls.length)).toEqual([2, 2, 2]);
    for (const read of reads.slice(0, 2)) {
      expect(read.mock.calls.map((call) => [call[0]].flat())).toEqual(expect.arrayContaining([[league.id], [other.id]]));
    }
    const golf = expectDefined(nextDayEmails().find((row) => row.subject === '2 more joined Golf Pool'));
    expect(golf.textBody).toContain('Dee2 Joiner (Dee2 Joiner)\nEve2 Joiner (Eve2 Joiner)');
  });

  it('sends the next-day email once, however many sweeps run that day', async () => {
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee'].entries()) {
      await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE));
    }
    const { sweep } = notices();

    await sweep(FRIDAY_OVERNIGHT);
    await sweep(new Date(FRIDAY_OVERNIGHT.getTime() + 60 * MINUTE));

    expect(nextDayEmails()).toHaveLength(1);
  });

  it('sends nothing the next day when three or fewer joined, as each was told at once', async () => {
    for (const [index, name] of ['Ann', 'Ben', 'Cal'].entries()) {
      await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE));
    }

    await notices().sweep(FRIDAY_OVERNIGHT);

    expect(nextDayEmails()).toHaveLength(0);
  });

  it('counts the day in US Eastern time, so joins late in the Eastern evening belong to that day, not the next UTC one', async () => {
    // 11pm Thursday Eastern is 3am Friday UTC.
    const lateThursday = new Date('2026-10-23T03:00:00.000Z');
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee'].entries()) {
      await join(name, new Date(lateThursday.getTime() + index * MINUTE));
    }

    await notices().sweep(FRIDAY_OVERNIGHT);

    expect(nextDayEmails().map((row) => row.subject)).toEqual(['1 more joined Office Pool']);
  });

  it("keeps each league's busy day to itself: another league's joins don't count toward this one's three", async () => {
    const other = world.addLeague({ name: 'Golf Pool' });
    for (const [index, name] of ['Ann', 'Ben'].entries()) {
      await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE));
      await join(`${name}2`, new Date(THURSDAY_MORNING.getTime() + index * MINUTE), { inLeague: other });
    }

    await notices().sweep(FRIDAY_OVERNIGHT);

    expect(nextDayEmails()).toHaveLength(0);
  });

  it('waits for the overnight hour in US Eastern time before sending the next-day email', async () => {
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee'].entries()) {
      await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE));
    }
    const { sweep } = notices();

    await sweep(FRIDAY_SMALL_HOURS);
    expect(nextDayEmails()).toHaveLength(0);

    await sweep(FRIDAY_OVERNIGHT);
    expect(nextDayEmails().map((row) => row.subject)).toEqual(['1 more joined Office Pool']);
  });

  it('still tells the next day of a fourth joiner who was not told at once when one of the first three left later that day', async () => {
    const { sweep } = notices();
    const joins = [];
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee'].entries()) {
      const joined = await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE));
      joins.push(joined);
    }
    await world.memberships.inactivate(expectDefined(joins[2]).membership);

    await sweep(FRIDAY_OVERNIGHT);

    const nextDay = nextDayEmails();
    expect(nextDay.map((row) => row.subject)).toEqual(['1 more joined Office Pool']);
    expect(expectDefined(nextDay[0]).textBody).toContain('Dee Joiner (Dee Joiner)');
  });

  it('never tells a join twice: one told at once because an earlier join committed after it is left out of the next-day email', async () => {
    const { service, sweep } = notices();
    for (const [index, name] of ['Ann', 'Ben'].entries()) {
      const { membership } = await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE), { tell: false });
      await service.tellJoined(membership.leagueId, membership.userId);
    }
    // Dee commits and is told while Cal, who joined a moment earlier, has not committed yet.
    const dee = await join('Dee', new Date(THURSDAY_MORNING.getTime() + 3 * MINUTE), { tell: false });
    await service.tellJoined(league.id, dee.user.id);
    const cal = await join('Cal', new Date(THURSDAY_MORNING.getTime() + 2 * MINUTE), { tell: false });
    await service.tellJoined(league.id, cal.user.id);

    await sweep(FRIDAY_OVERNIGHT);

    const subjects = joinedEmails().map((row) => row.subject);
    expect(subjects.filter((subject) => subject === 'Dee Joiner joined Office Pool')).toHaveLength(1);
    expect(subjects.filter((subject) => subject?.endsWith('more joined Office Pool') ?? false)).toHaveLength(0);
  });

  it('counts the day across the end of daylight saving: joins late on the Sunday clocks fall back go in Monday\'s email at 3am Eastern', async () => {
    // 11:30pm EST on Sunday 2026-11-01 is 04:30 UTC on Monday.
    const lateSunday = new Date('2026-11-02T04:30:00.000Z');
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee'].entries()) {
      await join(name, new Date(lateSunday.getTime() + index * MINUTE));
    }
    const { sweep } = notices();

    // 2am EST on Monday: not yet the overnight hour.
    await sweep(new Date('2026-11-02T07:00:00.000Z'));
    expect(nextDayEmails()).toHaveLength(0);

    // 3am EST on Monday.
    await sweep(new Date('2026-11-02T08:00:00.000Z'));
    expect(nextDayEmails().map((row) => row.subject)).toEqual(['1 more joined Office Pool']);
  });

  it('tells a join at once when it is among the first three of its day, and not when it is the fourth', async () => {
    const { service } = notices();
    const joins = [];
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee'].entries()) {
      joins.push(await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE), { tell: false }));
    }

    for (const { user } of joins) await service.tellJoined(league.id, user.id);

    expect(joinedEmails().map((row) => row.subject)).toEqual([
      'Ann Joiner joined Office Pool',
      'Ben Joiner joined Office Pool',
      'Cal Joiner joined Office Pool',
    ]);
  });

  it('throws a failure to tell the commissioners at once, failing the job alone for the runner to retry, rather than swallowing it (#3446)', async () => {
    const { service } = notices({ commissionersReadFail: true });
    const { user } = await join('Ann', THURSDAY_MORNING, { tell: false });

    await expect(service.tellJoined(league.id, user.id)).rejects.toThrow();

    expect(joinedEmails()).toHaveLength(0);
  });

  it('tells a join at once only once when its job runs again, and leaves no row the second time', async () => {
    const { service } = notices();
    const { user } = await join('Ann', THURSDAY_MORNING, { tell: false });

    const first = await service.tellJoined(league.id, user.id);
    const second = await service.tellJoined(league.id, user.id);

    expect(first).toEqual({ changedCount: 1, result: { joins: 1 } });
    expect(second).toBe(DISCARD_BACKGROUND_JOB);
    expect(joinedEmails()).toHaveLength(1);
  });

  it('leaves no row, and tells nobody twice, when its job runs only after the next day email already listed the join as not told at once', async () => {
    const joins = [];
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee'].entries()) {
      joins.push(await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE), { tell: false }));
    }
    await notices().sweep(FRIDAY_OVERNIGHT);
    expect(nextDayEmails()).toHaveLength(1);

    await expect(notices().service.tellJoined(league.id, expectDefined(joins[0]).user.id)).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(joinedEmails()).toHaveLength(1);
  });

  it('leaves no row for a joiner who left again before the job ran', async () => {
    const { service } = notices();
    const { user, membership } = await join('Ann', THURSDAY_MORNING, { tell: false });
    world.tables.memberships.patch(membership.id, { status: LeagueMembershipStatus.INACTIVE });

    await expect(service.tellJoined(league.id, user.id)).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(joinedEmails()).toHaveLength(0);
  });

  it('fails a league\'s next day job for good when its email cannot be sent, logging it, with no runner retry: the next sweep is the retry', async () => {
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee'].entries()) {
      await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE));
    }
    const { sweep, jobRows, logger } = notices({ commissionersReadFail: true });

    await sweep(FRIDAY_OVERNIGHT);

    expect(nextDayEmails()).toEqual([]);
    expect(jobRows.rows.filter((row) => row.type === BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAILS).map(({ status, attempts }) => ({ status, attempts })))
      .toEqual([{ status: BackgroundJobStatus.FAILED, attempts: 1 }]);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.memberJoined.nextDayFailed' }), expect.any(String));
  });

  it('sends nothing from a next day job run again for the same day, or once the league has closed', async () => {
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee'].entries()) {
      await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE));
    }
    const { service } = notices();

    await expect(service.tellNextDay(league.id, '2026-10-22')).resolves.toMatchObject({ changedCount: 1 });
    await expect(service.tellNextDay(league.id, '2026-10-22')).resolves.toBe(DISCARD_BACKGROUND_JOB);
    await world.leagues.inactivate(league.id);
    await expect(service.tellNextDay(league.id, '2026-10-21')).resolves.toBe(DISCARD_BACKGROUND_JOB);

    expect(nextDayEmails()).toHaveLength(1);
  });

  it('answers a next day job with no row when nobody joined the league that day, reading no told check', async () => {
    await join('Ann', new Date(THURSDAY_MORNING.getTime()));
    const { service } = notices();
    const toldReads = [jest.spyOn(outbox, 'findLeaguesTold'), jest.spyOn(outbox, 'findTold')];

    await expect(service.tellNextDay(league.id, '2026-10-20')).resolves.toBe(DISCARD_BACKGROUND_JOB);

    expect(toldReads.map((read) => read.mock.calls.length)).toEqual([0, 0]);
    expect(nextDayEmails()).toEqual([]);
  });

  it('tells nobody of joins to a league closed since, neither at once nor the next day', async () => {
    const joins = [];
    for (const [index, name] of ['Ann', 'Ben', 'Cal', 'Dee'].entries()) {
      joins.push(await join(name, new Date(THURSDAY_MORNING.getTime() + index * MINUTE), { tell: false }));
    }
    world.tables.leagues.patch(league.id, { status: LeagueStatus.INACTIVE });

    await notices().service.tellJoined(league.id, expectDefined(joins[0]).user.id);
    await notices().sweep(FRIDAY_OVERNIGHT);

    expect(joinedEmails()).toHaveLength(0);
  });

  it('sends nothing the next day when nobody joined the day before', async () => {
    await notices().sweep(FRIDAY_OVERNIGHT);

    expect(joinedEmails()).toHaveLength(0);
  });
});


describe('New member joined, at once: the job handler (#3446)', () => {
  it('tells the commissioners about the payload\'s join and answers what telling them answered', async () => {
    const tellJoined = jest.fn(() => Promise.resolve(DISCARD_BACKGROUND_JOB));

    const answer = await memberJoinedAtOnceJobHandler({ tellJoined })({ leagueId: 'league-1', userId: 'user-1' });

    expect(tellJoined).toHaveBeenCalledWith('league-1', 'user-1');
    expect(answer).toBe(DISCARD_BACKGROUND_JOB);
  });

  it('lets a failure to tell them fail the job, for the runner to try again', async () => {
    const failure = new Error('outbox refused');

    await expect(memberJoinedAtOnceJobHandler({ tellJoined: () => Promise.reject(failure) })({ leagueId: 'league-1', userId: 'user-1' })).rejects.toBe(failure);
  });
});
