/**
 * The background job repository's Activity read (#1819) against real Postgres, one test per named
 * case of `findActivity` and `findAttentionActivity`: each filter narrows the jobs created inside the window, and each case
 * seeds a job it must return and one it must leave out. The jobs are dated in 2019, a window no
 * other suite writes in. No mocks.
 */
import { randomUUID } from 'node:crypto';
import { JobSchedule, JobStartedAs, BackgroundJobStatus, BackgroundJobType, eventDatesFromSlots, JobTrigger, Sport } from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { testCurrentJobStart, asTestLaidJob } from '../../support/in-memory-background-jobs';
import { scheduleDoorOf } from '../../support/job-schedule-doors';
import { cleanupTestData, eachCallAsWriteRoute, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { fixtureSeasonId } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { sportPlay } from '../../support/sport-play';
import { SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';

const jobIds: string[] = [];
beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await getPrisma().backgroundJob.deleteMany({ where: { id: { in: jobIds } } });
  await cleanupTestData();
  await teardownIntegrationTests();
});

const HOUR = 60 * 60 * 1000;
const NOON = new Date('2019-06-15T12:00:00Z').getTime();
const at = (hoursBefore: number) => new Date(NOON - hoursBefore * HOUR);
const WINDOW = { createdFrom: at(24), createdTo: at(0) };
const repository = () => eachCallAsWriteRoute(integrationOwners().jobQueue.backgroundJobs, ['enqueueReturning']);
/** The delivery port (#4552), each write in a unit of its own. */
const delivery = () => eachCallAsWriteRoute(integrationOwners().jobQueue.jobDelivery, ['markSucceeded']);
const ids = (jobs: ReadonlyArray<{ id: string }>) => jobs.map((job) => job.id);

async function league(withEvent: boolean) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Activity Cases ${randomUUID().slice(0, 8)}` },
  });
  const event = withEvent
    // Its dates as the events service works them out from its slots' (one slot starting at noon).
    ? await prisma.sportEvent.create({ data: { sportLeagueId: sportLeague.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2019), name: 'Activity Cases Event', startDate: expectDefined(eventDatesFromSlots([{ startsAt: at(0), endsAt: null, endsAtPrecision: null }])).startDate } })
    : null;
  return { sportLeagueId: sportLeague.id, sportEventId: event?.id ?? null };
}

/**
 * A job queued as the app queues it, so its league or event is the one its payload names
 * (`BACKGROUND_JOB_SCOPES`), then dated and finished as the test needs.
 */
async function job(input: { scope: { sportLeagueId: string } | { sportEventId: string } | 'none'; createdAt: Date; type?: typeof BackgroundJobType.SYNC_EVENT_FIELD | typeof BackgroundJobType.SYNC_EVENT_SCORES; status?: BackgroundJobStatus }) {
  const repository = eachCallAsWriteRoute(integrationOwners().jobQueue.backgroundJobs, ['enqueueReturning']);
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: repository, currentStart: testCurrentJobStart });
  const { scope } = input;
  const request = asTestLaidJob(() => scope === 'none'
    ? queue.request(BackgroundJobType.RECHECK_REMINDERS, { of: 'ALL_CONTESTS' }, { dedupeKey: null })
    : 'sportLeagueId' in scope
      ? queue.request(BackgroundJobType.SYNC_LEAGUE_EVENTS, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: scope.sportLeagueId }, { dedupeKey: null })
      : queue.request(input.type ?? BackgroundJobType.SYNC_EVENT_FIELD, { of: EventSyncOf.OWN_RUN, sportEventId: scope.sportEventId }, { dedupeKey: null }));
  const queued = await repository.enqueueReturning(request);
  jobIds.push(queued.id);
  const finished = input.status === BackgroundJobStatus.FAILED || input.status === BackgroundJobStatus.SUCCEEDED;
  return getPrisma().backgroundJob.update({
    where: { id: queued.id },
    // A finished job has its finish time (a check constraint).
    data: { createdAt: input.createdAt, status: input.status ?? BackgroundJobStatus.QUEUED, completedAt: finished ? input.createdAt : null },
  });
}

describe('PrismaBackgroundJobRepository.findActivity', () => {
  it('[window-only] returns every job created inside the window, newest first, and leaves out one created before it', async () => {
    const { sportLeagueId, sportEventId } = await league(true);
    const older = await job({ createdAt: at(3), scope: { sportEventId: expectDefined(sportEventId) } });
    const newer = await job({ createdAt: at(1), scope: { sportLeagueId } });
    const unscoped = await job({ createdAt: at(2), scope: 'none' });
    const outside = await job({ createdAt: at(30), scope: { sportLeagueId } });

    const found = ids(await repository().findActivity(WINDOW));

    expect(found.filter((id) => jobIds.includes(id))).toEqual([newer.id, unscoped.id, older.id]);
    expect(found).not.toContain(outside.id);
  });

  it('[by-event] returns only the event\'s own jobs, leaving out its league\'s', async () => {
    const { sportLeagueId, sportEventId } = await league(true);
    const eventJob = await job({ createdAt: at(1), scope: { sportEventId: expectDefined(sportEventId) } });
    await job({ createdAt: at(1), scope: { sportLeagueId } });

    await expect(repository().findActivity({ ...WINDOW, sportEventId: expectDefined(sportEventId) }).then(ids)).resolves.toEqual([eventJob.id]);
  });

  it('[by-league] returns the league\'s own jobs and its events\' jobs, leaving out another league\'s', async () => {
    const mine = await league(true);
    const other = await league(true);
    const own = await job({ createdAt: at(1), scope: { sportLeagueId: mine.sportLeagueId } });
    const ofEvent = await job({ createdAt: at(2), scope: { sportEventId: expectDefined(mine.sportEventId) } });
    await job({ createdAt: at(1), scope: { sportLeagueId: other.sportLeagueId } });
    await job({ createdAt: at(1), scope: { sportEventId: expectDefined(other.sportEventId) } });

    await expect(repository().findActivity({ ...WINDOW, sportLeague: { id: mine.sportLeagueId, sportEventIds: [expectDefined(mine.sportEventId)] } }).then(ids)).resolves.toEqual([own.id, ofEvent.id]);
  });

  it('[league-without-events] returns a league with no events by its own jobs alone, leaving out another league\'s', async () => {
    const empty = await league(false);
    const other = await league(true);
    const own = await job({ createdAt: at(1), scope: { sportLeagueId: empty.sportLeagueId } });
    await job({ createdAt: at(1), scope: { sportEventId: expectDefined(other.sportEventId) } });

    await expect(repository().findActivity({ ...WINDOW, sportLeague: { id: empty.sportLeagueId, sportEventIds: [] } }).then(ids)).resolves.toEqual([own.id]);
  });
});

describe('PrismaBackgroundJobRepository.hasActiveJob', () => {
  it('answers whether a job of the type about the event runs or is queued due by now, and not for one queued later, finished, of another type or another event (#2927)', async () => {
    const { sportEventId } = await league(true);
    const other = await league(true);
    const eventId = expectDefined(sportEventId);
    const now = at(0);
    const active = (sportEventIdAsked: string) => repository().hasActiveJob({ type: BackgroundJobType.SYNC_EVENT_FIELD, sportEventId: sportEventIdAsked, now });

    await job({ scope: { sportEventId: eventId }, createdAt: at(2), status: BackgroundJobStatus.SUCCEEDED });
    await job({ scope: { sportEventId: eventId }, createdAt: at(2), type: BackgroundJobType.SYNC_EVENT_SCORES });
    await job({ scope: { sportEventId: expectDefined(other.sportEventId) }, createdAt: at(2) });
    const later = await job({ scope: { sportEventId: eventId }, createdAt: at(2) });
    await getPrisma().backgroundJob.update({ where: { id: later.id }, data: { runAt: new Date(now.getTime() + HOUR) } });
    await expect(active(eventId)).resolves.toBe(false);

    await getPrisma().backgroundJob.update({ where: { id: later.id }, data: { runAt: now } });
    await expect(active(eventId)).resolves.toBe(true);

    await getPrisma().backgroundJob.update({ where: { id: later.id }, data: { runAt: new Date(now.getTime() + HOUR), status: BackgroundJobStatus.RUNNING, leaseUntil: new Date(now.getTime() + HOUR), startedAt: now } });
    await expect(active(eventId)).resolves.toBe(true);
  });
});

describe('PrismaBackgroundJobRepository.claimDue', () => {
  it('answers the jobs it claims by run time, and two due at the same moment by when each was queued', async () => {
    const runAt = at(5);
    const queuedLater = await job({ scope: 'none', createdAt: at(6) });
    const queuedFirst = await job({ scope: 'none', createdAt: at(7) });
    const runsFirst = await job({ scope: 'none', createdAt: at(4) });
    await getPrisma().backgroundJob.updateMany({ where: { id: { in: [queuedLater.id, queuedFirst.id] } }, data: { runAt } });
    await getPrisma().backgroundJob.update({ where: { id: runsFirst.id }, data: { runAt: at(6) } });

    const claimed = await delivery().claimDue({ now: at(0), limit: 3, leaseUntil: at(-1) });

    expect(ids(claimed)).toEqual([runsFirst.id, queuedFirst.id, queuedLater.id]);
  });

  it('claims nothing, and leaves the job queued, when the only due job is held by another worker\'s claim', async () => {
    // Due long before any other test's jobs, so it is the only one this claim can see.
    const held = await job({ scope: 'none', createdAt: at(1001) });
    await getPrisma().backgroundJob.update({ where: { id: held.id }, data: { runAt: at(1001) } });
    let lockTaken!: () => void;
    let releaseLock!: () => void;
    const taken = new Promise<void>((resolve) => { lockTaken = resolve; });
    const released = new Promise<void>((resolve) => { releaseLock = resolve; });
    const otherWorker = getPrisma().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "background_jobs" WHERE "id" = ${held.id}::uuid FOR UPDATE`;
      lockTaken();
      await released;
    });
    await taken;

    const claimed = await delivery().claimDue({ now: at(1000), limit: 5, leaseUntil: at(999) });
    releaseLock();
    await otherWorker;

    expect(claimed).toEqual([]);
    expect((await getPrisma().backgroundJob.findUniqueOrThrow({ where: { id: held.id } })).status).toBe(BackgroundJobStatus.QUEUED);
  });
});

describe('PrismaBackgroundJobRepository.enqueueAll', () => {
  it('stores what started each job as its request states it, and answers it back on the job', async () => {
    const jobs = integrationOwners().jobQueue.backgroundJobs;
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart });
    const requests = asTestLaidJob(() => [queue, queue.as(JobStartedAs.OWN_REQUEST), scheduleDoorOf(queue, JobSchedule.ENTRY_REMINDERS)]
      .map((door) => door.request(BackgroundJobType.CONTEST_ENTRY_REMINDERS, { contestId: randomUUID() }, { dedupeKey: null })));

    const queued = await Promise.all(requests.map((request) => repository().enqueueReturning(request)));
    jobIds.push(...queued.map((job) => job.id));

    expect(queued.map((job) => job.startedAs)).toEqual([JobStartedAs.FOLLOW_UP, JobStartedAs.OWN_REQUEST, JobStartedAs.SCHEDULE_RUN]);
    const stored = await getPrisma().backgroundJob.findMany({ where: { id: { in: queued.map((job) => job.id) } }, select: { id: true, startedAs: true } });
    expect(queued.map((job) => stored.find((row) => row.id === job.id)?.startedAs)).toEqual(['FOLLOW_UP', 'OWN_REQUEST', 'SCHEDULE_RUN']);
  });

  it('writes nothing and counts none for no requests', async () => {
    await expect(repository().enqueueAll([])).resolves.toBe(0);
  });
});

describe('PrismaBackgroundJobRepository.markClaimed', () => {
  it('[leaves-others] settles only the job its own try claimed, leaving another running job and a stale try of it as they were', async () => {
    const running = async () => {
      const row = await job({ scope: 'none', createdAt: at(3) });
      return getPrisma().backgroundJob.update({ where: { id: row.id }, data: { status: BackgroundJobStatus.RUNNING, attempts: 1, leaseUntil: at(-1) } });
    };
    const mine = await running();
    const other = await running();

    expect(await delivery().markSucceeded({ id: mine.id, attempts: 1 }, at(0), { changedCount: 0 })).toBe(true);
    expect(await delivery().markSucceeded({ id: other.id, attempts: 2 }, at(0), { changedCount: 0 })).toBe(false);

    const rows = await getPrisma().backgroundJob.findMany({ where: { id: { in: [mine.id, other.id] } }, select: { id: true, status: true, completedAt: true, leaseUntil: true } });
    expect(rows.find((row) => row.id === mine.id)).toMatchObject({ status: BackgroundJobStatus.SUCCEEDED, completedAt: at(0), leaseUntil: null });
    expect(rows.find((row) => row.id === other.id)).toMatchObject({ status: BackgroundJobStatus.RUNNING, completedAt: null, leaseUntil: at(-1) });
  });
});

describe('PrismaBackgroundJobRepository.findAttentionActivity', () => {
  // Lists of the test's own choosing, so each case shows one list widening the read on its own.
  const ATTENTION = { statuses: [BackgroundJobStatus.FAILED], types: [BackgroundJobType.SYNC_EVENT_FIELD], triggers: [JobTrigger.WEBHOOK] };
  const scoresJob = async (sportEventId: string, input: { status?: BackgroundJobStatus; trigger?: JobTrigger } = {}) => {
    const row = await job({ createdAt: at(1), scope: { sportEventId }, type: BackgroundJobType.SYNC_EVENT_SCORES, status: input.status });
    return input.trigger === undefined ? row : getPrisma().backgroundJob.update({ where: { id: row.id }, data: { trigger: input.trigger } });
  };

  it('[failed] returns a FAILED job of a type and trigger no list names', async () => {
    const sportEventId = expectDefined((await league(true)).sportEventId);
    const failed = await scoresJob(sportEventId, { status: BackgroundJobStatus.FAILED });

    await expect(repository().findAttentionActivity({ ...WINDOW, sportEventId }, ATTENTION).then(ids)).resolves.toEqual([failed.id]);
  });

  it('[by-type] returns a job of a listed type that neither failed nor was started by a listed trigger', async () => {
    const sportEventId = expectDefined((await league(true)).sportEventId);
    const field = await job({ createdAt: at(1), scope: { sportEventId }, type: BackgroundJobType.SYNC_EVENT_FIELD });

    await expect(repository().findAttentionActivity({ ...WINDOW, sportEventId }, ATTENTION).then(ids)).resolves.toEqual([field.id]);
  });

  it('[by-trigger] returns a job a listed trigger started, whatever its type', async () => {
    const sportEventId = expectDefined((await league(true)).sportEventId);
    const webhook = await scoresJob(sportEventId, { trigger: JobTrigger.WEBHOOK });

    await expect(repository().findAttentionActivity({ ...WINDOW, sportEventId }, ATTENTION).then(ids)).resolves.toEqual([webhook.id]);
  });

  it('[none-of-them] leaves out a job no list names, and a failed one outside the window or another event\'s', async () => {
    const sportEventId = expectDefined((await league(true)).sportEventId);
    const otherEventId = expectDefined((await league(true)).sportEventId);
    await scoresJob(sportEventId);
    await job({ createdAt: at(30), scope: { sportEventId }, type: BackgroundJobType.SYNC_EVENT_SCORES, status: BackgroundJobStatus.FAILED });
    await scoresJob(otherEventId, { status: BackgroundJobStatus.FAILED });

    await expect(repository().findAttentionActivity({ ...WINDOW, sportEventId }, ATTENTION).then(ids)).resolves.toEqual([]);
  });

  it('[window-only] returns every failed job inside the window across leagues and events, newest first, and leaves out a job no list names', async () => {
    const { sportLeagueId, sportEventId } = await league(true);
    const ofEvent = await scoresJob(expectDefined(sportEventId), { status: BackgroundJobStatus.FAILED });
    const ofLeague = await job({ createdAt: at(2), scope: { sportLeagueId }, status: BackgroundJobStatus.FAILED });
    const quiet = await scoresJob(expectDefined(sportEventId));

    const found = ids(await repository().findAttentionActivity(WINDOW, ATTENTION));

    const mine = [ofEvent.id, ofLeague.id, quiet.id];
    expect(found.filter((id) => mine.includes(id))).toEqual([ofEvent.id, ofLeague.id]);
  });

  it('[by-league] returns the league\'s own failed jobs and its events\', leaving out another league\'s', async () => {
    const mine = await league(true);
    const other = await league(true);
    const own = await job({ createdAt: at(1), scope: { sportLeagueId: mine.sportLeagueId }, status: BackgroundJobStatus.FAILED });
    const ofEvent = await job({ createdAt: at(2), scope: { sportEventId: expectDefined(mine.sportEventId) }, type: BackgroundJobType.SYNC_EVENT_SCORES, status: BackgroundJobStatus.FAILED });
    await job({ createdAt: at(1), scope: { sportLeagueId: other.sportLeagueId }, status: BackgroundJobStatus.FAILED });

    await expect(repository().findAttentionActivity({ ...WINDOW, sportLeague: { id: mine.sportLeagueId, sportEventIds: [expectDefined(mine.sportEventId)] } }, ATTENTION).then(ids)).resolves.toEqual([own.id, ofEvent.id]);
  });

  it('[league-without-events] returns a league with no events by its own failed jobs alone, leaving out another league\'s', async () => {
    const empty = await league(false);
    const other = await league(true);
    const own = await job({ createdAt: at(1), scope: { sportLeagueId: empty.sportLeagueId }, status: BackgroundJobStatus.FAILED });
    await job({ createdAt: at(1), scope: { sportEventId: expectDefined(other.sportEventId) }, type: BackgroundJobType.SYNC_EVENT_SCORES, status: BackgroundJobStatus.FAILED });

    await expect(repository().findAttentionActivity({ ...WINDOW, sportLeague: { id: empty.sportLeagueId, sportEventIds: [] } }, ATTENTION).then(ids)).resolves.toEqual([own.id]);
  });
});
