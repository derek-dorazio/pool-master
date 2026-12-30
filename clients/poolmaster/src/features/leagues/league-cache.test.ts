import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { getLeagueByCodeQueryKey, getLeagueQueryKey, listLeaguesQueryKey } from '@/lib/api';
import { leagueContextReadsOfEveryLeague, leagueReads } from './league-cache';
import { buildLeague, getLeagueByCodeData, listLeaguesData } from './test/fixtures';

describe('league caches', () => {
  it('names both of a league\'s context reads and the leagues list, so a changed league reads again wherever it shows, and no other league does', () => {
    const queryClient = new QueryClient();
    const byCode = getLeagueByCodeQueryKey({ path: { leagueCode: 'BIGDAWGS' } });
    const byId = getLeagueQueryKey({ path: { id: 'league-1' } });
    const other = getLeagueByCodeQueryKey({ path: { leagueCode: 'OTHER' } });
    queryClient.setQueryData(byCode, getLeagueByCodeData(buildLeague()));
    queryClient.setQueryData(byId, getLeagueByCodeData(buildLeague()));
    queryClient.setQueryData(other, getLeagueByCodeData(buildLeague({ id: 'league-2', leagueCode: 'OTHER' })));
    queryClient.setQueryData(listLeaguesQueryKey(), listLeaguesData([buildLeague()]));

    for (const queryKey of leagueReads(buildLeague())) void queryClient.invalidateQueries({ queryKey });

    expect([byCode, byId, listLeaguesQueryKey(), other].map((key) => queryClient.getQueryState(key)?.isInvalidated)).toEqual([true, true, true, false]);
  });

  it('names every league\'s context read, so a write that knows its league only by id reads the one on screen again', async () => {
    const queryClient = new QueryClient();
    const one = getLeagueByCodeQueryKey({ path: { leagueCode: 'BIGDAWGS' } });
    const two = getLeagueByCodeQueryKey({ path: { leagueCode: 'OTHER' } });
    queryClient.setQueryData(one, getLeagueByCodeData(buildLeague()));
    queryClient.setQueryData(two, getLeagueByCodeData(buildLeague({ id: 'league-2', leagueCode: 'OTHER' })));
    queryClient.setQueryData(listLeaguesQueryKey(), listLeaguesData([buildLeague()]));

    await Promise.all(leagueContextReadsOfEveryLeague().map((queryKey) => queryClient.invalidateQueries({ queryKey })));

    expect(queryClient.getQueryState(one)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(two)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(listLeaguesQueryKey())?.isInvalidated).toBe(false);
  });
});
