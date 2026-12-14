import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useTeamOwnerInvitationPreviewQuery } from './use-team-owner-invitation-preview-query';

const getTeamOwnerInvitationPreviewMock = vi.fn();
bindApiMocks({ getTeamOwnerInvitationPreview: getTeamOwnerInvitationPreviewMock });

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

describe('useTeamOwnerInvitationPreviewQuery', () => {
  it('reads the co-owner invitation preview for its code', async () => {
    const invitation = { teamName: 'Hoop Dreams' };
    getTeamOwnerInvitationPreviewMock.mockResolvedValue({ data: { invitation } });

    const { result } = renderHook(() => useTeamOwnerInvitationPreviewQuery('ABC123'), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(invitation));
    expect(getTeamOwnerInvitationPreviewMock).toHaveBeenCalledWith(expect.objectContaining({ path: { inviteCode: 'ABC123' } }));
  });

  it('reads nothing when there is no invitation code', () => {
    const { result } = renderHook(() => useTeamOwnerInvitationPreviewQuery(null), { wrapper });

    expect(getTeamOwnerInvitationPreviewMock).not.toHaveBeenCalled();
    expect(result.current.fetchStatus).toBe('idle');
  });
});
