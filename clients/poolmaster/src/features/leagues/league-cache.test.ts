import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { getLeagueByCodeQueryKey, listLeaguesQueryKey, type LeagueContextResponse, type LeagueListResponse } from '@/lib/api';
import { leagueContextReadsOfEveryLeague, syncLeagueCaches, upsertLeague } from './league-cache';
import { buildLeague, getLeagueByCodeData, listLeaguesData } from './test/fixtures';

describe('league caches', () => {
  it('replaces a listed league\'s row and leaves the other rows and the viewer\'s lists as they were', () => {
    const other = buildLeague({ id: 'league-2', leagueCode: 'OTHER', name: 'Other' });
    const list = listLeaguesData([buildLeague(), other]);

    const next = upsertLeague(list, buildLeague({ name: 'Bigger Dawgs' }));

    expect(next?.leagues.map((league) => league.name)).toEqual(['Bigger Dawgs', 'Other']);
    expect(next?.offeredLeagueIds).toEqual(list.offeredLeagueIds);
  });

  it('leaves the list alone for a league it does not hold, and stays empty while there is no list', () => {
    const list = listLeaguesData([buildLeague()]);

    expect(upsertLeague(list, buildLeague({ id: 'league-9' }))).toBe(list);
    expect(upsertLeague(undefined, buildLeague())).toBeUndefined();
  });

  it('writes a changed league into the list and into its context read, keeping the viewer\'s own edges', () => {
    const queryClient = new QueryClient();
    const contextKey = getLeagueByCodeQueryKey({ path: { leagueCode: 'BIGDAWGS' } });
    const context = getLeagueByCodeData(buildLeague());
    queryClient.setQueryData(listLeaguesQueryKey(), listLeaguesData([buildLeague()]));
    queryClient.setQueryData(contextKey, context);

    syncLeagueCaches(queryClient, buildLeague({ name: 'Bigger Dawgs' }));

    expect(queryClient.getQueryData<LeagueListResponse>(listLeaguesQueryKey())?.leagues[0]?.name).toBe('Bigger Dawgs');
    const written = queryClient.getQueryData<LeagueContextResponse>(contextKey);
    expect(written?.league.name).toBe('Bigger Dawgs');
    expect(written?.membership).toEqual(context.membership);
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
