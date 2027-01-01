/**
 * The latest run of each kind a League or Event page shows (#1865), over a Prisma double: which runs
 * are asked for, the one kept of two written in the same instant, and what a failed run says. The
 * queries against real rows are `prisma-sport-league-page-reader.integration.ts`.
 */
import { PrismaProviderSyncRunRepository } from '../../../packages/core-api/src/adapters/prisma-provider-sync-run-repository';
import { ProviderSyncKind, ProviderSyncRunOutcomeCode, ProviderSyncRunStatus } from '@poolmaster/shared/domain';
import { asOwnerClient } from '../../support/prisma-double';

const NOW = new Date('2027-01-15T12:00:00.000Z');

function runRow(kind: ProviderSyncKind, overrides: Record<string, unknown> = {}) {
  return { id: `run-${kind}`, kind, status: ProviderSyncRunStatus.COMPLETED, createdAt: NOW, startedAt: NOW, outcomeCode: null, errorMessage: null, changedCount: null, ...overrides };
}

function repositoryOver(groups: unknown[], rows: unknown[]) {
  const providerSyncRun = { groupBy: jest.fn().mockResolvedValue(groups), findMany: jest.fn().mockResolvedValue(rows) };
  return { providerSyncRun, runs: new PrismaProviderSyncRunRepository(asOwnerClient<'ingestion'>({ providerSyncRun }), { enqueueAll: jest.fn() }) };
}

describe('PrismaProviderSyncRunRepository.findLatestOfLeague', () => {
  it('reads the league\'s own runs, keeps one run per kind, and shows a changed count for a completed run only', async () => {
    const { runs, providerSyncRun } = repositoryOver(
      [{ kind: ProviderSyncKind.EVENTS, _max: { createdAt: NOW } }, { kind: ProviderSyncKind.FIELD, _max: { createdAt: NOW } }],
      [
        runRow(ProviderSyncKind.EVENTS, { changedCount: 5 }),
        runRow(ProviderSyncKind.EVENTS, { id: 'run-EVENTS-twin' }),
        runRow(ProviderSyncKind.FIELD, { status: ProviderSyncRunStatus.FAILED, changedCount: 2, outcomeCode: ProviderSyncRunOutcomeCode.INTERRUPTED }),
      ],
    );

    const latest = await runs.findLatestOfLeague('tour');

    expect(providerSyncRun.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { sportLeagueId: 'tour' } }));
    expect(latest).toEqual([
      expect.objectContaining({ id: 'run-EVENTS', outcomeCode: null, errorMessage: null, changedCount: 5 }),
      expect.objectContaining({ id: 'run-FIELD', outcomeCode: ProviderSyncRunOutcomeCode.INTERRUPTED, errorMessage: null, changedCount: null }),
    ]);
  });

  it('shows the changed count of a run that completed with item errors: what it wrote is kept', async () => {
    const { runs } = repositoryOver(
      [{ kind: ProviderSyncKind.EVENTS, _max: { createdAt: NOW } }],
      [runRow(ProviderSyncKind.EVENTS, { status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, changedCount: 3 })],
    );

    await expect(runs.findLatestOfLeague('tour')).resolves.toEqual([expect.objectContaining({ id: 'run-EVENTS', status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, changedCount: 3 })]);
  });

  it('reads no run rows when no run names the league', async () => {
    const { runs, providerSyncRun } = repositoryOver([{ kind: ProviderSyncKind.FIELD, _max: { createdAt: null } }], []);

    await expect(runs.findLatestOfLeague('tour')).resolves.toEqual([]);
    expect(providerSyncRun.findMany).not.toHaveBeenCalled();
  });
});

describe('PrismaProviderSyncRunRepository.findLatestOfEvents', () => {
  it('gives each event its latest run of each kind, and leaves out an event with none and a run of no event', async () => {
    const { runs } = repositoryOver(
      [
        { sportEventId: 'e1', kind: ProviderSyncKind.FIELD, _max: { createdAt: NOW } },
        { sportEventId: null, kind: ProviderSyncKind.FIELD, _max: { createdAt: NOW } },
        { sportEventId: 'e2', kind: ProviderSyncKind.FIELD, _max: { createdAt: null } },
      ],
      [{ ...runRow(ProviderSyncKind.FIELD), sportEventId: 'e1' }, { ...runRow(ProviderSyncKind.SCORES), sportEventId: 'e1' }, { ...runRow(ProviderSyncKind.SCORES), sportEventId: null }],
    );

    const latest = await runs.findLatestOfEvents(['e1', 'e2']);

    expect([...latest].map(([id, each]) => [id, each.map((run) => run.kind)])).toEqual([['e1', [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES]]]);
  });

  it('asks nothing for no events', async () => {
    const { runs, providerSyncRun } = repositoryOver([], []);

    await expect(runs.findLatestOfEvents([])).resolves.toEqual(new Map());
    expect(providerSyncRun.groupBy).not.toHaveBeenCalled();
  });
});
