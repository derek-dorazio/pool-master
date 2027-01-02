import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useLeagueInvitationsQuery } from './use-league-invitations-query';
import { teamOwnerInvitationsQueryOptions } from './use-team-owner-invitations-query';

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
  it('reads the league\'s member and co-owner invitations, the co-owner ones as the list the API sends', async () => {
    listLeagueInvitationsMock.mockResolvedValue({ data: { invitations: [], joinLink: null } });
    listSquadOwnerInvitationsMock.mockResolvedValue({ data: { invitations: [{ id: 'invite-1' }] } });

    const { result: members } = renderHook(() => useLeagueInvitationsQuery('league-1'), { wrapper });
    const { result: coOwners } = renderHook(() => useQuery(teamOwnerInvitationsQueryOptions('league-1')), { wrapper });

    await waitFor(() => expect(coOwners.current.data).toEqual([{ id: 'invite-1' }]));
    await waitFor(() => expect(members.current.isSuccess).toBe(true));
    expect(listLeagueInvitationsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
    expect(listSquadOwnerInvitationsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
  });

  it('reads no invitations until the league is known', async () => {
    renderHook(() => useLeagueInvitationsQuery(''), { wrapper });
    renderHook(() => useQuery(teamOwnerInvitationsQueryOptions('')), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listLeagueInvitationsMock).not.toHaveBeenCalled();
    expect(listSquadOwnerInvitationsMock).not.toHaveBeenCalled();
  });
});
