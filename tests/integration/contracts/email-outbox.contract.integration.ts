/**
 * The email outbox's contract, with its suppression and opt-out lists: the same cases against the
 * Prisma adapters and the in-memory fakes the sender and notice tests use (rules/testing-rules.md
 * §2 *In-memory fakes*).
 */
import { randomUUID } from 'node:crypto';
import type { EmailMessageDelivery, EmailMessageRecord, EmailMessageRepository, EmailOptOutRepository, EmailSuppressionRepository } from '@poolmaster/shared/db';
import { EmailMessageStatus, EmailSubjectKind, NO_EMAIL_SUBJECT, OptionalEmailCategory, type EmailSubject } from '@poolmaster/shared/domain';
import { inMemoryEmailMessages, inMemoryEmailOptOuts, inMemoryEmailSuppressions } from '../../support/in-memory-email-messages';
import { asWriteRouteCalls, cleanupTestData, createTestUser, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';
import { seedContest, seedEvent, seedLeague } from './postgres-rows';

const RUN = randomUUID().slice(0, 8);
const MINUTE = 60_000;
/** Emails here are due in 2000, so a claim by then sees only this file's rows. */
const DUE = new Date('2000-01-01T00:00:00.000Z');
const minutesAfterDue = (minutes: number) => new Date(DUE.getTime() + minutes * MINUTE);
/**
 * The window cases' emails are created at minutes after this, a moment no other file's email has
 * (#3824): a window counts every email in it, and the files before this one leave theirs behind.
 */
const CREATED_FROM = new Date('1980-01-01T00:00:00.000Z');
const minutesAfterCreatedFrom = (minutes: number) => new Date(CREATED_FROM.getTime() + minutes * MINUTE);

/** The rows an email names, which Postgres holds as real rows and the fake takes as any ids. */
interface Named {
  leagueId: string;
  otherLeagueId: string;
  contestId: string;
  sportEventId: string;
  otherSportEventId: string;
  userIds: [string, string];
}

interface OutboxWorld extends Named {
  messages: EmailMessageRepository;
  delivery: EmailMessageDelivery;
  suppressions: EmailSuppressionRepository;
  optOuts: EmailOptOutRepository;
  /** Records an email as created at `createdAt` and answers its id: set-up, as the window cases need. */
  recordedAt: (createdAt: Date, input: EmailMessageRecord) => Promise<string>;
}

let postgresRows: Named | null = null;

beforeAll(() => setupIntegrationTests());
afterEach(() => getPrisma().emailMessage.deleteMany({ where: { recipientEmail: { startsWith: `contract-${RUN}-` } } }));
afterAll(async () => {
  await getPrisma().emailSuppression.deleteMany({ where: { email: { startsWith: `contract-${RUN}-` } } });
  await cleanupTestData();
  await teardownIntegrationTests();
});

let recipientCount = 0;
/** A new recipient each call, so two records are two emails unless a case names the same one. */
function recipient(): string {
  recipientCount += 1;
  return `contract-${RUN}-${String(recipientCount)}@integration.test`;
}

type QueuedRecord = Extract<EmailMessageRecord, { status: 'QUEUED' }>;

function queued(world: Named, overrides: Partial<QueuedRecord> = {}): QueuedRecord {
  return {
    templateKey: 'YEAR_IN_REVIEW',
    recipientEmail: recipient(),
    about: { kind: EmailSubjectKind.LEAGUE_YEAR, leagueId: world.leagueId, championshipYear: 2026 },
    leagueId: world.leagueId,
    fromName: 'Contract League',
    fromAddress: 'contract@integration.test',
    status: EmailMessageStatus.QUEUED,
    subject: 'Your year',
    textBody: 'Text',
    htmlBody: '<p>Text</p>',
    dueAt: DUE,
    ...overrides,
  };
}

/** A move of `sportEventId` to `startsAt` told by the job `backgroundJobId` (#3039), by default a job of its own. */
function move(world: Named, sportEventId: string, startsAt: Date, backgroundJobId: string = randomUUID()): EmailMessageRecord {
  const about: EmailSubject = { kind: EmailSubjectKind.CONTEST_EVENT_RESCHEDULED, contestId: world.contestId, sportEventId, backgroundJobId, startsAt };
  return queued(world, { templateKey: 'CONTEST_EVENT_CHANGED', about, contestId: world.contestId });
}

/** A lock move of `sportEventId` to `locksAt` told by the job `backgroundJobId` (#3440), by default a job of its own. */
function lockMove(world: Named, sportEventId: string, locksAt: Date, backgroundJobId: string = randomUUID()): EmailMessageRecord {
  const about: EmailSubject = { kind: EmailSubjectKind.CONTEST_LOCK_MOVED, contestId: world.contestId, sportEventId, backgroundJobId, locksAt };
  return queued(world, { templateKey: 'CONTEST_EVENT_CHANGED', about, contestId: world.contestId });
}

/** Records an email and answers its id. */
async function recorded(messages: EmailMessageRepository, input: EmailMessageRecord): Promise<string> {
  return (await messages.record(input)).message.id;
}

/** The claim `claimed` gave an email: its first attempt (#3021). */
function firstClaim(id: string) {
  return { id, attempts: 1 };
}

/** Records an email due at DUE and claims it, so a sender's mark applies to it. */
async function claimed(world: OutboxWorld, input: EmailMessageRecord = queued(world)): Promise<string> {
  const id = await recorded(world.messages, input);
  await world.delivery.claimDue({ now: DUE, limit: 50, claimUntil: minutesAfterDue(5), firstTemplateKeys: [] });
  return id;
}

async function postgresNamed(): Promise<Named> {
  if (postgresRows) return postgresRows;
  const { leagueId } = await seedLeague('Outbox Contract');
  const { leagueId: otherLeagueId } = await seedLeague('Outbox Contract Other');
  const sportEventId = await seedEvent();
  const otherSportEventId = await seedEvent();
  const contestId = await seedContest(leagueId, [sportEventId]);
  const first = await createTestUser({ displayName: `Outbox Contract A ${RUN}` });
  const second = await createTestUser({ displayName: `Outbox Contract B ${RUN}` });
  postgresRows = { leagueId, otherLeagueId, contestId, sportEventId, otherSportEventId, userIds: [first.user.id, second.user.id] };
  return postgresRows;
}

describeRepositoryContract<OutboxWorld>(
  'EmailMessageRepository and EmailMessageDelivery',
  {
    postgres: async () => {
      const prisma = getAppPrisma();
      const messages = asWriteRouteCalls(integrationOwners(prisma).email.emailMessages);
      return {
        ...(await postgresNamed()),
        messages,
        delivery: asWriteRouteCalls(integrationOwners(prisma).email.emailDelivery),
        recordedAt: async (createdAt, input) => {
          const id = await recorded(messages, input);
          await getPrisma().emailMessage.update({ where: { id }, data: { createdAt } });
          return id;
        },
        suppressions: asWriteRouteCalls(integrationOwners(prisma).email.emailSuppressions),
        optOuts: asWriteRouteCalls(integrationOwners(prisma).email.emailOptOuts),
      };
    },
    inMemory: () => {
      let creatingAt: Date | undefined;
      const messages = inMemoryEmailMessages(() => creatingAt ?? new Date());
      return {
        leagueId: randomUUID(),
        otherLeagueId: randomUUID(),
        contestId: randomUUID(),
        sportEventId: randomUUID(),
        otherSportEventId: randomUUID(),
        userIds: [randomUUID(), randomUUID()],
        messages,
        delivery: messages,
        suppressions: inMemoryEmailSuppressions(),
        optOuts: inMemoryEmailOptOuts(),
        recordedAt: async (createdAt, input) => {
          creatingAt = createdAt;
          try {
            return await recorded(messages, input);
          } finally {
            creatingAt = undefined;
          }
        },
      };
    },
  },
  (world) => {
    describe('EmailMessageRepository.findById', () => {
      it('answers the recorded email by its id, and nothing for an id never recorded', async () => {
        const { messages } = world();
        const id = await recorded(messages, queued(world()));
        await recorded(messages, queued(world()));
        expect((await messages.findById(id))?.id).toBe(id);
        expect(await messages.findById(randomUUID())).toBeUndefined();
      });
    });

    describe('EmailMessageRepository.record', () => {
      it('records the same template, recipient and subject once, but another subject or recipient as a new email', async () => {
        const { messages } = world();
        const email = queued(world());
        const first = await messages.record(email);
        expect(await messages.record({ ...email, subject: 'Something else' })).toEqual({ message: first.message, created: false });
        expect((await messages.record({ ...email, about: { kind: EmailSubjectKind.LEAGUE_YEAR, leagueId: world().leagueId, championshipYear: 2027 } })).created).toBe(true);
        expect((await messages.record({ ...email, recipientEmail: recipient() })).created).toBe(true);
      });

      it('never refuses an email about nothing as a repeat', async () => {
        const { messages } = world();
        const email = queued(world(), { templateKey: 'EMAIL_TEST', about: NO_EMAIL_SUBJECT, leagueId: undefined });
        expect((await messages.record(email)).created).toBe(true);
        expect((await messages.record(email)).created).toBe(true);
      });
    });

    describe('EmailMessageRepository.recordMany', () => {
      it('writes each new email once, answering a repeat in the batch or already recorded as not created', async () => {
        const { messages } = world();
        const held = queued(world());
        await messages.record(held);
        const fresh = queued(world());
        const states = await messages.recordMany([held, fresh, fresh]);
        expect(states.map((state) => state.created)).toEqual([false, true, false]);
        expect(states[1]?.id).toBe(states[2]?.id);
      });
    });

    describe('EmailMessageDelivery.claimDue', () => {
      it('[leaves-others] claims due emails with first templates ahead, then earliest due, up to the limit, answered in the order recorded, and leaves one due later queued', async () => {
        const { messages, delivery } = world();
        const early = await recorded(messages, queued(world(), { dueAt: minutesAfterDue(-30) }));
        const late = await recorded(messages, queued(world(), { dueAt: minutesAfterDue(-10) }));
        const first = await recorded(messages, queued(world(), { templateKey: 'EMAIL_TEST', about: NO_EMAIL_SUBJECT, leagueId: undefined, dueAt: minutesAfterDue(-5) }));
        const notDue = await recorded(messages, queued(world(), { dueAt: minutesAfterDue(30) }));

        const claims = await delivery.claimDue({ now: DUE, limit: 2, claimUntil: minutesAfterDue(5), firstTemplateKeys: ['EMAIL_TEST'] });
        expect(claims.map((message) => [message.id, message.status, message.attempts])).toEqual([
          [early, EmailMessageStatus.SENDING, 1],
          [first, EmailMessageStatus.SENDING, 1],
        ]);
        expect((await delivery.claimDue({ now: DUE, limit: 5, claimUntil: minutesAfterDue(5), firstTemplateKeys: [] })).map((message) => message.id)).toEqual([late]);
        expect(await messages.findById(notDue)).toMatchObject({ status: EmailMessageStatus.QUEUED, attempts: 0 });
      });

      it('claims again an email whose claim lapsed, and not one still held', async () => {
        const { delivery } = world();
        const id = await claimed(world());
        expect(await delivery.claimDue({ now: minutesAfterDue(4), limit: 5, claimUntil: minutesAfterDue(10), firstTemplateKeys: [] })).toEqual([]);
        expect((await delivery.claimDue({ now: minutesAfterDue(5), limit: 5, claimUntil: minutesAfterDue(10), firstTemplateKeys: [] })).map((message) => [message.id, message.attempts])).toEqual([[id, 2]]);
      });
    });

    describe('EmailMessageRepository.findKindsWithOpenFailure and EmailMessageRepository.countKindsWithOpenFailure', () => {
      // Both reads look at every email kept, so the ones other files left go first.
      beforeEach(() => getPrisma().emailMessage.deleteMany());

      type Outcome = 'FAILED' | 'REJECTED' | 'SENT' | 'BOUNCED' | 'QUEUED';
      /** An email about nothing, queued so many minutes after the window's start, brought to an outcome by the sender's own marks. */
      async function email(templateKey: 'EMAIL_TEST' | 'PASSWORD_CHANGED', minutes: number, outcome: Outcome, options: { error?: string; copyOf?: string } = {}): Promise<string> {
        const { delivery, messages, recordedAt } = world();
        const id = await recordedAt(minutesAfterCreatedFrom(minutes), queued(world(), { templateKey, about: NO_EMAIL_SUBJECT, leagueId: undefined, ...(options.copyOf === undefined ? {} : { adminCopyOfEmailMessageId: options.copyOf }) }));
        if (outcome === 'QUEUED') return id;
        await delivery.claimDue({ now: DUE, limit: 50, claimUntil: minutesAfterDue(5), firstTemplateKeys: [] });
        if (outcome === 'FAILED') {
          await delivery.markFailed(firstClaim(id), { error: options.error ?? 'Refused', clearContent: false });
          return id;
        }
        const providerMessageId = `ses-${randomUUID()}`;
        await delivery.markSent(firstClaim(id), { providerMessageId, sentAt: DUE, clearContent: false });
        if (outcome === 'REJECTED') await messages.recordDeliveryOutcome(providerMessageId, { status: EmailMessageStatus.FAILED });
        if (outcome === 'BOUNCED') await messages.recordDeliveryOutcome(providerMessageId, { status: EmailMessageStatus.BOUNCED });
        return id;
      }

      it('[open] answers each kind with a failure no later send followed, newest first, with how many failed since its last send and the newest error, and counts each kind once', async () => {
        const { messages } = world();
        await email('EMAIL_TEST', 1, 'FAILED', { error: 'Before the last send' });
        await email('EMAIL_TEST', 2, 'SENT');
        await email('EMAIL_TEST', 3, 'FAILED', { error: 'Access denied' });
        await email('EMAIL_TEST', 4, 'FAILED', { error: 'Access denied' });
        await email('EMAIL_TEST', 5, 'FAILED', { error: 'Timed out' });
        await email('PASSWORD_CHANGED', 6, 'REJECTED');

        expect(await messages.findKindsWithOpenFailure()).toEqual([
          { templateKey: 'PASSWORD_CHANGED', failedCount: 1, newestQueuedAt: minutesAfterCreatedFrom(6), newestError: null },
          { templateKey: 'EMAIL_TEST', failedCount: 3, newestQueuedAt: minutesAfterCreatedFrom(5), newestError: 'Timed out' },
        ]);
        expect(await messages.countKindsWithOpenFailure()).toBe(2);
      });

      it('[open] keeps a failure of emails queued together and only partly sent', async () => {
        const { messages } = world();
        await email('EMAIL_TEST', 1, 'SENT');
        await email('EMAIL_TEST', 1, 'FAILED');

        expect((await messages.findKindsWithOpenFailure()).map((kind) => [kind.templateKey, kind.failedCount])).toEqual([['EMAIL_TEST', 1]]);
        expect(await messages.countKindsWithOpenFailure()).toBe(1);
      });

      it('[open] answers, for emails queued together that failed with different errors, the error most failures share, then the first by its text', async () => {
        const { messages } = world();
        for (const error of ['Refused b', 'Timed out', 'Timed out']) await email('EMAIL_TEST', 1, 'FAILED', { error });
        for (const error of ['Refused b', 'Refused a']) await email('PASSWORD_CHANGED', 1, 'FAILED', { error });

        const kinds = await messages.findKindsWithOpenFailure();

        expect(Object.fromEntries(kinds.map((kind) => [kind.templateKey, [kind.failedCount, kind.newestError]]))).toEqual({ EMAIL_TEST: [3, 'Timed out'], PASSWORD_CHANGED: [2, 'Refused a'] });
      });

      it('[leaves-others] leaves out a kind once a later email of it is sent, even one that bounced, and keeps it while a later one only waits or is a root admin\'s copy', async () => {
        const { messages } = world();
        await email('EMAIL_TEST', 1, 'FAILED');
        await email('PASSWORD_CHANGED', 1, 'FAILED');
        await email('PASSWORD_CHANGED', 2, 'BOUNCED');
        const waiting = await email('EMAIL_TEST', 3, 'QUEUED');
        await email('EMAIL_TEST', 4, 'SENT', { copyOf: waiting });

        expect((await messages.findKindsWithOpenFailure()).map((kind) => kind.templateKey)).toEqual(['EMAIL_TEST']);
        expect(await messages.countKindsWithOpenFailure()).toBe(1);
      });

      it('[leaves-others] answers nothing for emails that only bounced or wait, and a root admin\'s copy that failed', async () => {
        const { messages } = world();
        const bounced = await email('EMAIL_TEST', 1, 'BOUNCED');
        await email('EMAIL_TEST', 2, 'FAILED', { copyOf: bounced });
        await email('PASSWORD_CHANGED', 2, 'QUEUED');

        expect(await messages.findKindsWithOpenFailure()).toEqual([]);
        expect(await messages.countKindsWithOpenFailure()).toBe(0);
      });
    });

    describe('EmailMessageDelivery.markSent', () => {
      it('marks the email sent, clearing its content when asked, and leaves another email as it was', async () => {
        const w = world();
        const id = await claimed(w);
        const other = await claimed(w);
        await w.delivery.markSent(firstClaim(id), { providerMessageId: `ses-${randomUUID()}`, sentAt: DUE, clearContent: true });
        expect(await w.messages.findById(id)).toMatchObject({ status: EmailMessageStatus.SENT, sentAt: DUE, subject: undefined, htmlBody: undefined });
        expect(await w.messages.findById(other)).toMatchObject({ status: EmailMessageStatus.SENDING, subject: 'Your year' });
      });
    });

    describe('EmailMessageDelivery outcome marks under a lapsed claim', () => {
      it('writes nothing and answers false for a claim another claim has since taken, and true for the claim that holds the email', async () => {
        const w = world();
        const id = await claimed(w);
        const [second] = await w.delivery.claimDue({ now: minutesAfterDue(5), limit: 5, claimUntil: minutesAfterDue(10), firstTemplateKeys: [] });
        expect(await w.delivery.markSent(second, { sentAt: minutesAfterDue(6), clearContent: false })).toBe(true);

        expect(await w.delivery.markRetry(firstClaim(id), { nextAttemptAt: minutesAfterDue(20), error: 'late' })).toBe(false);
        expect(await w.delivery.markFailed(firstClaim(id), { error: 'late', clearContent: true })).toBe(false);

        const row = await w.messages.findById(id);
        expect(row).toMatchObject({ status: EmailMessageStatus.SENT, attempts: 2, subject: 'Your year' });
        expect(row?.lastError).toBeUndefined();
      });
    });

    describe('EmailMessageDelivery.markRetry', () => {
      it('puts the email back in the queue at its next try with the error', async () => {
        const w = world();
        const id = await claimed(w);
        await w.delivery.markRetry(firstClaim(id), { nextAttemptAt: minutesAfterDue(20), error: 'busy' });
        expect(await w.messages.findById(id)).toMatchObject({ status: EmailMessageStatus.QUEUED, nextAttemptAt: minutesAfterDue(20), lastError: 'busy', attempts: 1 });
      });
    });

    describe('EmailMessageDelivery.markThrottled', () => {
      it('puts the email back in the queue with the try not counted', async () => {
        const w = world();
        const id = await claimed(w);
        await w.delivery.markThrottled(firstClaim(id), minutesAfterDue(20));
        expect(await w.messages.findById(id)).toMatchObject({ status: EmailMessageStatus.QUEUED, nextAttemptAt: minutesAfterDue(20), attempts: 0 });
      });
    });

    describe('EmailMessageDelivery.markSkipped', () => {
      it('skips the email for good with its content cleared', async () => {
        const w = world();
        const id = await claimed(w);
        await w.delivery.markSkipped(firstClaim(id), 'EMAIL_DISABLED');
        expect(await w.messages.findById(id)).toMatchObject({ status: EmailMessageStatus.SKIPPED, skipReason: 'EMAIL_DISABLED', subject: undefined, nextAttemptAt: undefined });
      });
    });

    describe('EmailMessageDelivery.markFailed', () => {
      it('fails the email for good with its error, keeping its content unless asked to clear it', async () => {
        const w = world();
        const kept = await claimed(w);
        const cleared = await claimed(w);
        await w.delivery.markFailed(firstClaim(kept), { error: 'rejected', clearContent: false });
        await w.delivery.markFailed(firstClaim(cleared), { error: 'rejected', clearContent: true });
        expect(await w.messages.findById(kept)).toMatchObject({ status: EmailMessageStatus.FAILED, lastError: 'rejected', subject: 'Your year' });
        expect(await w.messages.findById(cleared)).toMatchObject({ status: EmailMessageStatus.FAILED, subject: undefined });
      });
    });

    describe('EmailMessageRepository.recordDeliveryOutcome', () => {
      it('[leaves-others] moves the sent email of the SES id forward, never backwards, and answers nothing for an id never sent', async () => {
        const w = world();
        const id = await claimed(w);
        const other = await claimed(w);
        const providerMessageId = `ses-${randomUUID()}`;
        await w.delivery.markSent(firstClaim(id), { providerMessageId, sentAt: DUE, clearContent: false });
        await w.delivery.markSent(firstClaim(other), { providerMessageId: `ses-${randomUUID()}`, sentAt: DUE, clearContent: false });

        expect((await w.messages.recordDeliveryOutcome(providerMessageId, { status: EmailMessageStatus.BOUNCED }))?.id).toBe(id);
        await w.messages.recordDeliveryOutcome(providerMessageId, { status: EmailMessageStatus.DELIVERED });
        expect((await w.messages.findById(id))?.status).toBe(EmailMessageStatus.BOUNCED);
        expect((await w.messages.findById(other))?.status).toBe(EmailMessageStatus.SENT);
        expect(await w.messages.recordDeliveryOutcome(`ses-${randomUUID()}`, { status: EmailMessageStatus.DELIVERED })).toBeUndefined();
      });
    });

    describe('EmailMessageRepository.clearContentCreatedBetween', () => {
      it('clears the content of emails created in the window, and of none when the window closes before them', async () => {
        const w = world();
        const id = await w.recordedAt(minutesAfterCreatedFrom(61), queued(w));
        expect(await w.messages.clearContentCreatedBetween(minutesAfterCreatedFrom(0), minutesAfterCreatedFrom(60))).toBe(0);
        expect((await w.messages.findById(id))?.subject).toBe('Your year');
        expect(await w.messages.clearContentCreatedBetween(minutesAfterCreatedFrom(60), minutesAfterCreatedFrom(62))).toBe(1);
        expect((await w.messages.findById(id))?.subject).toBeUndefined();
      });

      it('[leaves-others] keeps the content of an email created before the window opens and of one created after it closes', async () => {
        const w = world();
        const before = await w.recordedAt(minutesAfterCreatedFrom(1), queued(w));
        const inside = await w.recordedAt(minutesAfterCreatedFrom(2), queued(w));
        const after = await w.recordedAt(minutesAfterCreatedFrom(3), queued(w));
        expect(await w.messages.clearContentCreatedBetween(minutesAfterCreatedFrom(2), minutesAfterCreatedFrom(3))).toBe(1);
        expect(await Promise.all([before, inside, after].map(async (id) => (await w.messages.findById(id))?.subject))).toEqual(['Your year', undefined, 'Your year']);
      });
    });

    describe('EmailMessageRepository.deleteBatchCreatedBefore', () => {
      it('[leaves-others] deletes the emails created before the cutoff, up to the limit a batch, and keeps one created after it', async () => {
        const w = world();
        const oldest = await recorded(w.messages, queued(w));
        await new Promise((resolve) => { setTimeout(resolve, 50); });
        const cutoff = new Date();
        const newer = await recorded(w.messages, queued(w));
        // Other files' emails in the shared table may be older still, so the batches run until none is left before the cutoff.
        expect(await w.messages.deleteBatchCreatedBefore(cutoff, 1)).toBe(1);
        while (await w.messages.deleteBatchCreatedBefore(cutoff, 100) > 0);
        expect(await w.messages.findById(oldest)).toBeUndefined();
        expect(await w.messages.findById(newer)).toBeDefined();
      });
    });

    describe('EmailMessageRepository.findEventsToldOfMoveSince', () => {
      it('answers the asked events told of a move since the time, not one never told or told before it', async () => {
        const w = world();
        const before = new Date(Date.now() - MINUTE);
        await recorded(w.messages, move(w, w.sportEventId, minutesAfterDue(60)));
        const asked = { sportEventIds: [w.sportEventId, w.otherSportEventId] };
        expect([...await w.messages.findEventsToldOfMoveSince({ ...asked, since: before })]).toEqual([w.sportEventId]);
        expect([...await w.messages.findEventsToldOfMoveSince({ ...asked, since: new Date(Date.now() + MINUTE) })]).toEqual([]);
        expect([...await w.messages.findEventsToldOfMoveSince({ sportEventIds: [w.otherSportEventId], since: before })]).toEqual([]);
      });
    });

    describe('EmailMessageRepository.findLastToldStarts', () => {
      it('answers the start each asked event was last told it moved to, leaving out an event never told', async () => {
        const w = world();
        await recorded(w.messages, move(w, w.sportEventId, minutesAfterDue(60)));
        await recorded(w.messages, move(w, w.sportEventId, minutesAfterDue(120)));
        expect(await w.messages.findLastToldStarts([w.sportEventId, w.otherSportEventId])).toEqual(new Map([[w.sportEventId, minutesAfterDue(120)]]));
      });
    });

    describe('EmailMessageRepository.findLastToldStartOfContest', () => {
      it('answers the start the contest was last told its event moved to by any job but the one asked, and nothing for a contest never told (#3039)', async () => {
        const w = world();
        const [first, second] = [randomUUID(), randomUUID()];
        await recorded(w.messages, move(w, w.sportEventId, minutesAfterDue(60), first));
        await recorded(w.messages, move(w, w.sportEventId, minutesAfterDue(120), second));
        const asked = { contestId: w.contestId, sportEventId: w.sportEventId };
        expect(await w.messages.findLastToldStartOfContest({ ...asked, exceptBackgroundJobId: randomUUID() })).toEqual(minutesAfterDue(120));
        expect(await w.messages.findLastToldStartOfContest({ ...asked, exceptBackgroundJobId: second })).toEqual(minutesAfterDue(60));
        expect(await w.messages.findLastToldStartOfContest({ ...asked, exceptBackgroundJobId: first })).toEqual(minutesAfterDue(120));
        expect(await w.messages.findLastToldStartOfContest({ contestId: randomUUID(), sportEventId: w.sportEventId, exceptBackgroundJobId: first })).toBeUndefined();
        expect(await w.messages.findLastToldStartOfContest({ ...asked, sportEventId: w.otherSportEventId, exceptBackgroundJobId: first })).toBeUndefined();
      });
    });

    describe('EmailMessageRepository.findLastToldLockOfContest', () => {
      it('answers the lock the contest was last told its entries close at, and when, by any job but the one asked; nothing for a contest never told or a start move (#3440)', async () => {
        const w = world();
        const [first, second] = [randomUUID(), randomUUID()];
        await recorded(w.messages, lockMove(w, w.sportEventId, minutesAfterDue(60), first));
        await recorded(w.messages, lockMove(w, w.sportEventId, minutesAfterDue(120), second));
        await recorded(w.messages, move(w, w.otherSportEventId, minutesAfterDue(180)));
        const asked = { contestId: w.contestId, sportEventId: w.sportEventId };
        const latest = await w.messages.findLastToldLockOfContest({ ...asked, exceptBackgroundJobId: randomUUID() });
        expect(latest?.locksAt).toEqual(minutesAfterDue(120));
        expect(latest?.toldAt).toBeInstanceOf(Date);
        expect((await w.messages.findLastToldLockOfContest({ ...asked, exceptBackgroundJobId: second }))?.locksAt).toEqual(minutesAfterDue(60));
        expect(await w.messages.findLastToldLockOfContest({ contestId: randomUUID(), sportEventId: w.sportEventId, exceptBackgroundJobId: first })).toBeUndefined();
        expect(await w.messages.findLastToldLockOfContest({ ...asked, sportEventId: w.otherSportEventId, exceptBackgroundJobId: first })).toBeUndefined();
      });
    });

    describe('EmailMessageRepository.findTold', () => {
      it('answers, in the order asked, whether an email of the template is recorded about each subject, of another template not counting', async () => {
        const w = world();
        const day = (date: string): EmailSubject => ({ kind: EmailSubjectKind.LEAGUE_DAY, leagueId: w.leagueId, day: new Date(`${date}T00:00:00.000Z`) });
        await recorded(w.messages, queued(w, { templateKey: 'EVENT_WEEKLY_DIGEST', about: day('2031-03-03') }));
        await recorded(w.messages, queued(w, { templateKey: 'LEAGUE_MEMBER_JOINED', about: day('2031-03-10') }));
        expect(await w.messages.findTold({ templateKey: 'EVENT_WEEKLY_DIGEST', abouts: [day('2031-03-10'), day('2031-03-03')] })).toEqual([false, true]);
      });
    });

    describe('EmailMessageRepository.findLeaguesTold', () => {
      it('answers the leagues an email of the template was recorded from about each subject, empty for one never told', async () => {
        const w = world();
        await recorded(w.messages, queued(w));
        await recorded(w.messages, queued(w, { about: { kind: EmailSubjectKind.LEAGUE_YEAR, leagueId: w.otherLeagueId, championshipYear: 2026 }, leagueId: w.otherLeagueId }));
        const told = await w.messages.findLeaguesTold({
          templateKey: 'YEAR_IN_REVIEW',
          abouts: [{ kind: EmailSubjectKind.LEAGUE_YEAR, championshipYear: 2026 }, { kind: EmailSubjectKind.LEAGUE_YEAR, championshipYear: 2025 }],
        });
        expect(told.map((leagues) => [...leagues].sort())).toEqual([[w.leagueId, w.otherLeagueId].sort(), []]);
      });
    });

    describe('EmailMessageRepository.findLatestSentWithContent', () => {
      it('answers the newest sent email of the template that still keeps its content', async () => {
        const w = world();
        const kept = await claimed(w);
        const cleared = await claimed(w);
        const other = await claimed(w, queued(w, { templateKey: 'EMAIL_TEST', about: NO_EMAIL_SUBJECT, leagueId: undefined }));
        await w.delivery.markSent(firstClaim(kept), { sentAt: minutesAfterDue(1), clearContent: false });
        await w.delivery.markSent(firstClaim(cleared), { sentAt: minutesAfterDue(2), clearContent: true });
        await w.delivery.markSent(firstClaim(other), { sentAt: minutesAfterDue(3), clearContent: false });
        expect((await w.messages.findLatestSentWithContent('YEAR_IN_REVIEW', DUE))?.id).toBe(kept);
        expect(await w.messages.findLatestSentWithContent('YEAR_IN_REVIEW', minutesAfterDue(2))).toBeUndefined();
      });
    });

    describe('EmailMessageRepository.countRecordedByLeagueSince', () => {
      it('counts the league\'s emails of the templates recorded at or after the time, skipped ones included, and not an earlier one, another template\'s or another league\'s', async () => {
        const w = world();
        const inOther = { leagueId: w.otherLeagueId, about: { kind: EmailSubjectKind.LEAGUE_YEAR, leagueId: w.otherLeagueId, championshipYear: 2026 } } as const;
        // Times past any other file's email, and apart from the window cases' own.
        const since = new Date('2090-01-01T00:00:00.000Z');
        const at = (minutes: number) => new Date(since.getTime() + minutes * MINUTE);
        const { templateKey, recipientEmail, about, leagueId, fromName, fromAddress } = queued(w);
        await w.recordedAt(at(0), queued(w));
        await w.recordedAt(at(1), { templateKey, recipientEmail, about, leagueId, fromName, fromAddress, status: EmailMessageStatus.SKIPPED, skipReason: 'EMAIL_DISABLED' });
        await w.recordedAt(at(2), move(w, w.sportEventId, DUE));
        await w.recordedAt(at(-1), queued(w));
        await w.recordedAt(at(3), queued(w, inOther));

        await expect(w.messages.countRecordedByLeagueSince({ leagueId: w.leagueId, templateKeys: ['YEAR_IN_REVIEW'], since })).resolves.toBe(2);
        await expect(w.messages.countRecordedByLeagueSince({ leagueId: w.leagueId, templateKeys: ['YEAR_IN_REVIEW', 'CONTEST_EVENT_CHANGED'], since })).resolves.toBe(3);
      });
    });

    describe('EmailSuppressionRepository.suppress', () => {
      it('adds the address lower-cased once, the first reason standing', async () => {
        const { suppressions } = world();
        const address = recipient();
        await suppressions.suppress({ email: address.toUpperCase(), suppressionReason: 'BOUNCE' });
        await suppressions.suppress({ email: address, suppressionReason: 'COMPLAINT' });
        expect(await suppressions.findByEmail(address)).toMatchObject({ email: address, suppressionReason: 'BOUNCE' });
      });
    });

    describe('EmailSuppressionRepository.findByEmail', () => {
      it('finds the suppression whatever the asked address\'s case, and nothing for an address not suppressed', async () => {
        const { suppressions } = world();
        const address = recipient();
        await suppressions.suppress({ email: address, suppressionReason: 'BOUNCE' });
        expect((await suppressions.findByEmail(address.toUpperCase()))?.email).toBe(address);
        expect(await suppressions.findByEmail(recipient())).toBeUndefined();
      });
    });

    describe('EmailSuppressionRepository.findSuppressedEmails', () => {
      it('answers which asked addresses are suppressed, lower-cased', async () => {
        const { suppressions } = world();
        const suppressed = recipient();
        const clear = recipient();
        await suppressions.suppress({ email: suppressed, suppressionReason: 'COMPLAINT' });
        expect(await suppressions.findSuppressedEmails([suppressed.toUpperCase(), clear])).toEqual(new Set([suppressed]));
      });
    });

    describe('EmailOptOutRepository.findByUser', () => {
      it('answers the categories the user turned off, not another user\'s or one turned back on', async () => {
        const { optOuts, userIds: [user, other] } = world();
        await optOuts.setOptedOut(user, OptionalEmailCategory.CONTEST_UPDATES, true);
        await optOuts.setOptedOut(user, OptionalEmailCategory.RESULTS, true);
        await optOuts.setOptedOut(user, OptionalEmailCategory.RESULTS, false);
        await optOuts.setOptedOut(other, OptionalEmailCategory.RESULTS, true);
        expect(await optOuts.findByUser(user)).toEqual([OptionalEmailCategory.CONTEST_UPDATES]);
        await optOuts.setOptedOut(user, OptionalEmailCategory.CONTEST_UPDATES, false);
        await optOuts.setOptedOut(other, OptionalEmailCategory.RESULTS, false);
      });
    });

    describe('EmailOptOutRepository.setOptedOut', () => {
      it('[leaves-others] turns one category of one user back on, leaving the user\'s other category and another user\'s same category off', async () => {
        const { optOuts, userIds: [user, other] } = world();
        await optOuts.setOptedOut(user, OptionalEmailCategory.CONTEST_UPDATES, true);
        await optOuts.setOptedOut(user, OptionalEmailCategory.RESULTS, true);
        await optOuts.setOptedOut(other, OptionalEmailCategory.RESULTS, true);
        await optOuts.setOptedOut(user, OptionalEmailCategory.RESULTS, false);
        expect([await optOuts.findByUser(user), await optOuts.findByUser(other)]).toEqual([[OptionalEmailCategory.CONTEST_UPDATES], [OptionalEmailCategory.RESULTS]]);
        await optOuts.setOptedOut(user, OptionalEmailCategory.CONTEST_UPDATES, false);
        await optOuts.setOptedOut(other, OptionalEmailCategory.RESULTS, false);
      });
    });

    describe('EmailOptOutRepository.findOptedOutUsers', () => {
      it('answers which asked users turned the category off', async () => {
        const { optOuts, userIds: [user, other] } = world();
        await optOuts.setOptedOut(user, OptionalEmailCategory.CONTEST_UPDATES, true);
        await optOuts.setOptedOut(other, OptionalEmailCategory.RESULTS, true);
        expect(await optOuts.findOptedOutUsers([user, other], OptionalEmailCategory.CONTEST_UPDATES)).toEqual(new Set([user]));
        await optOuts.setOptedOut(user, OptionalEmailCategory.CONTEST_UPDATES, false);
        await optOuts.setOptedOut(other, OptionalEmailCategory.RESULTS, false);
      });
    });

  },
);
