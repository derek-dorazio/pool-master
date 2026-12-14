import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiUnexpectedAnswerError } from '@/lib/errors';
import { bindApiMocks } from '@/test/msw-api';
import { useSettingsGroupQuery } from './use-settings-groups';

const getSettingsGroupMock = vi.fn();
bindApiMocks({ getSettingsGroup: getSettingsGroupMock });

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

describe('useSettingsGroupQuery', () => {
  it('answers the group it asked for', async () => {
    getSettingsGroupMock.mockResolvedValue({ data: { key: 'PLAN_CONFIG', value: {} } });

    const { result } = renderHook(() => useSettingsGroupQuery('PLAN_CONFIG'), { wrapper });

    await waitFor(() => expect(result.current.data?.key).toBe('PLAN_CONFIG'));
  });

  it('fails with the unexpected-answer error when the API answers another group', async () => {
    getSettingsGroupMock.mockResolvedValue({ data: { key: 'EMAIL_CONFIG', value: {} } });

    const { result } = renderHook(() => useSettingsGroupQuery('PLAN_CONFIG'), { wrapper });

    await waitFor(() => expect(result.current.error).toBeInstanceOf(ApiUnexpectedAnswerError));
  });
});
