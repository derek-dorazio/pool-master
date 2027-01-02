import { describe, expect, it } from 'vitest';
import { explicitOrder } from '@poolmaster/contract';
import { providerLeagueColumns } from './provider-league-columns';
import { sportLeagueOverviewColumns } from './sport-league-overview-columns';

type ColumnLike = { header?: unknown; meta?: { pinned?: 'start' } };

function headers(columns: readonly ColumnLike[]): string[] {
  return columns.map((column) => String(column.header));
}

function pinned(columns: readonly ColumnLike[]): string[] {
  return columns.filter((column) => column.meta?.pinned === 'start').map((column) => String(column.header));
}

const NO_ORDER = explicitOrder<string>({});

describe('Manage grids at 1280 wide', () => {
  it('puts Issues straight after the sport league on the Sports grid, with the name pinned so only reference columns scroll', () => {
    const columns = sportLeagueOverviewColumns({ onOpenSettings: () => undefined, onOpenSyncRun: () => undefined, sportOrder: NO_ORDER });

    expect(headers(columns).slice(0, 3)).toEqual(['Sport', 'Sport league', 'Issues']);
    expect(pinned(columns)).toEqual(['Sport league']);
  });

  it('leads the Provider leagues grid with the league, pinned, and whether it is on', () => {
    const columns = providerLeagueColumns(NO_ORDER);

    expect(headers(columns).slice(0, 2)).toEqual(['League', 'On']);
    expect(pinned(columns)).toEqual(['League']);
  });
});
