/**
 * System emails that failed on our side on Findings (#4595), against real Postgres, over HTTP: the
 * emails of one kind are one ERROR row with how many and the newest error, counted once, until a
 * later email of that kind is sent. A bounce never shows. Each email is recorded and brought to its
 * outcome by the marks the sender writes.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { EmailMessageStatus, EmailTemplateKey, FindingsRowSource, NO_EMAIL_SUBJECT } from '@poolmaster/shared/domain';
import { zFindingsListResponse, zProviderSyncFindingCountsResponse } from '@poolmaster/contract/sdk/schemas';
import { asWriteRoute, cleanupTestData, createTestUser, getApp, getPrisma, integrationOwners, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

const MINUTE = 60_000;
/** Due long ago, so a claim by then takes only this file's emails. */
const DUE = new Date('2000-01-01T00:00:00.000Z');

beforeAll(() => setupIntegrationTests());
beforeEach(async () => {
  await cleanupTestData();
  await getPrisma().emailMessage.deleteMany();
  await getPrisma().backgroundJob.deleteMany();
});
afterAll(async () => {
  await getPrisma().emailMessage.deleteMany();
  await cleanupTestData();
  await teardownIntegrationTests();
});

const messages = () => integrationOwners().email.emailMessages;
const delivery = () => integrationOwners().email.emailDelivery;

/** Queues one test email and claims it, as the sender does before it sends. */
async function claimedEmail() {
  const { message } = await messages().record({
    templateKey: EmailTemplateKey.EMAIL_TEST, about: NO_EMAIL_SUBJECT, recipientEmail: `findings-${randomUUID()}@integration.test`, fromName: 'PoolMaster', fromAddress: 'app@integration.test',
    status: EmailMessageStatus.QUEUED, subject: 'A test', textBody: 'Text', htmlBody: '<p>Text</p>', dueAt: DUE,
  });
  await delivery().claimDue({ now: DUE, limit: 50, claimUntil: new Date(DUE.getTime() + 5 * MINUTE), firstTemplateKeys: [] });
  return { id: message.id, attempts: 1 };
}

async function failEmail(error: string): Promise<void> {
  const claim = await claimedEmail();
  expect(await asWriteRoute(() => delivery().markFailed(claim, { error, clearContent: false }))).toBe(true);
}

/** Sends one email, and answers the mail service's id for it. */
async function sendEmail(): Promise<string> {
  const claim = await claimedEmail();
  const providerMessageId = `ses-${randomUUID()}`;
  expect(await asWriteRoute(() => delivery().markSent(claim, { providerMessageId, sentAt: new Date(), clearContent: false }))).toBe(true);
  return providerMessageId;
}

/** The failed email rows of the list, and the count's total and share about no league. */
async function findings() {
  const { headers } = await createTestUser({ isRootAdmin: true });
  const list = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings', headers });
  const counts = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/sync-findings/counts', headers });
  expect([list.statusCode, counts.statusCode]).toEqual([200, 200]);
  const { needsAction, withoutSportLeague } = zProviderSyncFindingCountsResponse.parse(counts.json());
  const { rows } = zFindingsListResponse.parse(list.json());
  expect(rows.filter((row) => row.needsAction)).toHaveLength(needsAction);
  return { rows: rows.filter((row) => row.source === FindingsRowSource.FAILED_EMAIL), withoutSportLeague };
}

describe('failed emails on GET /api/v1/ingestion/findings', () => {
  it('shows three failed emails of one kind as one ERROR row needing action, with how many and the newest error, and counts them once under no league', async () => {
    await failEmail('Timed out');
    await failEmail('Timed out');
    await failEmail('Access denied');

    const { rows, withoutSportLeague } = await findings();

    expect(rows).toMatchObject([{
      severity: 'ERROR', needsAction: true, finding: null, failedJob: null, overrideRow: null,
      failedEmail: { templateKey: EmailTemplateKey.EMAIL_TEST, failedCount: 3, newestError: 'Access denied' },
    }]);
    expect(withoutSportLeague).toBe(1);
  });

  it('drops the row and its count once a later email of that kind is sent, and shows a new one when it fails again', async () => {
    await failEmail('Access denied');
    await sendEmail();
    expect(await findings()).toEqual({ rows: [], withoutSportLeague: 0 });

    await failEmail('Timed out');
    expect((await findings()).rows.map((row) => row.failedEmail)).toEqual([{ templateKey: EmailTemplateKey.EMAIL_TEST, failedCount: 1, newestError: 'Timed out' }]);
  });

  it('never shows an email that bounced or was marked as spam', async () => {
    const [bounced, complained] = [await sendEmail(), await sendEmail()];
    await asWriteRoute(() => messages().recordDeliveryOutcome(bounced, { status: EmailMessageStatus.BOUNCED }));
    await asWriteRoute(() => messages().recordDeliveryOutcome(complained, { status: EmailMessageStatus.COMPLAINED }));

    expect(await findings()).toEqual({ rows: [], withoutSportLeague: 0 });
  });
});
