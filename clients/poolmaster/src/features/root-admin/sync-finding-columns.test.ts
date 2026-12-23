import { describe, expect, it } from 'vitest';
import type { ProviderSyncFindingDto } from '@/lib/api';
import { syncFindingColumns, syncFindingLeagueOptions } from './sync-finding-columns';

// The Findings grid's columns (#1999): what each reads from a finding, and the league filter's options.

function finding(overrides: Partial<ProviderSyncFindingDto> = {}): ProviderSyncFindingDto {
  return {
    id: 'finding-1', kind: 'SEASON_MISSING', severity: 'ERROR', status: 'OPEN',
    sportLeague: { id: 'nfl', name: 'NFL', sport: 'FOOTBALL', sportUrlSegment: 'football' }, sportEvent: null, sportLeagueSeason: null, seriesMatch: null, provider: { id: 'provider-1', name: 'BALLDONTLIE' },
    providerValue: null, providerValueName: null, providerSeasonPlace: null, syncKind: null, participant: null, seasonSlot: null, cup: null, competition: null, adminOverride: null, reason: null, reasonCount: null, waiveNote: null,
    firstSeenAt: '2026-11-20T12:00:00.000Z', lastSeenAt: '2026-11-23T12:00:00.000Z', seenCount: 1,
    statusChangedAt: '2026-11-20T12:00:00.000Z', statusChangedBy: null, needsAction: true, actions: ['RESOLVE', 'WAIVE'], kickoffGame: null, slotStart: null, resettleQueuedAt: null,
    ...overrides,
  };
}

/** A column's value for one finding, as the grid reads it. */
function valueOf(id: string, row: ProviderSyncFindingDto): unknown {
  const column = syncFindingColumns([]).find((each) => each.id === id);
  if (column === undefined || !('accessorFn' in column)) throw new Error(`No accessor column ${id}`);
  return column.accessorFn(row, 0);
}

describe('syncFindingColumns', () => {
  it('shows Severity and Kind as two columns, then the league with its event, what, status and open since, and no Provider, Last seen or Times seen column', () => {
    expect(syncFindingColumns([]).map((column) => column.id ?? ('accessorKey' in column ? column.accessorKey : null))).toEqual([
      'severity', 'kind', 'sportLeague', 'subject', 'status', 'firstSeenAt',
    ]);
  });

  it('reads what the finding is about, and keys the league column by the league\'s id', () => {
    expect(valueOf('subject', finding())).toBe('BALLDONTLIE');
    expect(valueOf('sportLeague', finding())).toBe('nfl');
  });
});

describe('syncFindingLeagueOptions', () => {
  it('offers each league the findings name once, by name, keeping two leagues of one name apart by id', () => {
    const findings = [
      finding(),
      finding({ id: 'finding-2', sportLeague: { id: 'pga', name: 'PGA TOUR', sport: 'GOLF', sportUrlSegment: 'golf' } }),
      finding({ id: 'finding-3', sportLeague: { id: 'nfl-2', name: 'NFL', sport: 'FOOTBALL', sportUrlSegment: 'football' } }),
      finding({ id: 'finding-4' }),
    ];

    expect(syncFindingLeagueOptions(findings)).toEqual([
      { value: 'nfl', label: 'NFL' },
      { value: 'nfl-2', label: 'NFL' },
      { value: 'pga', label: 'PGA TOUR' },
    ]);
  });
});
