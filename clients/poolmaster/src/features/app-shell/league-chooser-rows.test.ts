import { LeagueStatus } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { buildLeague } from '@/features/leagues/test/fixtures';
import { leagueChooserOf } from './league-chooser-rows';

const LEAGUES = [
  buildLeague({ id: 'league-2', leagueCode: 'SECOND', name: 'Second', iconKey: 'FOOTBALL' }),
  buildLeague({ id: 'league-1', leagueCode: 'FIRST', name: 'First' }),
  buildLeague({ id: 'league-3', leagueCode: 'OLD', name: 'Old', status: LeagueStatus.INACTIVE }),
];

function chooserOf(activeLeagueCode: string | null, offeredLeagues = LEAGUES) {
  return leagueChooserOf({
    activeLeagueCode,
    leagues: LEAGUES,
    commissionerLeagueIds: new Set(['league-1']),
    offeredLeagues,
    joinLeague: '?joinLeague=1',
    createLeague: '?createLeague=1',
  });
}

describe('leagueChooserOf', () => {
  it('lists the leagues the API offers, in its order, each as a link to its home', () => {
    expect(chooserOf('FIRST').rows.map((row) => [row.id, row.name, row.to])).toEqual([
      ['SECOND', 'Second', '/league/SECOND'],
      ['FIRST', 'First', '/league/FIRST'],
      ['OLD', 'Old', '/league/OLD'],
    ]);
  });

  it('marks the league the address names as current, and none when the address names no league', () => {
    expect(chooserOf('FIRST').rows.map((row) => row.isCurrent)).toEqual([false, true, false]);
    expect(chooserOf(null).rows.some((row) => row.isCurrent)).toBe(false);
  });

  it('names the league the address is on from every league the viewer can open, so one the API no longer offers is still named', () => {
    const chooser = chooserOf('OLD', LEAGUES.slice(0, 2));
    expect(chooser.current).toEqual({ name: 'Old', iconKey: LEAGUES[2]?.iconKey });
    expect(chooser.rows.some((row) => row.isCurrent)).toBe(false);
    expect(chooserOf(null).current).toBeNull();
  });

  it('carries the API\'s facts: which leagues the viewer commissions, each icon, and words only under a league that is not active', () => {
    const { rows } = chooserOf('FIRST');
    expect(rows.map((row) => row.isCommissioner)).toEqual([false, true, false]);
    expect(rows.map((row) => row.quietNote)).toEqual([null, null, 'Not currently active']);
    expect(rows[0]?.iconKey).toBe('FOOTBALL');
  });
});
