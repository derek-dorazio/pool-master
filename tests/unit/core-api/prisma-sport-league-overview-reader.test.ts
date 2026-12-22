/**
 * The sport league overview reader (#1847) over a Prisma double: what it does with a row the
 * database's check constraints forbid, which a Postgres test cannot write. The statements and the
 * facts they gather are proved against Postgres in sport-league-overview.integration.ts.
 */
import { expect } from '@jest/globals';
import { AutoReleaseCheckOutcome, ProviderSyncFindingKind, ProviderSyncKind } from '@poolmaster/shared/domain';
import { PrismaSportLeagueOverviewReader } from '../../../packages/core-api/src/adapters/prisma-sport-league-overview-reader';
import { asPrismaClient } from '../../support/prisma-double';

const NOW = new Date('2027-04-15T12:00:00.000Z');

function prismaDouble(rows: { findings?: unknown[]; heldEvents?: unknown[]; countGroups?: unknown[] } = {}) {
  return {
    sportLeague: { findMany: jest.fn().mockResolvedValue([]) },
    providerSyncFinding: {
      findMany: jest.fn().mockResolvedValue(rows.findings ?? []),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    sportEvent: {
      findMany: jest.fn().mockResolvedValue(rows.heldEvents ?? []),
      groupBy: jest.fn().mockResolvedValue(rows.countGroups ?? []),
    },
    sportLeagueSeasonCompetitionSlot: { findMany: jest.fn().mockResolvedValue([]), groupBy: jest.fn().mockResolvedValue([]) },
    sportLeaguePositionProviderMapping: { groupBy: jest.fn().mockResolvedValue([]) },
    contestConfigTemplate: { groupBy: jest.fn().mockResolvedValue([]) },
  };
}

const read = (double: ReturnType<typeof prismaDouble>) => new PrismaSportLeagueOverviewReader(asPrismaClient(double)).readFacts(NOW);

describe('PrismaSportLeagueOverviewReader over rows the constraints forbid', () => {
  it('refuses a Sync failed finding with no sync kind rather than showing it under no sync', async () => {
    const double = prismaDouble({
      findings: [{ sportLeagueId: 'tour', syncKind: null, lastSeenAt: NOW, syncRun: null }],
    });

    await expect(read(double)).rejects.toThrow('A SYNC_FAILED finding of sport league tour has no sync kind');
  });

  it('leaves out a held draft with no check time, and keeps a failed sync\'s kind and run', async () => {
    const double = prismaDouble({
      findings: [{ sportLeagueId: 'tour', syncKind: ProviderSyncKind.SCORES, lastSeenAt: NOW, syncRun: { id: 'run-1', errorMessage: 'The provider timed out.' } }],
      heldEvents: [{ id: 'held', name: 'Held', sportLeagueId: 'tour', autoReleaseCheckedAt: null, autoReleaseFailedChecks: [] }],
    });

    const facts = await read(double);

    expect(facts.heldEvents).toEqual([]);
    expect(facts.failedSyncs).toEqual([
      { sportLeagueId: 'tour', syncKind: ProviderSyncKind.SCORES, lastFailedAt: NOW, run: { id: 'run-1', errorMessage: 'The provider timed out.' } },
    ]);
    expect(double.sportEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ autoReleaseOutcome: AutoReleaseCheckOutcome.HELD, autoReleaseCheckedAt: { not: null } }) }));
    expect(double.providerSyncFinding.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ kind: ProviderSyncFindingKind.SYNC_FAILED }) }));
  });
});
