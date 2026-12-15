import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { displayString } from '@poolmaster/contract/display-strings';
import { bindApiMocks } from '@/test/msw-api';
import { useMyTeamLifecycle } from './use-my-team-lifecycle';

const inactivateLeagueSquadMock = vi.fn();
const deleteLeagueSquadMock = vi.fn();
bindApiMocks({ inactivateLeagueSquad: inactivateLeagueSquadMock, deleteLeagueSquad: deleteLeagueSquadMock });

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe('useMyTeamLifecycle with no team chosen', () => {
  it('refuses to inactivate or delete, says there is nothing to act on, and sends nothing', async () => {
    const { result } = renderHook(() => useMyTeamLifecycle({
      afterDeletePath: '/league/BIGDAWGS',
      leagueId: 'league-1',
      leagueCode: 'BIGDAWGS',
      selectedTeam: null,
      setActiveDialog: () => undefined,
      resetOwnerForms: () => undefined,
    }), { wrapper });

    act(() => {
      result.current.inactivateTeamMutation.mutate();
      result.current.deleteTeamMutation.mutate();
    });

    await waitFor(() => expect(result.current.inactivateTeamMutation.error?.message).toBe(displayString('page.teams.lifecycleNothingToInactivate')));
    await waitFor(() => expect(result.current.deleteTeamMutation.error?.message).toBe(displayString('page.teams.lifecycleNothingToDelete')));
    expect(inactivateLeagueSquadMock).not.toHaveBeenCalled();
    expect(deleteLeagueSquadMock).not.toHaveBeenCalled();
  });
});
