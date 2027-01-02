/**
 * Job items against real Postgres (#4552): what only the database can show. Two tasks claiming at
 * once never share an item or a close, what a job is due for is one rule (`jobDueFor`), each claim
 * sends the same statements however many rows it takes, and the table refuses the states the model
 * says never happen. The port's behaviour case by case is the contract suite's.
 */
import { randomUUID } from 'node:crypto';
import { BackgroundJobStatus, BackgroundJobStep, BackgroundJobSubjectKind, BackgroundJobType, JobErrorType, JobItemStatus, JobStartedAs, type JobItemRequest } from '@poolmaster/shared/domain';
import { TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { dueRowClaimsOver } from '../../support/lock-code';
import { expectDefined } from '../../support/expect-defined';
import { asJobUnit, asWriteRouteCalls, getAppPrisma, getPrisma, integrationOwners, jobDeliveryCalls, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { recordStatements, statementCounts } from '../statement-log';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await getPrisma().backgroundJob.deleteMany();
  await teardownIntegrationTests();
});
beforeEach(() => getPrisma().backgroundJob.deleteMany());

const MINUTE = 60_000;
const NOW = new Date('2031-04-01T12:00:00.000Z');
const minutesFromNow = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);
const delivery = () => jobDeliveryCalls();
const items = (count: number, prefix = 'Pool'): JobItemRequest[] =>
  Array.from({ length: count }, (_, index) => ({ subject: { kind: BackgroundJobSubjectKind.CONTEST, id: randomUUID() }, name: `${prefix} ${String(index + 1).padStart(3, '0')}` }));

/** A slot's settle job queued, claimed and listed with these items: it waits on them. Answers its id. */
async function listed(of: readonly JobItemRequest[]): Promise<string> {
  const queued = await asWriteRouteCalls(integrationOwners().jobQueue.backgroundJobs).enqueueReturning({
    type: BackgroundJobType.SETTLE_SLOT_CONTESTS,
    payload: { seasonSlotId: randomUUID(), settleAt: NOW.toISOString() },
    runAt: minutesFromNow(-5),
    start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP,
  });
  const claim = expectDefined((await delivery().claimDue({ now: NOW, limit: 50, leaseUntil: minutesFromNow(10) })).find((job) => job.id === queued.id));
  expect(await delivery().markListed(claim, of, NOW)).toBe(true);
  return queued.id;
}

/** Ends every item of the job done, as its tries would. */
async function endItems(jobId: string): Promise<void> {
  await getPrisma().jobItem.updateMany({ where: { jobId }, data: { status: JobItemStatus.SUCCEEDED, completedAt: NOW, changedCount: 1, leaseUntil: null } });
}

const claimItems = (limit: number, at: Date = NOW) => delivery().items.claimDue({ now: at, limit, leaseUntil: new Date(at.getTime() + 10 * MINUTE) });
const claimJobs = (limit: number, at: Date = NOW) => delivery().claimDue({ now: at, limit, leaseUntil: new Date(at.getTime() + 10 * MINUTE) });

describe('PrismaJobItemRepository.markClaimed', () => {
  it('[leaves-others] ends only the item its own try claimed, leaving the job\'s other running item and a stale try of it as they were', async () => {
    const jobId = await listed(items(2));
    const [mine, other] = await claimItems(2);
    const { item: mineItem } = expectDefined(mine);
    const { item: otherItem } = expectDefined(other);

    expect(await delivery().items.markSucceeded({ id: mineItem.id, attempts: 1, startedAt: mineItem.startedAt }, minutesFromNow(1), { changedCount: 3 })).toBe(true);
    expect(await delivery().items.markSucceeded({ id: otherItem.id, attempts: 2, startedAt: otherItem.startedAt }, minutesFromNow(1), { changedCount: 3 })).toBe(false);

    const rows = await getPrisma().jobItem.findMany({ where: { jobId }, select: { id: true, status: true, completedAt: true, changedCount: true } });
    expect(rows.find((row) => row.id === mineItem.id)).toEqual({ id: mineItem.id, status: JobItemStatus.SUCCEEDED, completedAt: minutesFromNow(1), changedCount: 3 });
    expect(rows.find((row) => row.id === otherItem.id)).toEqual({ id: otherItem.id, status: JobItemStatus.RUNNING, completedAt: null, changedCount: null });
  });
});

describe('PrismaJobItemRepository.saveListed', () => {
  it('saves an item named by a code with no subject row, cuts a name longer than its column to 300 characters, and hands both back to the claim as listed', async () => {
    const contestId = randomUUID();
    const jobId = await listed([
      { subject: { code: 'ROSTERS' }, name: 'Rosters' },
      { subject: { kind: BackgroundJobSubjectKind.CONTEST, id: contestId }, name: 'x'.repeat(400) },
    ]);

    const claimed = await claimItems(5);

    const subjects = claimed.map((claim) => ({ jobId: claim.job.id, subject: claim.item.subject, name: claim.item.name.length }));
    expect(subjects).toEqual(expect.arrayContaining([
      { jobId, subject: { code: 'ROSTERS' }, name: 7 },
      { jobId, subject: { kind: BackgroundJobSubjectKind.CONTEST, id: contestId }, name: 300 },
    ]));
    expect(subjects).toHaveLength(2);
  });
});

describe('two tasks claiming job items at once', () => {
  it('never hand one item to both: every item of 60 is claimed once across four claims racing for 20 each', async () => {
    const jobId = await listed(items(60));

    const claims = await Promise.all([claimItems(20), claimItems(20), claimItems(20), claimItems(20)]);

    const claimed = claims.flat().map((claim) => claim.item.id);
    expect(new Set(claimed).size).toBe(claimed.length);
    // A racing claim skips the rows another holds, so a pass may take fewer: what is left is claimed by the next.
    const rest = await claimItems(60);
    expect(new Set([...claimed, ...rest.map((claim) => claim.item.id)]).size).toBe(60);
    await expect(getPrisma().jobItem.count({ where: { jobId, status: JobItemStatus.RUNNING, attempts: 1 } })).resolves.toBe(60);
  });

  it('skips an item another task\'s claim holds rather than waiting for it, and leaves it queued', async () => {
    const jobId = await listed(items(2));
    const [held, free] = await getPrisma().jobItem.findMany({ where: { jobId }, orderBy: { name: 'asc' }, select: { id: true } });
    let lockTaken!: () => void;
    let releaseLock!: () => void;
    const taken = new Promise<void>((resolve) => { lockTaken = resolve; });
    const released = new Promise<void>((resolve) => { releaseLock = resolve; });
    const otherTask = getPrisma().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "job_items" WHERE "id" = ${expectDefined(held).id}::uuid FOR UPDATE`;
      lockTaken();
      await released;
    });
    await taken;

    const claimed = await claimItems(5);
    releaseLock();
    await otherTask;

    expect(claimed.map((claim) => claim.item.id)).toEqual([expectDefined(free).id]);
    await expect(getPrisma().jobItem.findUniqueOrThrow({ where: { id: expectDefined(held).id }, select: { status: true, attempts: true } })).resolves.toEqual({ status: JobItemStatus.QUEUED, attempts: 0 });
  });
});

describe('two tasks ending a job\'s last two items at once', () => {
  it('close the job once: of the claims both make as their items end, exactly one is handed the close', async () => {
    const jobId = await listed(items(2));
    const [first, second] = await claimItems(2);

    const closes = await Promise.all([
      delivery().items.markSucceeded(expectDefined(first).item, NOW, { changedCount: 1 }).then(() => claimJobs(5)),
      delivery().items.markSucceeded(expectDefined(second).item, NOW, { changedCount: 1 }).then(() => claimJobs(5)),
    ]);
    // A claim that raced the other item's end saw it still running: the next pass is the net.
    const net = await claimJobs(5);

    expect([...closes.flat(), ...net].map((job) => [job.id, job.step, job.attempts])).toEqual([[jobId, BackgroundJobStep.CLOSE, 1]]);
    await expect(getPrisma().backgroundJob.findUniqueOrThrow({ where: { id: jobId }, select: { status: true, step: true, attempts: true } }))
      .resolves.toEqual({ status: BackgroundJobStatus.RUNNING, step: BackgroundJobStep.CLOSE, attempts: 1 });
  });
});

describe('DueRowClaims: what a job is due for (jobDueFor)', () => {
  const dueFor = async (at: Date) => (await asJobUnit(() => dueRowClaimsOver(getAppPrisma()).dueBackgroundJobs(at, 50))).map((row): [string, string] => [row.id, row.dueFor]);

  it('[leaves-others] answers a queued job and a running one whose lease ended as due for a try, a job whose items have all ended as due for its close, and never a job waiting on an item, one queued for later, one still leased or one finished', async () => {
    const jobs = asWriteRouteCalls(integrationOwners().jobQueue.backgroundJobs);
    const plain = (runAt: Date) => jobs.enqueueReturning({ type: BackgroundJobType.MOVE_ENDED_PLANS_TO_FREE, payload: {}, runAt, start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP });
    // Every job is listed first: a claim takes whatever is due, so nothing is ended until all are waiting.
    const [waitingOnQueued, waitingOnRunning, partlyEnded, allEnded, closing, lapsedClose] = [
      await listed(items(2, 'Queued')), await listed(items(1, 'Running')), await listed(items(2, 'Partly')),
      await listed(items(2, 'Ended')), await listed(items(1, 'Closing')), await listed(items(1, 'Lapsed')),
    ];
    await getPrisma().jobItem.updateMany({ where: { jobId: waitingOnRunning }, data: { status: JobItemStatus.RUNNING, attempts: 1, leaseUntil: minutesFromNow(-60) } });
    await getPrisma().jobItem.updateMany({ where: { jobId: partlyEnded, name: 'Partly 001' }, data: { status: JobItemStatus.FAILED, completedAt: NOW, errorType: JobErrorType.BAD_DATA, lastError: 'no' } });
    // A close claimed now holds its lease; one claimed earlier by a task that stopped has lost it.
    await endItems(closing);
    expect((await claimJobs(5)).map((job) => [job.id, job.step])).toEqual([[closing, BackgroundJobStep.CLOSE]]);
    await endItems(lapsedClose);
    await getPrisma().backgroundJob.update({ where: { id: lapsedClose }, data: { step: BackgroundJobStep.CLOSE, attempts: 1, leaseUntil: minutesFromNow(-1) } });
    await endItems(allEnded);
    const due = await plain(minutesFromNow(-1));
    const later = await plain(minutesFromNow(30));
    const finished = await plain(minutesFromNow(-2));
    await getPrisma().backgroundJob.update({ where: { id: finished.id }, data: { status: BackgroundJobStatus.SUCCEEDED, completedAt: NOW } });

    const answered = await dueFor(NOW);

    expect(new Map<string, string>(answered)).toEqual(new Map([[allEnded, 'CLOSE'], [lapsedClose, 'TRY'], [due.id, 'TRY']]));
    expect(answered.map(([id]) => id)).not.toEqual(expect.arrayContaining([waitingOnQueued, waitingOnRunning, partlyEnded, closing, later.id, finished.id]));
  });

  it('answers whether anything is due with one read and no transaction, and the same for items', async () => {
    const claims = dueRowClaimsOver(getAppPrisma());
    const idle = await recordStatements(async () => [await claims.anyBackgroundJobDue(NOW), await claims.anyJobItemDue(NOW)]);
    const jobId = await listed(items(1));

    expect(idle.result).toEqual([false, false]);
    expect(idle.statements).toHaveLength(2);
    await expect(claims.anyJobItemDue(NOW)).resolves.toBe(true);
    await expect(claims.anyBackgroundJobDue(NOW)).resolves.toBe(false);
    await endItems(jobId);
    await expect(claims.anyBackgroundJobDue(NOW)).resolves.toBe(true);
    await expect(claims.anyJobItemDue(NOW)).resolves.toBe(false);
  });
});

describe('claims send the same statements however many rows they take', () => {
  it('claims 40 items with the statements it claims 2 with, and an idle item claim is one read', async () => {
    const counts = async (count: number) => {
      await getPrisma().backgroundJob.deleteMany();
      await listed(items(count));
      const { result, statements } = await recordStatements(() => claimItems(count));
      expect(result).toHaveLength(count);
      return statementCounts(statements);
    };

    expect(await counts(40)).toEqual(await counts(2));
    const idle = await recordStatements(() => claimItems(10));
    expect(idle.result).toEqual([]);
    // Its unit of work opens; the one statement that reads a table is the look for anything due.
    expect(idle.statements.filter((statement) => /"job_items"|"background_jobs"/.test(statement.sql))).toHaveLength(1);
  });

  it('claims 10 jobs for their close with the statements it claims 1 with', async () => {
    const counts = async (count: number) => {
      await getPrisma().backgroundJob.deleteMany();
      // Listed first, ended after: a claim takes whatever is due.
      const listedIds: string[] = [];
      for (let index = 0; index < count; index++) listedIds.push(await listed(items(2)));
      await getPrisma().jobItem.updateMany({ where: { jobId: { in: listedIds } }, data: { status: JobItemStatus.SUCCEEDED, completedAt: NOW, changedCount: 1, leaseUntil: null } });
      const { result, statements } = await recordStatements(() => claimJobs(count));
      expect(result.map((job) => job.step)).toEqual(Array(count).fill(BackgroundJobStep.CLOSE));
      return statementCounts(statements);
    };

    expect(await counts(10)).toEqual(await counts(1));
  });

  it('saves 200 listed items with the statements it saves 2 with, and counts a job\'s 200 ended items with those it counts 2 with', async () => {
    const jobs = asWriteRouteCalls(integrationOwners().jobQueue.backgroundJobs);
    const counts = async (count: number) => {
      const queued = await jobs.enqueueReturning({ type: BackgroundJobType.SETTLE_SLOT_CONTESTS, payload: { seasonSlotId: randomUUID(), settleAt: NOW.toISOString() }, runAt: minutesFromNow(-5), start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP });
      const claim = expectDefined((await claimJobs(50)).find((job) => job.id === queued.id));
      const list = await recordStatements(() => delivery().markListed(claim, items(count), NOW));
      await getPrisma().jobItem.updateMany({ where: { jobId: queued.id }, data: { status: JobItemStatus.FAILED, completedAt: NOW, errorType: JobErrorType.BAD_DATA, lastError: 'no' } });
      const ended = await recordStatements(() => delivery().items.endedOf(queued.id));
      expect(ended.result.counts.FAILED).toBe(count);
      return [statementCounts(list.statements), statementCounts(ended.statements)];
    };

    expect(await counts(200)).toEqual(await counts(2));
  });
});

describe('a root admin\'s retry of failed items and the reads of an opened job (#4495)', () => {
  /** A finished job of `count` failed items and one done. */
  async function partlyFailed(count: number) {
    const jobId = await listed(items(count + 1));
    await endItems(jobId);
    const [done] = await getPrisma().jobItem.findMany({ where: { jobId }, orderBy: { name: 'asc' }, take: 1, select: { id: true } });
    await getPrisma().jobItem.updateMany({ where: { jobId, id: { not: expectDefined(done).id } }, data: { status: JobItemStatus.FAILED, changedCount: null, attempts: 4, errorType: JobErrorType.BAD_DATA, lastError: 'no' } });
    const close = expectDefined((await claimJobs(5)).find((job) => job.id === jobId));
    expect(await delivery().markCompletedWithItemErrors(close, NOW, { changedCount: 1, itemErrorCount: count })).toBe(true);
    return jobId;
  }
  const records = () => asWriteRouteCalls(integrationOwners().jobQueue.backgroundJobs);

  it('retries 40 failed items, counts a job\'s items and lists them with the statements each sends for 2', async () => {
    const counts = async (failed: number) => {
      const jobId = await partlyFailed(failed);
      const count = await recordStatements(() => records().countItemsByStatus(jobId));
      const list = await recordStatements(() => records().findItems(jobId, [JobItemStatus.FAILED]));
      const retry = await recordStatements(() => records().requeueFailedItems(jobId, minutesFromNow(1)));
      expect([count.result.FAILED, list.result.length, retry.result]).toEqual([failed, failed, expect.objectContaining({ itemsToRun: failed })]);
      return [count, list, retry].map((each) => statementCounts(each.statements));
    };

    expect(await counts(40)).toEqual(await counts(2));
  });

  it('queues each failed item once when two root admins retry the job at the same moment: one retry runs them, the other finds nothing to retry', async () => {
    const jobId = await partlyFailed(3);

    const both = await Promise.all([records().requeueFailedItems(jobId, minutesFromNow(1)), records().requeueFailedItems(jobId, minutesFromNow(2))]);

    expect(both.map((each) => each.outcome).sort()).toEqual(['NO_FAILED_ITEMS', 'REQUEUED']);
    const queued = await getPrisma().jobItem.findMany({ where: { jobId, status: JobItemStatus.QUEUED }, select: { attempts: true, runAt: true } });
    expect(queued).toHaveLength(3);
    expect(new Set(queued.map((item) => item.runAt.getTime())).size).toBe(1);
  });
});

describe('the job and item tables refuse what the model says never happens', () => {
  it('refuses a job waiting on its items under a lease or out of RUNNING, an item count below zero, and a running job with no lease at any other step', async () => {
    const jobId = await listed(items(1));
    const update = (data: Parameters<ReturnType<typeof getPrisma>['backgroundJob']['update']>[0]['data']) => getPrisma().backgroundJob.update({ where: { id: jobId }, data });

    await expect(update({ leaseUntil: minutesFromNow(10) })).rejects.toThrow(/background_jobs_leased_when_running/);
    await expect(update({ status: BackgroundJobStatus.QUEUED })).rejects.toThrow(/background_jobs_leased_when_running/);
    await expect(update({ step: BackgroundJobStep.CLOSE })).rejects.toThrow(/background_jobs_leased_when_running/);
    await expect(update({ itemCount: -1 })).rejects.toThrow(/background_jobs_item_count_check/);
  });

  it('refuses an item about both a row and a code or neither, a running item with no lease, a finished item with no finish time, a second item of one job about the same row, and drops a job\'s items with the job', async () => {
    const jobId = await listed(items(1));
    const item = await getPrisma().jobItem.findFirstOrThrow({ where: { jobId } });
    const update = (data: Parameters<ReturnType<typeof getPrisma>['jobItem']['update']>[0]['data']) => getPrisma().jobItem.update({ where: { id: item.id }, data });

    await expect(update({ code: 'both' })).rejects.toThrow(/job_items_subject_check/);
    await expect(update({ subjectId: null, subjectKind: null })).rejects.toThrow(/job_items_subject_check/);
    await expect(update({ status: JobItemStatus.RUNNING })).rejects.toThrow(/job_items_leased_when_running/);
    await expect(update({ status: JobItemStatus.SUCCEEDED })).rejects.toThrow(/job_items_completed_when_finished/);
    await expect(update({ attempts: -1 })).rejects.toThrow(/job_items_attempts_check/);
    await expect(getPrisma().jobItem.create({ data: { jobId, subjectKind: item.subjectKind, subjectId: item.subjectId, name: 'Again' } })).rejects.toThrow(/Unique constraint/);

    await getPrisma().backgroundJob.delete({ where: { id: jobId } });
    await expect(getPrisma().jobItem.count({ where: { jobId } })).resolves.toBe(0);
  });
});
