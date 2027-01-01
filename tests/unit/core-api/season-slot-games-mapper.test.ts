import { expect } from '@jest/globals';
import { ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, Sport, type ProviderSyncFinding } from '@poolmaster/shared/domain';
import { SeasonSlotGamesResponseSchema } from '@poolmaster/shared/dto';
import { toSeasonSlotGamesDto } from '../../../packages/core-api/src/mappers/season-slot-games.mapper';
import { toProviderSyncFindingDto } from '../../../packages/core-api/src/mappers/sync-findings.mapper';
import { withKindDefinition } from '../../support/sync-finding-definitions';

const AT = new Date('2027-12-01T12:00:00.000Z');
const UNPLACED: ProviderSyncFinding = withKindDefinition({
  id: '5f0c8a8e-5a0e-4c1e-9d43-2f6f8e3e4b10',
  kind: ProviderSyncFindingKind.GAMES_UNPLACED,
  severity: ProviderSyncFindingSeverity.INFO,
  status: ProviderSyncFindingStatus.OPEN,
  sportLeague: { id: '7b2eac0a-7c2a-4e3a-9f65-4b8a0a5a6d32', name: 'College Football', sport: Sport.FOOTBALL, sportUrlSegment: 'football' },
  sportEvent: null, sportLeagueSeason: null, match: null,
  provider: null,
  providerValue: '2027',
  providerSeasonPlace: null,
  providerValueName: 'Army-Navy Game',
  reason: null,
  reasonCount: null,
  syncKind: null,
  participant: null,
  seasonSlot: null,
  cup: null,
  adminOverride: null,
  competition: null,
  waiveNote: null,
  firstSeenAt: AT,
  lastSeenAt: AT,
  seenCount: 1,
  statusChangedAt: AT,
  statusChangedBy: null,
});

describe('toSeasonSlotGamesDto', () => {
  it('writes the slot\'s window and each game\'s start as ISO strings, with its teams, the slot it is confirmed on and whether it is proposed', () => {
    const dto = toSeasonSlotGamesDto({
      seasonSlotId: 'titles',
      confirmable: true,
      editable: true,
      window: { startsAt: new Date('2027-12-03T00:00:00Z'), endsAt: new Date('2027-12-07T00:00:00Z') },
      games: [{ gameId: 'sec-title', startsAt: new Date('2027-12-04T21:00:00Z'), teams: [{ feedId: 'sec-1', name: 'Georgia' }, { feedId: 'sec-2', name: null }], seasonSlotId: 'titles', proposed: true }],
      findings: [],
    });

    expect(dto).toEqual({
      seasonSlotId: 'titles',
      confirmable: true,
      editable: true,
      windowStartsAt: '2027-12-03T00:00:00.000Z',
      windowEndsAt: '2027-12-07T00:00:00.000Z',
      games: [{ gameId: 'sec-title', startsAt: '2027-12-04T21:00:00.000Z', teams: [{ feedId: 'sec-1', name: 'Georgia' }, { feedId: 'sec-2', name: null }], seasonSlotId: 'titles', proposed: true }],
      findings: [],
    });
  });

  it('writes the slot\'s open findings as the Findings list writes them, matching the published schema', () => {
    const dto = toSeasonSlotGamesDto({ seasonSlotId: '0b1e2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', confirmable: true, editable: true, window: null, games: [], findings: [{ finding: UNPLACED, actions: [], kickoffGame: null, slotStart: null, resettleQueuedAt: null }] });

    expect(dto.findings).toEqual([toProviderSyncFindingDto({ finding: UNPLACED, actions: [], kickoffGame: null, slotStart: null, resettleQueuedAt: null })]);
    expect(SeasonSlotGamesResponseSchema.safeParse({ slot: dto }).success).toBe(true);
  });

  it('writes a slot with no window as null bounds and no games', () => {
    expect(toSeasonSlotGamesDto({ seasonSlotId: 'week', confirmable: false, editable: false, window: null, games: [], findings: [] }))
      .toMatchObject({ windowStartsAt: null, windowEndsAt: null, games: [] });
  });
});
