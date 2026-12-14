import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useInvitationPreviewQuery } from './use-invitation-preview-query';

const getInvitationPreviewMock = vi.fn();
bindApiMocks({ getInvitationPreview: getInvitationPreviewMock });

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

describe('useInvitationPreviewQuery', () => {
  it('reads the league invitation preview for its code', async () => {
    const invitation = { leagueName: 'Office Pool' };
    getInvitationPreviewMock.mockResolvedValue({ data: { invitation } });

    const { result } = renderHook(() => useInvitationPreviewQuery('ABC123'), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(invitation));
    expect(getInvitationPreviewMock).toHaveBeenCalledWith(expect.objectContaining({ path: { inviteCode: 'ABC123' } }));
  });

  it('reads nothing when there is no invitation code', () => {
    const { result } = renderHook(() => useInvitationPreviewQuery(null), { wrapper });

    expect(getInvitationPreviewMock).not.toHaveBeenCalled();
    expect(result.current.fetchStatus).toBe('idle');
  });
});
