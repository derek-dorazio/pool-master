import { ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, SlotKind, Sport } from '@poolmaster/shared/domain';
import { buildOwners } from '../../../packages/core-api/src/composition/owners';
import { LeagueMembershipCache } from '../../../packages/core-api/src/core/league-membership-cache';
import { asAppClient } from '../../support/prisma-double';
import { inUnitOfWorkOver, withUnitOfWork } from '../../support/unit-of-work';
import type { Prisma } from '@prisma/client';
import { TEST_TUNING } from '../../support/system-config';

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
    adminOverride: null,
    seasonSlot: null,
    cup: null,
    sportEventRoundMatch: null,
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
  const updateMany = jest.fn((_args: Prisma.ProviderSyncFindingUpdateManyArgs) => Promise.resolve({ count: 2 }));
  const prisma = asAppClient(withUnitOfWork({ providerSyncFinding: { findMany, updateMany } }));
  return { prisma, updateMany };
}

const ownersOver = (prisma: ReturnType<typeof asAppClient>) => buildOwners(prisma, { tuning: TEST_TUNING, leagueMembershipCache: new LeagueMembershipCache(0, () => new Date()) });

describe('PrismaProviderSyncFindingRepository — own-row subjects', () => {
  it('names a slot finding\'s slot by its definition\'s name, or its kind and week, with a test slot\'s label beside it', async () => {
    const named = row({ id: 'named', seasonSlot: { id: 'slot-1', label: null, definition: { name: 'Kickoff Week', slotKind: SlotKind.WEEK, weekNumber: 5 } } });
    const unnamed = row({ id: 'unnamed', seasonSlot: { id: 'slot-2', label: 'qa-week', definition: { name: null, slotKind: SlotKind.WEEK, weekNumber: 6 } } });
    const none = row({ id: 'none', participant: { id: 'team-1', name: 'Kansas City Chiefs' } });
    const { prisma } = fakePrisma([named, unnamed, none]);

    const findings = await ownersOver(prisma).ingestion.providerSyncFindings.findAll();

    expect(findings.map((finding) => [finding.id, finding.seasonSlot, finding.participant])).toEqual([
      ['named', { id: 'slot-1', name: 'Kickoff Week', slotKind: SlotKind.WEEK, weekNumber: 5 }, null],
      ['unnamed', { id: 'slot-2', name: 'Week 6 (qa-week)', slotKind: SlotKind.WEEK, weekNumber: 6 }, null],
      ['none', null, { id: 'team-1', name: 'Kansas City Chiefs' }],
    ]);
  });

  it('resolves a league\'s open findings of a kind but those naming a team a check still finds, and a league\'s at a Provider with no team filter', async () => {
    const { prisma, updateMany } = fakePrisma([]);
    const repository = ownersOver(prisma).ingestion.providerSyncFindings;

    await inUnitOfWorkOver(prisma, () => repository.resolveOpenOfLeagueExceptParticipants({ kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, sportLeagueId: 'league-1', exceptParticipantIds: ['team-1'] }, AT));
    await inUnitOfWorkOver(prisma, () => repository.resolveOpenOfLeagueAtProvider({ kind: ProviderSyncFindingKind.SEASON_MISSING, sportLeagueId: 'league-1', provider: { id: 'provider-1', code: ProviderCode.BALLDONTLIE } }, AT));

    const wheres = updateMany.mock.calls.map(([args]) => args.where);
    expect(wheres[0]).toEqual({ kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING, status: ProviderSyncFindingStatus.OPEN, sportLeagueId: 'league-1', participantId: { not: null, notIn: ['team-1'] } });
    expect(wheres[1]).toEqual({ kind: ProviderSyncFindingKind.SEASON_MISSING, status: ProviderSyncFindingStatus.OPEN, sportLeagueId: 'league-1', providerId: 'provider-1' });
  });
});
