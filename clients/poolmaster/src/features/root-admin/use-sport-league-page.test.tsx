import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import {
  useSportLeagueConferencesQuery,
  useSportLeagueContestTemplatesQuery,
  useSportLeagueEventOverviewsQuery,
  useSportLeagueParticipantOverviewsQuery,
  useSportLeaguePositionsQuery,
  useSportLeagueStructureQuery,
  useSportLeagueSyncsQuery,
} from './use-sport-league-page';

const refuse = () => vi.fn().mockResolvedValue({ error: { error: { code: 'SPORT_LEAGUE_NOT_FOUND', kind: 'NOT_FOUND', message: 'No such league.' } }, status: 404 });
const listContestConfigTemplatesMock = refuse();

bindApiMocks({
  listSportLeagueSyncs: refuse(),
  listSportLeagueEventOverviews: refuse(),
  listSportLeagueParticipantOverviews: refuse(),
  listContestConfigTemplates: listContestConfigTemplatesMock,
  getSportLeagueStructure: refuse(),
  listSportLeaguePositions: refuse(),
  listSportLeagueConferences: refuse(),
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

describe('the League page reads', () => {
  it.each([
    ['syncs', useSportLeagueSyncsQuery],
    ['events', useSportLeagueEventOverviewsQuery],
    ['participants', useSportLeagueParticipantOverviewsQuery],
    ['contest templates', useSportLeagueContestTemplatesQuery],
    ['structure', useSportLeagueStructureQuery],
    ['positions', useSportLeaguePositionsQuery],
    ['conferences', useSportLeagueConferencesQuery],
  ])('fails the %s read when the API refuses it', async (_name, useRead) => {
    const { result } = renderHook(() => useRead('sport-league-1'), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});

describe('the League page\'s contest templates', () => {
  it('lists them in the order the API answers (defaults first), without sorting them again', async () => {
    listContestConfigTemplatesMock.mockResolvedValueOnce({ data: { templates: [
      { id: 'c', name: 'Weekly', sortOrder: 2 },
      { id: 'b', name: 'Survivor', sortOrder: 1 },
      { id: 'a', name: 'Pick em', sortOrder: 1 },
    ] } });

    const { result } = renderHook(() => useSportLeagueContestTemplatesQuery('sport-league-1'), { wrapper });

    await waitFor(() => expect(result.current.data?.map((template) => template.id)).toEqual(['c', 'b', 'a']));
  });
});
