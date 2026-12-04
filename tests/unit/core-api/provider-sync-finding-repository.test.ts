import type { PrismaClient } from '@prisma/client';
import { ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, SlotKind, Sport } from '@poolmaster/shared/domain';
import { PrismaProviderSyncFindingRepository } from '../../../packages/core-api/src/adapters/prisma-provider-sync-finding-repository';

// The finding repository's own-row subjects (#2347) as rows become findings and filters become
// a where clause. The SQL itself, the keys and the subject index are pinned in sync-findings.integration.

const AT = new Date('2027-04-15T12:00:00.000Z');

function row(overrides: Record<string, unknown>) {
  return {
    id: 'finding-1',
    kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED,
    severity: ProviderSyncFindingSeverity.WARNING,
    status: ProviderSyncFindingStatus.OPEN,
    sportLeague: { id: 'league-1', name: 'NFL', sport: { sport: Sport.FOOTBALL, urlSegment: 'football' } },
    sportEvent: null,
    provider: null,
    providerValue: null,
    providerValueName: null,
    syncKind: null,
    participant: null,
    seasonSlot: null,
    cup: null,
    waiveNote: null,
    firstSeenAt: AT,
    lastSeenAt: AT,
    seenCount: 1,
    statusChangedAt: AT,
    statusChangedBy: null,
    ...overrides,
  };
}

function fakePrisma(rows: unknown[]) {
  const findMany = jest.fn(() => Promise.resolve(rows));
  const updateMany = jest.fn(() => Promise.resolve({ count: 2 }));
  const prisma = { providerSyncFinding: { findMany, updateMany } } as unknown as PrismaClient;
  return { prisma, updateMany };
}

describe('PrismaProviderSyncFindingRepository — own-row subjects', () => {
  it('names a slot finding\'s slot by its definition\'s name, or by the slot\'s own label where the definition has none, with its kind and week', async () => {
    const named = row({ id: 'named', seasonSlot: { id: 'slot-1', label: 'Week 5 label', definition: { name: 'Kickoff Week', slotKind: SlotKind.WEEK, weekNumber: 5 } } });
    const unnamed = row({ id: 'unnamed', seasonSlot: { id: 'slot-2', label: 'Week 6', definition: { name: null, slotKind: SlotKind.WEEK, weekNumber: 6 } } });
    const none = row({ id: 'none', participant: { id: 'team-1', name: 'Kansas City Chiefs' } });
    const { prisma } = fakePrisma([named, unnamed, none]);

    const findings = await new PrismaProviderSyncFindingRepository(prisma).findAll();

    expect(findings.map((finding) => [finding.id, finding.seasonSlot, finding.participant])).toEqual([
      ['named', { id: 'slot-1', name: 'Kickoff Week', slotKind: SlotKind.WEEK, weekNumber: 5 }, null],
      ['unnamed', { id: 'slot-2', name: 'Week 6', slotKind: SlotKind.WEEK, weekNumber: 6 }, null],
      ['none', null, { id: 'team-1', name: 'Kansas City Chiefs' }],
    ]);
  });

  it('resolves every open finding of a kind but those naming a team a check still finds, and filters on no team when given none to keep', async () => {
    const { prisma, updateMany } = fakePrisma([]);
    const repository = new PrismaProviderSyncFindingRepository(prisma);

    await repository.resolveOpen({ kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, sportLeagueId: 'league-1', exceptParticipantIds: ['team-1'] }, AT);
    await repository.resolveOpen({ kind: ProviderSyncFindingKind.SEASON_MISSING, sportLeagueId: 'league-1' }, AT);

    const wheres = updateMany.mock.calls.map((call) => (call as unknown as [{ where: Record<string, unknown> }])[0].where);
    expect(wheres[0]).toMatchObject({ kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, participantId: { notIn: ['team-1'] } });
    expect(wheres[1]).not.toHaveProperty('participantId');
  });
});
