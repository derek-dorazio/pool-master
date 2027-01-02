import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { joinLinkQueryOptions, leagueInvitationsQueryOptions } from './use-league-invitations-query';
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
  it('reads the league\'s member and co-owner invitations, each as the list the API sends', async () => {
    listLeagueInvitationsMock.mockResolvedValue({ data: { invitations: [{ id: 'member-invite-1' }], joinLinkId: null, sendRefusal: null } });
    listSquadOwnerInvitationsMock.mockResolvedValue({ data: { invitations: [{ id: 'invite-1' }], sendRefusal: null } });

    const { result: members } = renderHook(() => useQuery(leagueInvitationsQueryOptions('league-1')), { wrapper });
    const { result: coOwners } = renderHook(() => useQuery(teamOwnerInvitationsQueryOptions('league-1')), { wrapper });

    await waitFor(() => expect(coOwners.current.data).toEqual([{ id: 'invite-1' }]));
    await waitFor(() => expect(members.current.data).toEqual([{ id: 'member-invite-1' }]));
    expect(listLeagueInvitationsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
    expect(listSquadOwnerInvitationsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
  });

  it('reads no invitations until the league is known', async () => {
    renderHook(() => useQuery(leagueInvitationsQueryOptions('')), { wrapper });
    renderHook(() => useQuery(joinLinkQueryOptions('')), { wrapper });
    renderHook(() => useQuery(teamOwnerInvitationsQueryOptions('')), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listLeagueInvitationsMock).not.toHaveBeenCalled();
    expect(listSquadOwnerInvitationsMock).not.toHaveBeenCalled();
  });
});
