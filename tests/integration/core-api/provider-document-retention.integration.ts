/**
 * #3372 — the nightly cleanup's provider document step against Postgres: a document a newer load
 * of its provider league, kind and scope replaced is deleted once it was loaded more than 30 days
 * ago; the newest of each scope is kept however old, and so is every load inside the window.
 */
import { randomUUID } from 'node:crypto';
import { ProviderCode, ProviderSyncKind, Sport } from '@poolmaster/shared/domain';
import { PrismaProviderDocumentRepository } from '../../../packages/core-api/src/adapters/prisma-provider-document-repository';
import { ProviderDocumentRetention } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-document-retention';
import { asWriteRoute, cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

const NOW = new Date('2026-10-29T08:00:00.000Z');
const DAY_MS = 24 * 60 * 60_000;
const providerLeagueIds: string[] = [];

beforeAll(() => setupIntegrationTests());
afterEach(async () => {
  const made = providerLeagueIds.splice(0);
  await getPrisma().providerDocument.deleteMany({ where: { providerLeagueId: { in: made } } });
  await getPrisma().providerLeague.deleteMany({ where: { id: { in: made } } });
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_MS);
}

/** A league of the PoolMaster provider, written directly as test set-up. */
async function providerLeague(): Promise<string> {
  const prisma = getPrisma();
  const code = `keep-${randomUUID().slice(0, 12)}`;
  const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER } });
  const league = await prisma.providerLeague.create({
    data: {
      provider: { connect: { id: provider.id } }, code, name: `Retention ${code}`, sport: { connect: { sport: Sport.GOLF } },
      webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120,
    },
  });
  providerLeagueIds.push(league.id);
  return league.id;
}

type Scope = { syncKind: typeof ProviderSyncKind.EVENTS; providerSeasonId: string } | { syncKind: typeof ProviderSyncKind.SCORES; eventReadId: string };

/** Each loaded document's label, by its id. */
const labelOf = new Map<string, string>();

async function load(label: string, providerLeagueId: string, scope: Scope, loadedAt: Date): Promise<void> {
  const row = await getPrisma().providerDocument.create({
    data: { providerLeagueId, ...scope, shapeVersion: 1, document: { label }, loadedAt },
    select: { id: true },
  });
  labelOf.set(row.id, label);
}

async function keptLabels(): Promise<string[]> {
  const rows = await getPrisma().providerDocument.findMany({ where: { providerLeagueId: { in: providerLeagueIds } }, select: { id: true } });
  return rows.map((row) => labelOf.get(row.id) ?? row.id).sort();
}

const repository = () => new PrismaProviderDocumentRepository(getAppPrisma());
const purge = () => asWriteRoute(() => new ProviderDocumentRetention(repository()).purge(NOW));
const SEASON: Scope = { syncKind: ProviderSyncKind.EVENTS, providerSeasonId: '2026' };
const ROUND: Scope = { syncKind: ProviderSyncKind.SCORES, eventReadId: 'round-1' };

describe('loaded provider document retention (#3372)', () => {
  it('[leaves-others] PrismaProviderDocumentRepository.deleteReplacedPageLoadedBefore deletes a scope\'s replaced loads past 30 days, keeps its newest however old and every load inside the window, and leaves other scopes and provider leagues\' newest alone', async () => {
    const league = await providerLeague();
    const other = await providerLeague();
    await load('round, 40 days ago', league, ROUND, daysAgo(40));
    await load('round, 31 days ago', league, ROUND, daysAgo(31));
    await load('round, 29 days ago', league, ROUND, daysAgo(29));
    await load('round, today (newest)', league, ROUND, daysAgo(0));
    await load('season, 90 days ago', league, SEASON, daysAgo(90));
    await load('season, 60 days ago (newest)', league, SEASON, daysAgo(60));
    await load('other league round, 50 days ago (newest)', other, ROUND, daysAgo(50));

    expect(await purge()).toBe(3);

    expect(await keptLabels()).toEqual([
      'other league round, 50 days ago (newest)',
      'round, 29 days ago',
      'round, today (newest)',
      'season, 60 days ago (newest)',
    ]);
  });

  it('keeps every document of a scope loaded at the same instant as its newest, and deletes an older one of that scope', async () => {
    const league = await providerLeague();
    await load('round, older', league, ROUND, daysAgo(50));
    await load('round, newest A', league, ROUND, daysAgo(40));
    await load('round, newest B, same instant', league, ROUND, daysAgo(40));

    expect(await purge()).toBe(1);
    expect(await keptLabels()).toEqual(['round, newest A', 'round, newest B, same instant']);
  });

  it('deletes nothing on a second run the same night', async () => {
    const league = await providerLeague();
    await load('old', league, ROUND, daysAgo(45));
    await load('newer, still past the window', league, ROUND, daysAgo(40));

    expect(await purge()).toBe(1);
    expect(await purge()).toBe(0);
    expect(await keptLabels()).toEqual(['newer, still past the window']);
  });

  it('PrismaProviderDocumentRepository.deleteReplacedPageLoadedBefore [first-page] [next-page] pages oldest first, a page\'s scope newest kept and the next page started after it, so old scopes left with their newest alone never hold back a replaced document behind them', async () => {
    const league = await providerLeague();
    for (let index = 0; index < 3; index += 1) {
      await load(`event ${index}, newest`, league, { syncKind: ProviderSyncKind.SCORES, eventReadId: `event-${index}` }, daysAgo(60 - index));
    }
    await load('round, replaced', league, ROUND, daysAgo(40));
    await load('round, newest', league, ROUND, daysAgo(35));
    const page = (after: Parameters<ReturnType<typeof repository>['deleteReplacedPageLoadedBefore']>[2]) => asWriteRoute(() => repository().deleteReplacedPageLoadedBefore(daysAgo(30), 2, after));

    const first = await page(null);
    const second = await page(first.next);
    const third = await page(second.next);

    expect([first.deleted, second.deleted, third.deleted, third.next]).toEqual([0, 1, 0, null]);
    expect(first.next).not.toBeNull();
    expect(await keptLabels()).toEqual(['event 0, newest', 'event 1, newest', 'event 2, newest', 'round, newest']);
    expect(await purge()).toBe(0);
  });
});
