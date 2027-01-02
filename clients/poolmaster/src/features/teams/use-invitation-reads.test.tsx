import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useLeagueInvitationsQuery } from './use-league-invitations-query';
import { useTeamOwnerInvitationsQuery } from './use-team-owner-invitations-query';

const { listLeagueInvitationsMock, listSquadOwnerInvitationsMock } = vi.hoisted(() => ({
  listLeagueInvitationsMock: vi.fn(),
  listSquadOwnerInvitationsMock: vi.fn(),
}));
bindApiMocks({ listLeagueInvitations: listLeagueInvitationsMock, listSquadOwnerInvitations: listSquadOwnerInvitationsMock });

beforeEach(() => {
  listLeagueInvitationsMock.mockReset();
  listSquadOwnerInvitationsMock.mockReset();
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
}

describe('a league\'s invitation reads', () => {
  it('reads the league\'s member and co-owner invitations, each as the API sends it', async () => {
    listLeagueInvitationsMock.mockResolvedValue({ data: { invitations: [], joinLink: null } });
    listSquadOwnerInvitationsMock.mockResolvedValue({ data: { invitations: [{ id: 'invite-1' }], sendRefusal: null } });

    const { result: members } = renderHook(() => useLeagueInvitationsQuery('league-1'), { wrapper });
    const { result: coOwners } = renderHook(() => useTeamOwnerInvitationsQuery('league-1'), { wrapper });

    await waitFor(() => expect(coOwners.current.data).toEqual({ invitations: [{ id: 'invite-1' }], sendRefusal: null }));
    await waitFor(() => expect(members.current.isSuccess).toBe(true));
    expect(listLeagueInvitationsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
    expect(listSquadOwnerInvitationsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
  });

  it('reads no invitations until the league is known', async () => {
    renderHook(() => useLeagueInvitationsQuery(''), { wrapper });
    renderHook(() => useTeamOwnerInvitationsQuery(''), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listLeagueInvitationsMock).not.toHaveBeenCalled();
    expect(listSquadOwnerInvitationsMock).not.toHaveBeenCalled();
  });
});
